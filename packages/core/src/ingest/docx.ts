/**
 * docx 解析：word/document.xml → Block[]。
 *
 * - 段落 → paragraph / heading / list_item；整段只有公式 → formula（$$...$$）
 * - 行内 OMML → $...$；自动编号渲染成题号；Symbol 字体符号还原；下划线空白 → ____（填空）
 * - 表格 → Markdown 表格（单列表格当作版式框，内容按普通段落展开）
 * - 图片 → image 块（文字是包内路径）；文本框内容按段落展开
 * - 嵌入式公式按关系读取，转写失败时在原位保留占位
 * - 分页：有 w:lastRenderedPageBreak（Word 保存时记下的排版分页）就用它，否则用手动分页符；都没有则全为第 1 页
 */
import type { Block } from '../types.ts'
import { parseXml, child, kids, attr, isOn, chooseAlternate, textContent, type XElement } from './xml.ts'
import { mathToLatex, unicodeMathToLatex } from './omml.ts'
import { mapSymbolFontChar, INVISIBLE_RE } from './symbols.ts'
import { OoxmlPackage, ZipLimitError, type Rel } from './zip.ts'
import { equationMtef, ribbitLatex } from './cfb.ts'
import { mtefToLatex, type EquationResult } from './mtef/latex.ts'
import { Numbering } from './numbering.ts'
import { DocBuilder, countChars, formulaEnd } from './util.ts'
import { eqFieldToLatex } from './eqfield.ts'
import type { SourcePage } from '../types.ts'

interface StyleDef {
  name: string
  basedOn?: string
  outline?: number
  numId?: string
  ilvl?: number
  pageBreakBefore?: boolean
}

interface ImageRef {
  path: string
  alt: string
}

interface BreakSink {
  hasContent: boolean
  pending: number
}

interface FieldFrame {
  instr: string
  inResult: boolean
  hadResult: boolean // 结果部分有没有输出过可见内容
}

class DocxContext {
  readonly builder: DocBuilder
  readonly rels: Map<string, Rel>
  readonly styles: Map<string, StyleDef>
  readonly defaultStyle: string | undefined
  readonly numbering: Numbering
  readonly useRendered: boolean
  page = 1
  anyContent = false
  fields: FieldFrame[] = []
  readonly equations: Map<string, EquationResult | null>
  readonly embeddedLatex: string[] = []
  missingEquations = 0
  partialEquations = 0
  equationChars = 0
  eqFields = 0
  images = 0
  readonly warnings = new Set<string>()

  constructor(init: {
    builder: DocBuilder
    rels: Map<string, Rel>
    styles: Map<string, StyleDef>
    defaultStyle: string | undefined
    numbering: Numbering
    equations: Map<string, EquationResult | null>
    useRendered: boolean
  }) {
    this.builder = init.builder
    this.rels = init.rels
    this.styles = init.styles
    this.defaultStyle = init.defaultStyle
    this.numbering = init.numbering
    this.equations = init.equations
    this.useRendered = init.useRendered
  }

  /** 沿 basedOn 链找样式属性 */
  styleChain(id: string | undefined): StyleDef[] {
    const out: StyleDef[] = []
    let cur = id
    for (let k = 0; cur && k < 12; k++) {
      const s = this.styles.get(cur)
      if (!s) break
      out.push(s)
      cur = s.basedOn
    }
    return out
  }
}

/* ------------------------------ 样式 ------------------------------ */

