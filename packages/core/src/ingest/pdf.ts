/**
 * PDF 解析：unpdf（pdf.js）逐页取文字层。
 * - 每页算字数、乱码；字太少或乱码 → needsVision
 * - 按题号/选项/大题标题把行归成块
 * - 结构被拉平的公式页标记 mathHeavy。文字行内夹有公式小图时，同时标记 needsVision。
 */
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf'
import type { Block, SourcePage } from '../types.ts'
import { DocBuilder, countChars } from './util.ts'
import { analyzeGarbled } from './garbled.ts'
import { hasInlineImages } from './pdf-images.ts'

/** 字数少于这个值的页视为没有文字层（扫描件/纯图片页） */
const MIN_CHARS = 40

const START_RE =
  /^(\d{1,2}\s*[．.、]|[（(]\s*\d{1,2}\s*[)）]|[一二三四五六七八九十]+\s*[、.．]|第\s*[一二三四五六七八九十\d]+\s*[章节部分题讲]|[（(]\s*[A-H]\s*[)）]|[A-H]\s*[．.、])/
const SECTION_RE = /^[一二三四五六七八九十]+\s*[、.．]|^第\s*[一二三四五六七八九十\d]+\s*[章节部分讲]/
const FOOTER_RE = /第\s*\d+\s*页.{0,4}共\s*\d+\s*页\s*$|^\s*[-—–]?\s*\d+\s*[-—–]?\s*$/
const SCORE_BOX_RE = /^(得分|阅卷人|评卷人|阅卷教师|核分人|复核人)(\s+(得分|阅卷人|评卷人|阅卷教师|核分人|复核人))*$/

/** 康熙部首、兼容汉字换成常用汉字（PDF 字体映射常见问题），去掉控制字符 */
export function cleanPdfText(s: string): string {
  return s
    .replace(/[⺀-⿟豈-﫿]/g, (c) => c.normalize('NFKC'))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+$/, ''))
    .join('\n')
}

/** 连续的矩阵行、数学符号密度，以及断行散落的上下标或分式。 */
export function mathHeaviness(text: string): { mathChars: number; matrixRows: number; heavy: boolean } {
  const mathChars = (text.match(/[α-ωΑ-Ω∑∫√≤≥≠±×÷⋯⋮⋱∞∂∈−λξ]/g) ?? []).length
  const matrixRow = /^[(|（\[［│]?\s*(?:[−-]?\s*(?:\d+|[a-zA-Z]|[⋯⋮⋱])\s+)+[−-]?\s*(?:\d+|[a-zA-Z]|[⋯⋮⋱])\s*[\])|）］│]?$/u
  let matrixRows = 0
  let adjacentRows = 0
  let longestRun = 0
  let fragments = 0
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    if (matrixRow.test(t)) {
      matrixRows++
      longestRun = Math.max(longestRun, ++adjacentRows)
    } else adjacentRows = 0
    if (/^[a-zA-Zα-ωΑ-Ω]?\s*[−-]?\d{1,2}$/.test(t)) fragments++
  }
  const operators = (text.match(/[a-zA-Zα-ωΑ-Ω\d)）]\s*[=＝+^_／/]\s*[a-zA-Zα-ωΑ-Ω\d(（]/g) ?? []).length
  const matrixClue = /矩阵|行列式|方程组|array|[│⎛⎜⎝⎞⎟⎠]/i.test(text)
  const heavy = longestRun >= 3 || (longestRun >= 2 && matrixClue)
    || (mathChars >= 15 && (mathChars / Math.max(1, countChars(text)) >= 0.012 || operators >= 3))
    || (fragments >= 3 && operators >= 3)
  return { mathChars, matrixRows, heavy }
}

