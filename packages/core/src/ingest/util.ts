/**
 * ingest 共用小工具：哈希、块与页的组装、行内公式提取、LaTeX 规范化（用于比较）。
 */
import { createHash } from 'node:crypto'
import type { Block, BlockKind, SourcePage } from '../types.ts'
import { detectGarbled } from './garbled.ts'

export function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** 非空白字符数 */
export function countChars(s: string): number {
  let n = 0
  for (const ch of s) if (!/\s/.test(ch)) n++
  return n
}

/** 块的排版信息（不进 Block，只用来拼页面 Markdown） */
export interface BlockMeta {
  level?: number // 标题级别 1–6
  bullet?: boolean // 无序列表
}

export interface PageFacts {
  page: number
  charCount: number
  garbled: boolean
  imageCount: number
}

export interface PagePolicy {
  /** 判断某页要不要送视觉模型；默认见 defaultNeedsVision */
  needsVision?: (p: PageFacts) => boolean
}

/** 按页累积块，最后生成 SourcePage[] */
export class DocBuilder {
  readonly sourceId: string
  readonly blocks: Block[] = []
  private readonly metas: BlockMeta[] = []
  private readonly orderByPage = new Map<number, number>()
  private maxPage = 0

  constructor(sourceId: string) {
    this.sourceId = sourceId
  }

  /** 记一页（即使没有块也要出现在 pages 里） */
  touchPage(page: number): void {
    if (page > this.maxPage) this.maxPage = page
  }

  add(
    page: number,
    kind: BlockKind,
    text: string,
    opts: { latex?: string; from?: Block['from']; meta?: BlockMeta; confidence?: number } = {},
  ): Block | null {
    if (!text.trim() && kind !== 'image') return null
    this.touchPage(page)
    const order = (this.orderByPage.get(page) ?? 0) + 1
    this.orderByPage.set(page, order)
    const block: Block = {
      id: `${this.sourceId}:${page}:${order}`,
      kind,
      page,
      order,
      text,
      from: opts.from ?? 'text',
    }
    if (opts.latex !== undefined) block.latex = opts.latex
    if (opts.confidence !== undefined) block.confidence = opts.confidence
    this.blocks.push(block)
    this.metas.push(opts.meta ?? {})
    return block
  }

  /** 生成各页：全文是块的 Markdown 拼接 */
  pages(policy: PagePolicy = {}): SourcePage[] {
    const byPage = new Map<number, string[]>()
    const images = new Map<number, number>()
    this.blocks.forEach((b, i) => {
      const arr = byPage.get(b.page) ?? []
      arr.push(renderBlock(b, this.metas[i]))
      byPage.set(b.page, arr)
      if (b.kind === 'image') images.set(b.page, (images.get(b.page) ?? 0) + 1)
    })
    const out: SourcePage[] = []
    for (let p = 1; p <= this.maxPage; p++) {
      const text = (byPage.get(p) ?? []).join('\n\n')
      const charCount = countChars(text.replace(/!\[[^\]]*\]\([^)]*\)/g, ''))
      const garbled = detectGarbled(text)
      const decide = policy.needsVision ?? defaultNeedsVision
      out.push({ page: p, text, charCount, garbled, needsVision: decide({ page: p, charCount, garbled, imageCount: images.get(p) ?? 0 }) })
    }
    return out
  }
}

/**
 * 默认（docx/pptx）：乱码；或者有图片而文字很少（拍照/截图贴进来的卷子、截图做的课件）；
 * 或者图片多、平均每张图配的文字不到 100 字。
 */
export function defaultNeedsVision(p: PageFacts): boolean {
  if (p.garbled) return true
  if (p.imageCount > 0 && p.charCount < 20) return true
  return p.imageCount >= 2 && p.charCount / p.imageCount < 100
}

function renderBlock(b: Block, meta: BlockMeta): string {
  switch (b.kind) {
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, meta.level ?? 2)))} ${b.text}`
    case 'list_item':
      return meta.bullet ? `- ${b.text}` : b.text
    case 'notes':
      return `> 备注：${b.text.replace(/\n/g, '\n> ')}`
    default:
      return b.text
  }
}

/* ------------------------------ 公式提取 ------------------------------ */

/** 找与起始美元符对应的结束位置，正文中的转义美元符属于公式本身。 */
export function formulaEnd(text: string, start: number, display: boolean): number {
  for (let i = start + (display ? 2 : 1); i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '$' && (!display || text[i + 1] === '$')) return i
  }
  return -1
}

/** 从 Markdown 文字里按顺序取出 $...$ 与 $$...$$ 里的 LaTeX（跳过转义的 \$） */
export function extractFormulas(text: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '\\') {
      i += 2
      continue
    }
    if (c !== '$') {
      i++
      continue
    }
    const display = text[i + 1] === '$'
    const open = display ? 2 : 1
    const found = formulaEnd(text, i, display)
    if (found < 0) break
    out.push(text.slice(i + open, found))
    i = found + open
  }
  return out
}

/** 一个文档里所有公式（formula 块取 latex，其余块从文字里取） */
export function listFormulas(blocks: Block[]): string[] {
  const out: string[] = []
  for (const b of blocks) {
    if (b.kind === 'formula' && b.latex !== undefined) out.push(b.latex)
    else out.push(...extractFormulas(b.text))
  }
  return out
}

/**
 * LaTeX 规范化，用于比较两份公式是否“同一个”：
 * 去空白和间距命令、去 \left \right、统一同义命令、去掉单个记号外面的花括号。
 */
export function normalizeLatex(s: string): string {
  // 换行符 \\ 先换成占位符，免得和 “\ ” 之类的间距命令混淆
  let t = s.replace(/\\\\/g, '\u0001')
  // 先统一命令名（这时空白还在，能正确判断命令边界）
  t = t.replace(/\\(left|right)\s*\./g, '')
  t = t.replace(/\\(left|right|big|Big|bigg|Bigg)[lr]?(?![A-Za-z])/g, '')
  t = t.replace(/\\(lvert|rvert|vert|mid)(?![A-Za-z])/g, '|')
  t = t.replace(/\\(lVert|rVert|Vert)(?![A-Za-z])/g, '\\|')
  t = t.replace(/\\leq(?![A-Za-z])/g, '\\le').replace(/\\geq(?![A-Za-z])/g, '\\ge').replace(/\\neq(?![A-Za-z])/g, '\\ne')
  t = t.replace(/\\[dt]frac(?![A-Za-z])/g, '\\frac')
  t = t.replace(/\\to(?![A-Za-z])/g, '\\rightarrow')
  t = t.replace(/\\(mathrm|text|operatorname|textrm)\s*\{/g, '\\mathrm{')
  // 再去掉间距命令和空白
  t = t.replace(/\\(quad|qquad)(?![A-Za-z])/g, '')
  t = t.replace(/\\[ ,;:!]/g, '')
  t = t.replace(/~/g, '')
  t = t.replace(/\s+/g, '')
  t = t.replace(/[−–]/g, '-')
  // 反复去掉包住单个记号的花括号：{x} → x、{\alpha} → \alpha
  for (;;) {
    const before = t
    t = t.replace(/\{([^{}\\\u0001]|\\[A-Za-z]+)\}/g, '$1')
    if (t === before) break
  }
  return t.replace(/\u0001/g, '\\\\')
}