function readStyles(root: XElement | null): { styles: Map<string, StyleDef>; defaultStyle?: string } {
  const styles = new Map<string, StyleDef>()
  let defaultStyle: string | undefined
  const container = root ? child(root, 'w:styles') : undefined
  for (const st of kids(container, 'w:style')) {
    if ((st.attrs['w:type'] ?? 'paragraph') !== 'paragraph') continue
    const id = st.attrs['w:styleId'] ?? ''
    const pPr = child(st, 'w:pPr')
    const numPr = child(pPr, 'w:numPr')
    const outline = attr(child(pPr, 'w:outlineLvl'), 'w:val')
    const def: StyleDef = {
      name: attr(child(st, 'w:name'), 'w:val') ?? id,
      basedOn: attr(child(st, 'w:basedOn'), 'w:val'),
      outline: outline !== undefined ? Number(outline) : undefined,
      numId: attr(child(numPr, 'w:numId'), 'w:val'),
      ilvl: attr(child(numPr, 'w:ilvl'), 'w:val') !== undefined ? Number(attr(child(numPr, 'w:ilvl'), 'w:val')) : undefined,
      pageBreakBefore: child(pPr, 'w:pageBreakBefore') ? isOn(child(pPr, 'w:pageBreakBefore')) : undefined,
    }
    styles.set(id, def)
    if (isOn(st, 'w:default') && st.attrs['w:default'] !== undefined) defaultStyle = id
  }
  return { styles, defaultStyle }
}

/** 标题级别（0 起），不是标题返回 undefined */
function headingLevel(ctx: DocxContext, pPr: XElement | undefined, styleId: string | undefined): number | undefined {
  const direct = attr(child(pPr, 'w:outlineLvl'), 'w:val')
  if (direct !== undefined) {
    const v = Number(direct)
    return v >= 0 && v < 9 ? v : undefined
  }
  for (const s of ctx.styleChain(styleId)) {
    if (s.outline !== undefined) return s.outline >= 0 && s.outline < 9 ? s.outline : undefined
    const n = s.name.trim()
    const m = /^heading\s*(\d)$/i.exec(n) ?? /^标题\s*(\d)$/.exec(n)
    if (m) return Number(m[1]) - 1
    if (/^(title|标题)$/i.test(n)) return 0
  }
  return undefined
}

function paragraphNumPr(ctx: DocxContext, pPr: XElement | undefined, styleId: string | undefined): { numId: string; ilvl: number } | null {
  const numPr = child(pPr, 'w:numPr')
  let numId = attr(child(numPr, 'w:numId'), 'w:val')
  let ilvl = attr(child(numPr, 'w:ilvl'), 'w:val') !== undefined ? Number(attr(child(numPr, 'w:ilvl'), 'w:val')) : undefined
  for (const s of ctx.styleChain(styleId)) {
    if (numId === undefined && s.numId !== undefined) numId = s.numId
    if (ilvl === undefined && s.ilvl !== undefined) ilvl = s.ilvl
  }
  if (!numId || numId === '0') return null
  return { numId, ilvl: ilvl ?? 0 }
}

function pageBreakBefore(ctx: DocxContext, pPr: XElement | undefined, styleId: string | undefined): boolean {
  const direct = child(pPr, 'w:pageBreakBefore')
  if (direct) return isOn(direct)
  for (const s of ctx.styleChain(styleId)) if (s.pageBreakBefore !== undefined) return s.pageBreakBefore
  return false
}

/* ------------------------------ 行内内容 ------------------------------ */

interface InlineResult {
  text: string
  maths: { latex: string; display: boolean; embedded?: boolean }[]
  visibleText: boolean // 除公式外有没有可见文字
  images: ImageRef[]
  textboxes: XElement[]
}

