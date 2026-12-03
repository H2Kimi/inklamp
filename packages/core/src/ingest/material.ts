import type { Block, SourcePage } from '../types.ts'

type MaterialPage = SourcePage & { blocks?: Block[] }

export interface MaterialPart {
  page: number
  heading?: string
  text: string
}

/** 保留真实页码，按标题切开长笔记；短页可以放在同一个请求里。 */
export function materialChunks(pages: readonly MaterialPage[], maxChars = 4200): MaterialPart[][] {
  const chunks: MaterialPart[][] = []
  let chunk: MaterialPart[] = []
  let size = 0
  const add = (part: MaterialPart) => {
    if (!part.text) return
    if (chunk.length && (size + part.text.length > maxChars || chunk.length >= 8)) {
      chunks.push(chunk)
      chunk = []
      size = 0
    }
    chunk.push(part)
    size += part.text.length
  }
  for (const page of pages) {
    if (page.garbled || !page.text.trim()) continue
    let heading: string | undefined
    let start = 0
    const headers = page.blocks?.filter((b) => b.kind === 'heading').map((b) => b.text.trim()) ?? []
    const emit = (text: string) => {
      let remaining = text.trim()
      while (remaining.length > maxChars) {
        const prefix = remaining.slice(0, maxChars)
        const boundary = Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('。'), prefix.lastIndexOf(' '))
        const cut = boundary >= maxChars * 0.6 ? boundary + 1 : maxChars
        add({ page: page.page, heading, text: remaining.slice(0, cut).trimEnd() })
        remaining = remaining.slice(cut).trimStart()
      }
      add({ page: page.page, heading, text: remaining })
    }
    for (const title of headers) {
      if (!title || title.length > 120) continue
      const offset = page.text.indexOf(title, start)
      if (offset < 0) continue
      // Markdown 的标题标记和标题留在同一段。
      const lineStart = page.text.lastIndexOf('\n', offset) + 1
      const before = page.text.slice(lineStart, offset)
      const at = /^[#\s]*$/.test(before) ? lineStart : offset
      if (at > start) emit(page.text.slice(start, at))
      heading = title
      start = Math.max(start, at)
    }
    emit(page.text.slice(start))
  }
  if (chunk.length) chunks.push(chunk)
  return chunks
}

const CHAPTER = /(?:第\s*([零〇一二两三四五六七八九十百\d]+)\s*[章講讲篇節节]|\b(?:chapter|lecture|unit)\s*(\d+)\b)/iu
const DIGITS = '零一二三四五六七八九'

/** 识别明确的章节序号，适用于标题和文件名。 */
export function chapterNumber(title: string): number | undefined {
  const m = CHAPTER.exec(title.normalize('NFKC'))
  const n = (m?.[1] ?? m?.[2])?.replace(/两/g, '二').replace(/〇/g, '零')
  if (!n) return undefined
  if (/^\d+$/.test(n)) return Number(n)
  let total = 0
  let digit = 0
  for (const x of n) {
    if (x === '百' || x === '十') {
      total += (digit || 1) * (x === '百' ? 100 : 10)
      digit = 0
    } else {
      digit = digit * 10 + DIGITS.indexOf(x)
    }
  }
  return total + digit
}

/** 章节标题按原页顺序返回，页码可用来给知识点定位。 */
export function materialChapters(fileName: string, pages: readonly MaterialPage[]): { title: string; page: number }[] {
  const chapters: { title: string; page: number }[] = []
  const known = new Set<string>()
  const add = (raw: string, page: number) => {
    const title = raw.trim().replace(/^#+\s*/, '').replace(/\s+/g, ' ').slice(0, 72)
    const key = title.normalize('NFKC').replace(/[\s：:、.-]/g, '').toLowerCase()
    if (key && !known.has(key)) {
      known.add(key)
      chapters.push({ title, page })
    }
  }
  const fileTitle = fileName.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim()
  for (const page of pages) {
    if (page.garbled || !page.text.trim()) continue
    // 只看标题和页首，正文里引用其他章时不改变顺序。
    const headings = page.blocks?.filter((b) => b.kind === 'heading').map((b) => b.text) ?? []
    const firstLine = page.text.trim().split('\n', 1)[0].trim().replace(/^#+\s*/, '')
    if (firstLine.length <= 72) headings.push(firstLine)
    const numbered = headings.filter((t) => CHAPTER.test(t.normalize('NFKC')) && t.trim().length <= 72)
    for (const title of numbered) add(title, page.page)
  }
  if (!chapters.length && pages.length) add(fileTitle, pages[0].page)
  return chapters
}
