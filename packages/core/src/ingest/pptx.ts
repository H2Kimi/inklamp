/**
 * pptx 解析：按 ppt/presentation.xml 的 p:sldIdLst 顺序取幻灯片（不是文件名顺序）。
 *
 * - 标题占位符 → heading；正文占位符的段落 → list_item（没有 buNone 时）；文本框 → paragraph
 * - 页内 OMML（a14:m 包着 m:oMathPara，外面通常还有 mc:AlternateContent）→ LaTeX
 * - 图片 → image 块；表格 → Markdown 表格；SmartArt → 列表；图表记为 image
 * - 备注页（notesSlide）正文 → notes 块
 */
import type { Block, SourcePage } from '../types.ts'
import { parseXml, child, kids, chooseAlternate, textContent, firstDescendant, type XElement } from './xml.ts'
import { mathToLatex, unicodeMathToLatex } from './omml.ts'
import { mapSymbolFontChar, INVISIBLE_RE } from './symbols.ts'
import { OoxmlPackage, type Rel } from './zip.ts'
import { DocBuilder, type BlockMeta } from './util.ts'
import { escapeCell } from './docx.ts'
import { formatNumber } from './numbering.ts'

interface SlideItem {
  kind: Block['kind']
  text: string
  latex?: string
  from?: Block['from']
  meta?: BlockMeta
  title?: boolean
}

interface SlideCtx {
  pkg: OoxmlPackage
  rels: Map<string, Rel>
  items: SlideItem[]
  warnings: Set<string>
  stats: { images: number; mathType: number }
}

const SKIP_PH = new Set(['sldNum', 'dt', 'ftr', 'hdr', 'sldImg'])
const SCRIPT_OK_RE = /^[A-Za-z0-9+\-−=()′'*,.Ͱ-Ͽ]+$/
const BLANK_RE = /^[\s　 ]+$/

/* ------------------------------ 段落 ------------------------------ */

interface ParaOut {
  text: string
  maths: { latex: string; display: boolean }[]
  visibleText: boolean
}

function paragraphInline(p: XElement): ParaOut {
  const parts: string[] = []
  const maths: { latex: string; display: boolean }[] = []
  let visibleText = false
  const push = (s: string, visible: boolean) => {
    if (!s) return
    parts.push(s)
    if (visible && /\S/.test(s)) visibleText = true
  }
  const math = (el: XElement, display: boolean) => {
    const latex = mathToLatex(el)
    if (!latex) return
    maths.push({ latex, display })
    parts.push(display ? `$$${latex}$$` : `$${latex}$`)
  }
  const walk = (el: XElement) => {
    for (const c of kids(el)) {
      switch (c.name) {
        case 'a:r':
        case 'a:fld': {
          const rPr = child(c, 'a:rPr')
          let t = ''
          for (const tEl of kids(c, 'a:t')) t += textContent(tEl)
          t = t.replace(INVISIBLE_RE, '')
          if (!t) break
          const sym = child(rPr, 'a:sym')?.attrs.typeface ?? child(rPr, 'a:latin')?.attrs.typeface
          if (sym && /symbol|wingdings/i.test(sym)) t = Array.from(t, (ch) => mapSymbolFontChar(sym, ch.codePointAt(0) ?? 0)).join('')
          const baseline = Number(rPr?.attrs.baseline ?? '0')
          const u = rPr?.attrs.u
          if (u && u !== 'none' && BLANK_RE.test(t)) {
            if (!(parts[parts.length - 1] ?? '').endsWith('____')) push('____', true)
          } else if (baseline !== 0 && SCRIPT_OK_RE.test(t)) {
            const tex = unicodeMathToLatex(t)
            push(baseline > 0 ? `$^{${tex}}$` : `$_{${tex}}$`, true)
          } else push(t.replace(/\$/g, '\\$'), true)
          break
        }
        case 'a:br':
          push('\n', false)
          break
        case 'a14:m':
          for (const m of kids(c)) {
            if (m.name === 'm:oMathPara') math(m, true)
            else if (m.name === 'm:oMath') math(m, false)
          }
          break
        case 'm:oMathPara':
          math(c, true)
          break
        case 'm:oMath':
          math(c, false)
          break
        case 'mc:AlternateContent': {
          const ch = chooseAlternate(c)
          if (ch) walk(ch)
          break
        }
        default:
          break
      }
    }
  }
  walk(p)
  const text = parts
    .join('')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+$/, ''))
    .join('\n')
    .trim()
  return { text, maths, visibleText }
}