const BLANK_RE = /^[\s　 ]+$/
const SCRIPT_OK_RE = /^[A-Za-z0-9+\-−=()′'*,.Ͱ-Ͽ]+$/

/** 收集元素下（不进入文本框内部）的指定元素 */
function collectShallow(el: XElement, names: Set<string>, out: XElement[] = []): XElement[] {
  for (const c of el.children) {
    if (c.type !== 'el') continue
    if (names.has(c.name)) out.push(c)
    if (c.name === 'w:txbxContent') continue
    if (c.name === 'mc:AlternateContent') {
      const ch = chooseAlternate(c)
      if (ch) collectShallow(ch, names, out)
      continue
    }
    collectShallow(c, names, out)
  }
  return out
}

class InlineCollector {
  private readonly ctx: DocxContext
  private readonly sink: BreakSink
  private parts: string[] = []
  maths: InlineResult['maths'] = []
  visibleText = false
  images: ImageRef[] = []
  textboxes: XElement[] = []

  constructor(ctx: DocxContext, sink: BreakSink) {
    this.ctx = ctx
    this.sink = sink
  }

  result(): InlineResult {
    return {
      text: tidyInline(this.parts.join('')),
      maths: this.maths,
      visibleText: this.visibleText,
      images: this.images,
      textboxes: this.textboxes,
    }
  }

  private push(s: string, visible: boolean) {
    if (!s) return
    this.parts.push(s)
    if (visible && /\S/.test(s)) {
      this.visibleText = true
      this.sink.hasContent = true
      const top = this.ctx.fields[this.ctx.fields.length - 1]
      if (top) top.hadResult = true
    }
  }

  private fieldVisible(): boolean {
    return this.ctx.fields.every((f) => f.inResult)
  }

  private pageBreak(kind: 'br' | 'rendered') {
    if (kind === 'rendered' ? !this.ctx.useRendered : this.ctx.useRendered) return
    if (!this.sink.hasContent) this.ctx.page++
    else this.sink.pending++
  }

  walk(el: XElement | undefined): void {
    if (!el) return
    for (const c of el.children) {
      if (c.type !== 'el') continue
      switch (c.name) {
        case 'w:r':
          this.run(c)
          break
        case 'm:oMath':
          this.math(c, false)
          break
        case 'm:oMathPara':
          this.math(c, true)
          break
        case 'w:hyperlink':
        case 'w:ins':
        case 'w:moveTo':
        case 'w:smartTag':
        case 'w:customXml':
        case 'w:fldSimple':
        case 'w:bdo':
        case 'w:dir':
        case 'w:sdtContent':
          this.walk(c)
          break
        case 'w:sdt':
          this.walk(child(c, 'w:sdtContent'))
          break
        case 'mc:AlternateContent':
          this.walk(chooseAlternate(c))
          break
        default:
          break // w:pPr、w:del、书签、批注范围等
      }
    }
  }

  private math(el: XElement, display: boolean) {
    if (!this.fieldVisible()) return
    const latex = mathToLatex(el)
    if (!latex) return
    this.maths.push({ latex, display })
    this.parts.push(display ? `$$${latex}$$` : `$${latex}$`)
    this.sink.hasContent = true
  }

  private run(r: XElement) {
    const rPr = child(r, 'w:rPr')
    if (isOn(child(rPr, 'w:vanish'))) return // 隐藏文字
    const va = attr(child(rPr, 'w:vertAlign'), 'w:val')
    const u = child(rPr, 'w:u')
    const underline = !!u && (attr(u, 'w:val') ?? 'single') !== 'none'
    const fonts = child(rPr, 'w:rFonts')
    const symFont = fonts
      ? [fonts.attrs['w:ascii'], fonts.attrs['w:hAnsi'], fonts.attrs['w:cs']].find((f) => f && /symbol|wingdings|webdings/i.test(f))
      : undefined
    this.runContent(r, { va, underline, symFont })
  }

  private runContent(container: XElement, fmt: { va?: string; underline: boolean; symFont?: string }) {
    for (const c of container.children) {
      if (c.type !== 'el') continue
      switch (c.name) {
        case 'w:t': {
          if (!this.fieldVisible()) break
          let t = textContent(c)
          if (fmt.symFont) t = Array.from(t, (ch) => mapSymbolFontChar(fmt.symFont as string, ch.codePointAt(0) ?? 0)).join('')
          this.text(t, fmt)
          break
        }
        case 'w:tab':
        case 'w:ptab':
          if (this.fieldVisible()) this.push('\t', false)
          break
        case 'w:br': {
          const type = c.attrs['w:type']
          if (type === 'page') this.pageBreak('br')
          else if (this.fieldVisible()) this.push('\n', false)
          break
        }
        case 'w:cr':
          if (this.fieldVisible()) this.push('\n', false)
          break
        case 'w:sym': {
          const code = parseInt(c.attrs['w:char'] ?? '', 16)
          if (Number.isFinite(code) && this.fieldVisible()) this.text(mapSymbolFontChar(c.attrs['w:font'] ?? '', code), fmt)
          break
        }
        case 'w:noBreakHyphen':
          if (this.fieldVisible()) this.push('-', true)
          break
        case 'w:lastRenderedPageBreak':
          this.pageBreak('rendered')
          break
        case 'w:fldChar': {
          const type = c.attrs['w:fldCharType']
          if (type === 'begin') this.ctx.fields.push({ instr: '', inResult: false, hadResult: false })
          else if (type === 'separate') {
            const top = this.ctx.fields[this.ctx.fields.length - 1]
            if (top) top.inResult = true
          } else if (type === 'end') {
            const top = this.ctx.fields.pop()
            if (top) this.fieldEnd(top)
          }
          break
        }
        case 'w:instrText': {
          const top = this.ctx.fields[this.ctx.fields.length - 1]
          if (top && !top.inResult) top.instr += textContent(c)
          break
        }
        case 'w:drawing':
          if (this.fieldVisible()) this.drawing(c)
          break
        case 'w:pict':
          if (this.fieldVisible()) this.vml(c)
          break
        case 'w:object':
          if (this.fieldVisible()) this.object(c)
          break
        case 'mc:AlternateContent': {
          const ch = chooseAlternate(c)
          if (ch) this.runContent(ch, fmt)
          break
        }
        case 'w:ruby':
          this.walk(child(c, 'w:rubyBase'))
          break
        default:
          break
      }
    }
  }

  private text(raw: string, fmt: { va?: string; underline: boolean }) {
    const t = raw.replace(INVISIBLE_RE, '')
    if (!t) return
    if (fmt.underline && BLANK_RE.test(t)) {
      // 下划线空白 = 填空横线
      const last = this.parts[this.parts.length - 1] ?? ''
      if (!last.endsWith('____')) this.push('____', true)
      return
    }
    if ((fmt.va === 'superscript' || fmt.va === 'subscript') && SCRIPT_OK_RE.test(t)) {
      const tex = unicodeMathToLatex(t)
      this.push(fmt.va === 'superscript' ? `$^{${tex}}$` : `$_{${tex}}$`, true)
      return
    }
    this.push(t.replace(/\$/g, '\\$'), true)
  }

  private fieldEnd(f: FieldFrame) {
    const instr = f.instr.trim()
    if (/^eq\s/i.test(instr) || /^eq$/i.test(instr)) {
      this.ctx.eqFields++
      // EQ 域一般不缓存结果；有结果文字时以结果为准，避免重复
      if (!f.hadResult) {
        const latex = eqFieldToLatex(instr)
        if (latex && !/[\\^_{}]/.test(latex)) {
          // 带圈数字之类的结果其实是普通文字
          this.push(latex, true)
        } else if (latex) {
          this.maths.push({ latex, display: false })
          this.parts.push(`$${latex}$`)
          this.sink.hasContent = true
        }
      }
    }
  }

  private image(rid: string | undefined, alt: string) {
    if (!rid) return
    const rel = this.ctx.rels.get(rid)
    if (!rel) return
    this.images.push({ path: rel.target, alt })
    this.ctx.images++
    this.sink.hasContent = true
  }

  private drawing(d: XElement) {
    const docPr = collectShallow(d, new Set(['wp:docPr']))[0]
    const alt = (docPr?.attrs.descr || docPr?.attrs.title || '').trim()
    const seen = new Set<string>()
    for (const blip of collectShallow(d, new Set(['a:blip']))) {
      const rid = blip.attrs['r:embed'] ?? blip.attrs['r:link']
      if (!rid || seen.has(rid)) continue
      seen.add(rid)
      this.image(rid, alt)
    }
    for (const ch of collectShallow(d, new Set(['c:chart']))) {
      const rel = this.ctx.rels.get(ch.attrs['r:id'] ?? '')
      if (rel) {
        this.images.push({ path: rel.target, alt: alt || '图表' })
        this.ctx.images++
      }
    }
    this.textboxes.push(...collectShallow(d, new Set(['w:txbxContent'])))
  }

  private vml(pict: XElement) {
    for (const im of collectShallow(pict, new Set(['v:imagedata']))) this.image(im.attrs['r:id'] ?? im.attrs['o:relid'], im.attrs['o:title'] ?? '')
    this.textboxes.push(...collectShallow(pict, new Set(['w:txbxContent'])))
  }

  private object(obj: XElement) {
    const ole = collectShallow(obj, new Set(['o:OLEObject']))[0]
    if (ole && isEquation(ole)) {
      const eq = this.ctx.equations.get(equationPath(this.ctx.rels.get(ole.attrs['r:id'])) ?? '')
      // 同一关系可能在很多段里重复引用，单独限制展开后的文字量。
      if (eq && this.ctx.equationChars + eq.latex.length <= 5_000_000) {
        this.ctx.equationChars += eq.latex.length
        this.ctx.embeddedLatex.push(eq.latex)
        if (eq.partial) this.ctx.partialEquations++
        this.maths.push({ ...eq, display: false, embedded: true })
        this.parts.push(`$${eq.latex}$`)
        this.sink.hasContent = true
        const field = this.ctx.fields.at(-1)
        if (field) field.hadResult = true
      } else {
        this.ctx.missingEquations++
        this.push('[公式]', true)
      }
      return
    }
    // 其他嵌入对象：用预览图
    this.vml(obj)
  }
}

/** 行内文字收尾：去掉行尾空白、合并多余空行 */
function tidyInline(s: string): string {
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t ]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \t 　\n]+/, '')
    .replace(/[ \t 　\n]+$/, '')
}