function linesToBlocks(builder: DocBuilder, page: number, text: string) {
  let cur: string[] = []
  const flush = () => {
    const t = cur.join('\n').trim()
    cur = []
    if (!t) return
    const first = t.split('\n')[0]
    if (SECTION_RE.test(first) && countChars(t) <= 80) builder.add(page, 'heading', t, { meta: { level: 2 } })
    else builder.add(page, 'paragraph', t)
  }
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) {
      flush()
      continue
    }
    // 页脚、「得分/阅卷人」栏、大题标题：各自单独成块，不和下一题粘在一起
    if (FOOTER_RE.test(t) || SCORE_BOX_RE.test(t) || (SECTION_RE.test(t) && countChars(t) <= 80)) {
      flush()
      cur.push(t)
      flush()
      continue
    }
    if (START_RE.test(t)) flush()
    cur.push(line)
  }
  flush()
}

export interface ParsedParts {
  blocks: Block[]
  pages: SourcePage[]
  warnings: string[]
  inlineImagePages: number[]
}

export const inlineImageWarning = (pages: number[]) =>
  `第 ${pages.join('、')} 页的文字里夹着小图，可能有公式没读出。可用看图识别补全`

export async function parsePdf(buf: Uint8Array, sourceId: string): Promise<ParsedParts> {
  const warnings: string[] = []
  const builder = new DocBuilder(sourceId)
  // pdf.js 可能会接管（detach）传入的缓冲区，这里复制一份
  const data = new Uint8Array(buf)
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>
  try {
    pdf = await getDocumentProxy(data, { verbosity: 0 })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    warnings.push(/password/i.test(msg) ? 'PDF 设了打开密码，无法读取' : `PDF 无法打开：${msg}`)
    return { blocks: [], pages: [], warnings, inlineImagePages: [] }
  }
  try {
    const totalPages = pdf.numPages
    const library = await getResolvedPDFJS()
    const heavyPages = new Set<number>()
    const inlinePages = new Set<number>()
    const unchecked: number[] = []
    const garbledReasons = new Set<string>()
    for (let k = 0; k < totalPages; k++) {
      const page = k + 1
      builder.touchPage(page)
      const proxy = await pdf.getPage(page)
      let pageText: string
      try {
        const content = await proxy.getTextContent()
        pageText = cleanPdfText(content.items.map((t) => 'str' in t ? t.str + (t.hasEOL ? '\n' : '') : '').join(''))
        if (pageText.trim() && await hasInlineImages(proxy, content, library).catch(() => { unchecked.push(page); return false })) {
          inlinePages.add(page)
        }
      } finally {
        proxy.cleanup()
      }
      linesToBlocks(builder, page, pageText)
      if (!inlinePages.has(page) && mathHeaviness(pageText).heavy) heavyPages.add(page)
      for (const r of analyzeGarbled(pageText).reasons) garbledReasons.add(r)
    }
    const pages = builder.pages({ needsVision: (p) => p.garbled || p.charCount < MIN_CHARS || inlinePages.has(p.page) })
    for (const p of pages) if (heavyPages.has(p.page) || inlinePages.has(p.page)) p.mathHeavy = true
    const empty = pages.filter((p) => p.charCount < MIN_CHARS && !inlinePages.has(p.page)).map((p) => p.page)
    if (totalPages && empty.length === totalPages) warnings.push('这份 PDF 是扫描件，直接读不出字，要让 AI 看图识别')
    else if (empty.length) warnings.push(`第 ${empty.join('、')} 页几乎没有文字（可能是图片），要让 AI 看图识别`)
    if (garbledReasons.size) warnings.push('有的页读出来是乱码，要让 AI 看图识别')
    const inlineImagePages = [...inlinePages]
    if (inlinePages.size) warnings.push(inlineImageWarning(inlineImagePages))
    if (unchecked.length) warnings.push(`第 ${unchecked.join('、')} 页的图片无法检查，请对照原件核对公式`)
    if (heavyPages.size)
      warnings.push(`第 ${[...heavyPages].join('、')} 页公式较多，直接读可能读错，建议让 AI 看图重读`)
    return { blocks: builder.blocks, pages, warnings, inlineImagePages }
  } finally {
    await pdf.loadingTask.destroy().catch(() => {})
  }
}