/** a:buAutoNum 的类型 → 标签 */
function autoNumLabel(type: string, n: number): string {
  const fmt = /^arabic/.test(type)
    ? 'decimal'
    : /^alphaLc/.test(type)
      ? 'lowerLetter'
      : /^alphaUc/.test(type)
        ? 'upperLetter'
        : /^romanLc/.test(type)
          ? 'lowerRoman'
          : /^romanUc/.test(type)
            ? 'upperRoman'
            : /^circleNum/.test(type)
              ? 'decimalEnclosedCircle'
              : /^ea1Ch|^ea1Jpn|^ea1Cht/.test(type)
                ? 'chineseCounting'
                : 'decimal'
  const v = formatNumber(n, fmt)
  if (/ParenBoth$/.test(type)) return `(${v})`
  if (/ParenR$/.test(type)) return `${v})`
  if (/Period$/.test(type)) return fmt === 'chineseCounting' ? `${v}、` : `${v}.`
  if (/Comma$/.test(type)) return `${v}、`
  return v
}

/** 一个文本框（txBody）里的段落 → 幻灯片条目 */
function textBodyItems(txBody: XElement, mode: 'title' | 'body' | 'plain', out: SlideItem[]) {
  const paras = kids(txBody, 'a:p')
  if (mode === 'title') {
    const text = paras
      .map((p) => paragraphInline(p).text)
      .filter(Boolean)
      .join(' ')
    if (text) out.push({ kind: 'heading', text, meta: { level: 1 }, title: true })
    return
  }
  const counters = new Map<number, number>()
  for (const p of paras) {
    const res = paragraphInline(p)
    const pPr = child(p, 'a:pPr')
    const lvl = Number(pPr?.attrs.lvl ?? '0')
    const autoNum = child(pPr, 'a:buAutoNum')
    let text = res.text
    if (autoNum) {
      const start = Number(autoNum.attrs.startAt ?? '1')
      const n = counters.has(lvl) ? (counters.get(lvl) as number) + 1 : start
      counters.set(lvl, n)
      for (const k of [...counters.keys()]) if (k > lvl) counters.delete(k)
      if (text) text = `${autoNumLabel(autoNum.attrs.type ?? 'arabicPeriod', n)} ${text}`
    } else if (res.text) counters.delete(lvl)
    if (!text) continue
    if (res.maths.length && !res.visibleText && !autoNum) {
      const latex = res.maths.map((m) => m.latex).join(' \\\\ ')
      out.push({ kind: 'formula', text: `$$${latex}$$`, latex, from: 'omml' })
      continue
    }
    const bullet = !child(pPr, 'a:buNone') && (mode === 'body' || !!child(pPr, 'a:buChar'))
    if (autoNum) out.push({ kind: 'list_item', text, meta: { bullet: false } })
    else if (bullet) out.push({ kind: 'list_item', text, meta: { bullet: true } })
    else out.push({ kind: 'paragraph', text })
  }
}

/* ------------------------------ 形状 ------------------------------ */

function placeholder(sp: XElement): { has: boolean; type?: string } {
  const nv = child(sp, 'p:nvSpPr') ?? child(sp, 'p:nvPicPr') ?? child(sp, 'p:nvGraphicFramePr')
  const ph = child(child(nv, 'p:nvPr'), 'p:ph')
  return ph ? { has: true, type: ph.attrs.type } : { has: false }
}