/* ------------------------------ 块级遍历 ------------------------------ */

const SECTION_HEAD_RE = /^[一二三四五六七八九十]+\s*[、.．]/
const CHAPTER_RE = /^第[一二三四五六七八九十百\d]+\s*[章节部分篇讲]/

function emitImages(ctx: DocxContext, images: ImageRef[]) {
  for (const im of images) ctx.builder.add(ctx.page, 'image', `![${im.alt.replace(/[\[\]]/g, '')}](${im.path})`)
}

function handleParagraph(p: XElement, ctx: DocxContext) {
  const pPr = child(p, 'w:pPr')
  const styleId = attr(child(pPr, 'w:pStyle'), 'w:val') ?? ctx.defaultStyle
  if (!ctx.useRendered && ctx.anyContent && pageBreakBefore(ctx, pPr, styleId)) ctx.page++
  const sink: BreakSink = { hasContent: false, pending: 0 }
  const col = new InlineCollector(ctx, sink)
  col.walk(p)
  const res = col.result()
  const num = paragraphNumPr(ctx, pPr, styleId)
  const label = num ? ctx.numbering.next(num.numId, num.ilvl) : null
  let text = res.text
  if (label && label.label && text) text = label.label + label.suffix + text
  if (text) {
    ctx.anyContent = true
    const plain = text.replace(/\$\$?[^$]*\$\$?/g, '')
    const level = headingLevel(ctx, pPr, styleId)
    const onlyMath = res.maths.length > 0 && !res.visibleText && !(label && label.label)
    if (onlyMath) {
      const latex = res.maths.map((m) => m.latex).join(' \\\\ ')
      ctx.builder.add(ctx.page, 'formula', `$$${latex}$$`, { latex, from: res.maths.some((m) => m.embedded) ? 'text' : 'omml' })
    } else if (level !== undefined) {
      ctx.builder.add(ctx.page, 'heading', text, { meta: { level: Math.min(6, level + 1) } })
    } else if ((SECTION_HEAD_RE.test(plain) || CHAPTER_RE.test(plain)) && countChars(plain) <= 80 && !res.maths.some((m) => m.display)) {
      ctx.builder.add(ctx.page, 'heading', text, { meta: { level: CHAPTER_RE.test(plain) ? 1 : 2 } })
    } else if (label) {
      ctx.builder.add(ctx.page, 'list_item', text, { meta: { bullet: label.bullet } })
    } else {
      ctx.builder.add(ctx.page, 'paragraph', text)
    }
  }
  if (res.images.length) ctx.anyContent = true
  emitImages(ctx, res.images)
  for (const tb of res.textboxes) walkBody(tb, ctx)
  ctx.page += sink.pending
}

/** 表格单元格里的段落：拼成单元格文字 */
function cellText(tc: XElement, ctx: DocxContext, sink: BreakSink, images: ImageRef[], textboxes: XElement[]): string {
  const lines: string[] = []
  const visit = (container: XElement) => {
    for (const c of kids(container)) {
      if (c.name === 'w:p') {
        const pPr = child(c, 'w:pPr')
        const styleId = attr(child(pPr, 'w:pStyle'), 'w:val') ?? ctx.defaultStyle
        const col = new InlineCollector(ctx, sink)
        col.walk(c)
        const res = col.result()
        const num = paragraphNumPr(ctx, pPr, styleId)
        const label = num ? ctx.numbering.next(num.numId, num.ilvl) : null
        let t = res.text
        if (label?.label && t) t = label.label + label.suffix + t
        if (t) lines.push(t)
        images.push(...res.images)
        textboxes.push(...res.textboxes)
      } else if (c.name === 'w:tbl') {
        for (const tr of tableRows(c)) for (const inner of rowCells(tr)) visit(inner)
      } else if (c.name === 'w:sdt') {
        const content = child(c, 'w:sdtContent')
        if (content) visit(content)
      } else if (c.name === 'w:customXml') visit(c)
    }
  }
  visit(tc)
  return lines.join('\n')
}