function tableItem(tbl: XElement): SlideItem | null {
  const grid: string[][] = []
  for (const tr of kids(tbl, 'a:tr')) {
    const row: string[] = []
    for (const tc of kids(tr, 'a:tc')) {
      if (tc.attrs.hMerge === '1' || tc.attrs.vMerge === '1') {
        row.push('')
        continue
      }
      const txBody = child(tc, 'a:txBody')
      const lines = kids(txBody, 'a:p')
        .map((p) => paragraphInline(p).text)
        .filter(Boolean)
      row.push(escapeCell(lines.join('\n')))
    }
    grid.push(row)
  }
  const ncol = Math.max(0, ...grid.map((r) => r.length))
  if (!ncol || !grid.some((r) => r.some((c) => c.trim()))) return null
  const line = (r: string[]) => `| ${[...r, ...Array(ncol - r.length).fill('')].map((c) => c.trim()).join(' | ')} |`
  return { kind: 'table', text: [line(grid[0]), `|${' --- |'.repeat(ncol)}`, ...grid.slice(1).map(line)].join('\n') }
}

async function diagramItems(frame: XElement, ctx: SlideCtx): Promise<SlideItem[]> {
  const relIds = firstDescendant(frame, 'dgm:relIds')
  const rel = relIds ? ctx.rels.get(relIds.attrs['r:dm'] ?? '') : undefined
  if (!rel) return []
  const data = await ctx.pkg.xml(rel.target)
  if (!data) return []
  const out: SlideItem[] = []
  const ptLst = firstDescendant(data, 'dgm:ptLst')
  for (const pt of kids(ptLst, 'dgm:pt')) {
    const type = pt.attrs.type ?? 'node'
    if (type !== 'node') continue
    const t = child(pt, 'dgm:t')
    if (!t) continue
    const text = kids(t, 'a:p')
      .map((p) => paragraphInline(p).text)
      .filter(Boolean)
      .join(' ')
    if (text) out.push({ kind: 'list_item', text, meta: { bullet: true } })
  }
  return out
}

function imageItem(blip: XElement | undefined, alt: string, ctx: SlideCtx): SlideItem | null {
  if (!blip) return null
  const rel = ctx.rels.get(blip.attrs['r:embed'] ?? blip.attrs['r:link'] ?? '')
  if (!rel) return null
  ctx.stats.images++
  return { kind: 'image', text: `![${alt.replace(/[\[\]]/g, '')}](${rel.target})` }
}

async function walkShapes(container: XElement | undefined, ctx: SlideCtx): Promise<void> {
  for (const el of kids(container)) {
    switch (el.name) {
      case 'p:sp': {
        const ph = placeholder(el)
        if (ph.type && SKIP_PH.has(ph.type)) break
        const txBody = child(el, 'p:txBody')
        if (!txBody) break
        const mode = ph.type === 'title' || ph.type === 'ctrTitle' ? 'title' : ph.has && (ph.type === undefined || ph.type === 'body' || ph.type === 'obj') ? 'body' : 'plain'
        textBodyItems(txBody, mode, ctx.items)
        break
      }
      case 'p:pic': {
        const nv = child(child(el, 'p:nvPicPr'), 'p:cNvPr')
        const alt = (nv?.attrs.descr || nv?.attrs.title || '').trim()
        const it = imageItem(firstDescendant(el, 'a:blip'), alt, ctx)
        if (it) ctx.items.push(it)
        break
      }
      case 'p:graphicFrame': {
        const gd = firstDescendant(el, 'a:graphicData')
        const uri = gd?.attrs.uri ?? ''
        if (/\/table$/.test(uri)) {
          const tbl = firstDescendant(el, 'a:tbl')
          const it = tbl ? tableItem(tbl) : null
          if (it) ctx.items.push(it)
        } else if (/\/diagram$/.test(uri)) {
          ctx.items.push(...(await diagramItems(el, ctx)))
        } else if (/\/chart$/.test(uri)) {
          ctx.items.push({ kind: 'image', text: '![图表](chart)' })
          ctx.stats.images++
        } else if (/\/ole$/.test(uri) && gd) {
          // OLE 对象（新版本外面包一层 mc:AlternateContent）
          const scope = firstDescendant(gd, 'mc:AlternateContent')
          const chosen = scope ? (chooseAlternate(scope) ?? gd) : gd
          const ole = firstDescendant(chosen, 'p:oleObj') ?? firstDescendant(gd, 'p:oleObj')
          const prog = ole?.attrs.progId ?? ''
          if (/^Equation\.|MathType|DSMT|KSEE/i.test(prog)) {
            ctx.stats.mathType++
            ctx.items.push({ kind: 'paragraph', text: '[公式]' })
          } else {
            const it = imageItem(firstDescendant(gd, 'a:blip'), prog, ctx)
            if (it) ctx.items.push(it)
          }
        }
        break
      }
      case 'p:grpSp':
        await walkShapes(el, ctx)
        break
      case 'mc:AlternateContent':
        await walkShapes(chooseAlternate(el), ctx)
        break
      default:
        break
    }
  }
}