function tableRows(tbl: XElement): XElement[] {
  const rows: XElement[] = []
  for (const c of kids(tbl)) {
    if (c.name === 'w:tr') rows.push(c)
    else if (c.name === 'w:sdt') rows.push(...tableRows(child(c, 'w:sdtContent') ?? c))
    else if (c.name === 'w:customXml') rows.push(...tableRows(c))
  }
  return rows
}

function rowCells(tr: XElement): XElement[] {
  const cells: XElement[] = []
  for (const c of kids(tr)) {
    if (c.name === 'w:tc') cells.push(c)
    else if (c.name === 'w:sdt') cells.push(...rowCells(child(c, 'w:sdtContent') ?? c))
    else if (c.name === 'w:customXml') cells.push(...rowCells(c))
  }
  return cells
}

/** 单元格文字转义：公式里的 | 换成 \vert，文字里的 | 转义，换行换成 <br> */
export function escapeCell(s: string): string {
  let out = ''
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === '\\' && i + 1 < s.length) {
      out += s.slice(i, i + 2)
      i += 2
      continue
    }
    if (c === '$') {
      const display = s[i + 1] === '$'
      const open = display ? '$$' : '$'
      const end = formulaEnd(s, i, display)
      if (end > 0) {
        const body = s.slice(i + open.length, end)
          // 数组列格式里的竖线是分隔线。用它的字符码保留列格式，同时避开表格分栏符。
          .replace(/\\begin\{array\}\{[lcr:|]+\}/g, (spec) => spec.replace(/\|/g, '\\char124 '))
          .replace(/\\\|/g, '\\Vert ').replace(/\|/g, '\\vert ')
        out += open + body + open
        i = end + open.length
        continue
      }
    }
    if (c === '|') out += '\\|'
    else if (c === '\n') out += '<br>'
    else out += c
    i++
  }
  return out
}

function handleTable(tbl: XElement, ctx: DocxContext) {
  const rows = tableRows(tbl)
  const cellsByRow = rows.map(rowCells)
  // 单列表格多是版式框（把整道题框起来），按普通段落展开
  if (cellsByRow.every((cells) => cells.length <= 1)) {
    for (const cells of cellsByRow) for (const tc of cells) walkBody(tc, ctx)
    return
  }
  const sink: BreakSink = { hasContent: false, pending: 0 }
  const images: ImageRef[] = []
  const textboxes: XElement[] = []
  const grid: string[][] = []
  for (const cells of cellsByRow) {
    const row: string[] = []
    for (const tc of cells) {
      const tcPr = child(tc, 'w:tcPr')
      const vMerge = child(tcPr, 'w:vMerge')
      const continued = !!vMerge && (attr(vMerge, 'w:val') ?? 'continue') === 'continue'
      const text = continued ? '' : cellText(tc, ctx, sink, images, textboxes)
      row.push(escapeCell(text))
      const span = Number(attr(child(tcPr, 'w:gridSpan'), 'w:val') ?? '1')
      for (let k = 1; k < span; k++) row.push('')
    }
    grid.push(row)
  }
  const ncol = Math.max(0, ...grid.map((r) => r.length))
  const nonEmpty = grid.some((r) => r.some((c) => c.trim()))
  if (nonEmpty && ncol > 0) {
    const line = (r: string[]) => `| ${[...r, ...Array(ncol - r.length).fill('')].map((c) => c.trim()).join(' | ')} |`
    const md = [line(grid[0]), `|${' --- |'.repeat(ncol)}`, ...grid.slice(1).map(line)].join('\n')
    ctx.anyContent = true
    ctx.builder.add(ctx.page, 'table', md)
  }
  emitImages(ctx, images)
  for (const tb of textboxes) walkBody(tb, ctx)
  ctx.page += sink.pending
}

function walkBody(container: XElement, ctx: DocxContext) {
  for (const c of kids(container)) {
    switch (c.name) {
      case 'w:p':
        handleParagraph(c, ctx)
        break
      case 'w:tbl':
        handleTable(c, ctx)
        break
      case 'w:sdt': {
        const content = child(c, 'w:sdtContent')
        if (content) walkBody(content, ctx)
        break
      }
      case 'w:customXml':
      case 'w:ins':
      case 'w:moveTo':
      case 'w:txbxContent':
        walkBody(c, ctx)
        break
      case 'mc:AlternateContent': {
        const ch = chooseAlternate(c)
        if (ch) walkBody(ch, ctx)
        break
      }
      case 'w:altChunk':
        ctx.warnings.add('文档里有嵌入的外部内容块（altChunk），这部分没有解析')
        break
      default:
        break
    }
  }
}

/** 文档里有没有 Word 记下的排版分页 */
function hasRenderedBreaks(xml: string): boolean {
  return xml.includes('lastRenderedPageBreak')
}

export interface ParsedParts {
  blocks: Block[]
  pages: SourcePage[]
  warnings: string[]
  /** 按正文中可见的对象次数统计，重复使用同一份嵌入文件也逐次计数。 */
  equations: { latex: string[]; missing: number; partial: number }
  /** 页眉文字（不进正文块）：很多试卷模板把学校、学年学期印在页眉里，读卷头时用 */
  pageHeaderText?: string
}

/** 页眉部件里的纯文字（只取 w:t，不取域代码） */
async function pageHeaderText(pkg: OoxmlPackage, rels: Map<string, Rel>): Promise<string> {
  const lines: string[] = []
  for (const r of rels.values()) {
    if (r.type !== 'header' || r.external) continue
    const root = await pkg.xml(r.target)
    if (!root) continue
    const visit = (el: XElement) => {
      for (const c of kids(el)) {
        if (c.name === 'w:p') {
          const text = descendantsText(c).trim()
          if (text && !lines.includes(text)) lines.push(text)
        } else visit(c)
      }
    }
    visit(root)
  }
  return lines.join('\n')
}