async function notesText(pkg: OoxmlPackage, path: string): Promise<string> {
  const doc = await pkg.xml(path)
  if (!doc) return ''
  const spTree = child(child(child(doc, 'p:notes'), 'p:cSld'), 'p:spTree')
  const lines: string[] = []
  const visit = (container: XElement | undefined) => {
    for (const el of kids(container)) {
      if (el.name === 'p:grpSp') visit(el)
      else if (el.name === 'mc:AlternateContent') visit(chooseAlternate(el))
      else if (el.name === 'p:sp') {
        const ph = placeholder(el)
        if (ph.type !== 'body') continue
        for (const p of kids(child(el, 'p:txBody'), 'a:p')) {
          const t = paragraphInline(p).text
          if (t) lines.push(t)
        }
      }
    }
  }
  visit(spTree)
  return lines.join('\n')
}

export interface ParsedParts {
  blocks: Block[]
  pages: SourcePage[]
  warnings: string[]
}

export async function parsePptx(buf: Uint8Array, sourceId: string): Promise<ParsedParts> {
  const pkg = await OoxmlPackage.open(buf)
  const main = await pkg.mainPart('ppt/presentation.xml')
  const presXml = await pkg.text(main)
  if (presXml === null) throw new Error('找不到 ppt/presentation.xml，不是有效的 pptx')
  const pres = parseXml(presXml)
  const presRels = await pkg.rels(main)
  const warnings = new Set<string>()
  let slidePaths = kids(child(child(pres, 'p:presentation'), 'p:sldIdLst'), 'p:sldId')
    .map((s) => presRels.get(s.attrs['r:id'] ?? ''))
    .filter((r): r is Rel => !!r && !r.external)
    .map((r) => r.target)
  if (!slidePaths.length) {
    // 没有 sldIdLst 的残缺文件：退回按文件名序号
    slidePaths = Object.keys(pkg.zip.files)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]))
    if (slidePaths.length) warnings.add('presentation.xml 里没有幻灯片列表，按文件名顺序读取')
  }
  const builder = new DocBuilder(sourceId)
  const stats = { images: 0, mathType: 0 }
  const hidden: number[] = []
  for (let k = 0; k < slidePaths.length; k++) {
    const page = k + 1
    builder.touchPage(page)
    const path = slidePaths[k]
    const slide = await pkg.xml(path)
    if (!slide) continue
    const sld = child(slide, 'p:sld')
    if (sld?.attrs.show === '0') hidden.push(page)
    const rels = await pkg.rels(path)
    const ctx: SlideCtx = { pkg, rels, items: [], warnings, stats }
    await walkShapes(child(child(sld, 'p:cSld'), 'p:spTree'), ctx)
    // 标题放最前，其余保持形状树顺序
    const ordered = [...ctx.items.filter((i) => i.title), ...ctx.items.filter((i) => !i.title)]
    for (const it of ordered) builder.add(page, it.kind, it.text, { latex: it.latex, from: it.from, meta: it.meta })
    const notesRel = [...rels.values()].find((r) => r.type === 'notesSlide' && !r.external)
    if (notesRel) {
      const notes = await notesText(pkg, notesRel.target)
      if (notes) builder.add(page, 'notes', notes, { from: 'notes' })
    }
  }
  if (hidden.length) warnings.add(`第 ${hidden.join('、')} 页是隐藏幻灯片（已照常读取）`)
  if (stats.mathType) warnings.add(`有 ${stats.mathType} 个公式（MathType 或老式公式编辑器做的）读不出来，先空着。可以另存为 PDF 再传，让 AI 看图识别`)
  if (stats.images) warnings.add(`有 ${stats.images} 张图片或图表，里面的字读不到`)
  return { blocks: builder.blocks, pages: builder.pages(), warnings: [...warnings] }
}