function descendantsText(el: XElement): string {
  let s = ''
  for (const c of kids(el)) {
    if (c.name === 'w:t') s += textContent(c)
    else if (c.name === 'w:tab') s += ' '
    else if (c.name !== 'w:instrText' && c.name !== 'w:delText') s += descendantsText(c)
  }
  return s
}

const isEquation = (ole: XElement) => /^Equation\.|MathType|DSMT|KSEE/i.test(ole.attrs.ProgID ?? '')

function equationPath(rel: Rel | undefined): string | undefined {
  if (rel && !rel.external && rel.type === 'oleObject' && /^word\/embeddings\//i.test(rel.target)) return rel.target.toLowerCase()
}

async function readEquations(pkg: OoxmlPackage, body: XElement | undefined, rels: Map<string, Rel>) {
  const equations = new Map<string, EquationResult | null>()
  if (!body) return equations
  // 先只找引用，再逐个解压；表格和文本框仍由原来的同步段落遍历按顺序输出。
  const pending = [body]
  while (pending.length) {
    const el = pending.pop()!
    if (el.name !== 'o:OLEObject') {
      for (const c of kids(el)) pending.push(c)
      continue
    }
    if (!isEquation(el)) continue
    const path = equationPath(rels.get(el.attrs['r:id']))
    if (!path || equations.has(path)) continue
    let result: EquationResult | null = null
    try {
      const file = await pkg.bytes(path, 8 * 1024 * 1024)
      if (file) {
        const latex = /^Equation\.Ribbit$/i.test(el.attrs.ProgID) ? ribbitLatex(file) : null
        if (latex) result = { latex, partial: false }
        else {
          const native = equationMtef(file)
          if (native) result = mtefToLatex(native)
        }
      }
    } catch (e) {
      if (e instanceof ZipLimitError) throw e
    }
    equations.set(path, result)
  }
  return equations
}

export async function parseDocx(buf: Uint8Array, sourceId: string): Promise<ParsedParts> {
  const pkg = await OoxmlPackage.open(buf)
  const main = await pkg.mainPart('word/document.xml')
  const xml = await pkg.text(main)
  if (xml === null) throw new Error('找不到 word/document.xml，不是有效的 docx')
  const rels = await pkg.rels(main)
  const typeTarget = (type: string) => [...rels.values()].find((r) => r.type === type && !r.external)?.target
  const stylesPath = typeTarget('styles')
  const numberingPath = typeTarget('numbering')
  const { styles, defaultStyle } = readStyles(stylesPath ? await pkg.xml(stylesPath) : null)
  const numbering = new Numbering(numberingPath ? await pkg.xml(numberingPath) : null)
  const builder = new DocBuilder(sourceId)
  const doc = parseXml(xml)
  const body = child(child(doc, 'w:document'), 'w:body')
  const ctx = new DocxContext({
    builder,
    rels,
    styles,
    defaultStyle,
    numbering,
    equations: await readEquations(pkg, body, rels),
    useRendered: hasRenderedBreaks(xml),
  })
  if (body) walkBody(body, ctx)
  builder.touchPage(1)

  const warnings = [...ctx.warnings]
  if (ctx.missingEquations) warnings.push(`有 ${ctx.missingEquations} 个公式没读出来，已在原处标为「[公式]」`)
  if (ctx.partialEquations) warnings.push(`有 ${ctx.partialEquations} 个公式只读出了一部分，请对照原件核对`)
  if (ctx.eqFields) warnings.push(`有 ${ctx.eqFields} 个老式公式，读出来可能不完整`)
  if (ctx.images) warnings.push(`有 ${ctx.images} 张图片，图片里的字读不到`)
  const equations = { latex: ctx.embeddedLatex, missing: ctx.missingEquations, partial: ctx.partialEquations }
  return { blocks: builder.blocks, pages: builder.pages(), warnings, pageHeaderText: await pageHeaderText(pkg, rels), equations }
}

