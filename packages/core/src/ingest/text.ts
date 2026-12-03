/**
 * 纯文本 / Markdown 解析。
 * 编码：BOM → UTF-8（严格）→ 失败则按 GB18030（Windows 记事本存的中文常是 GBK）。
 * 分页：遇到换页符 \f 分页，否则只有一页。
 */
import type { Block, SourcePage } from '../types.ts'
import { DocBuilder, countChars } from './util.ts'

export function decodeText(buf: Uint8Array): { text: string; encoding: string } {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), encoding: 'utf-8' }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' }
  } catch {
    try {
      return { text: new TextDecoder('gb18030').decode(buf), encoding: 'gb18030' }
    } catch {
      return { text: new TextDecoder('utf-8').decode(buf), encoding: 'utf-8' }
    }
  }
}

const SECTION_RE = /^[一二三四五六七八九十]+\s*[、.．]|^第\s*[一二三四五六七八九十百\d]+\s*[章节部分篇讲]/
const LIST_RE = /^\s*([-*+]|\d{1,3}[.)])\s+/

function addMarkdownPage(builder: DocBuilder, page: number, text: string) {
  const lines = text.split('\n')
  let para: string[] = []
  const flushPara = () => {
    const t = para.join('\n').trim()
    para = []
    if (!t) return
    const img = /^!\[[^\]]*\]\([^)]*\)$/.test(t)
    builder.add(page, img ? 'image' : 'paragraph', t)
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const t = line.trim()
    if (!t) {
      flushPara()
      i++
      continue
    }
    // 代码块
    if (/^(```|~~~)/.test(t)) {
      flushPara()
      const fence = t.slice(0, 3)
      const buf = [line]
      i++
      while (i < lines.length && !lines[i].trim().startsWith(fence)) buf.push(lines[i++])
      if (i < lines.length) buf.push(lines[i++])
      builder.add(page, 'paragraph', buf.join('\n'))
      continue
    }
    // 独立公式 $$...$$
    if (t.startsWith('$$')) {
      flushPara()
      const buf = [t]
      let closed = t.length > 2 && t.endsWith('$$') && t !== '$$'
      i++
      while (!closed && i < lines.length) {
        buf.push(lines[i].trim())
        if (lines[i].trim().endsWith('$$')) closed = true
        i++
      }
      const whole = buf.join('\n')
      const latex = whole.replace(/^\$\$/, '').replace(/\$\$$/, '').trim()
      builder.add(page, 'formula', whole, { latex, from: 'text' })
      continue
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(t)
    if (h) {
      flushPara()
      builder.add(page, 'heading', h[2].replace(/\s+#+\s*$/, ''), { meta: { level: h[1].length } })
      i++
      continue
    }
    if (t.startsWith('|')) {
      flushPara()
      const buf: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) buf.push(lines[i++].trim())
      builder.add(page, 'table', buf.join('\n'))
      continue
    }
    const li = LIST_RE.exec(line)
    if (li) {
      flushPara()
      const bullet = /[-*+]/.test(li[1])
      const buf = [bullet ? line.replace(LIST_RE, '') : line.trim()]
      i++
      // 缩进的续行
      while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !LIST_RE.test(lines[i])) buf.push(lines[i++].trim())
      builder.add(page, 'list_item', buf.join('\n'), { meta: { bullet } })
      continue
    }
    para.push(line)
    i++
  }
  flushPara()
}

function addPlainPage(builder: DocBuilder, page: number, text: string) {
  // 有空行就按空行分段，否则每行一段（中文 txt 常见一行一段）
  const chunks = /\n\s*\n/.test(text) ? text.split(/\n\s*\n/) : text.split('\n')
  for (const raw of chunks) {
    const t = raw.replace(/\s+$/g, '').replace(/^\n+/, '')
    if (!t.trim()) continue
    const first = t.trim().split('\n')[0]
    if (SECTION_RE.test(first) && countChars(t) <= 80) builder.add(page, 'heading', t.trim(), { meta: { level: 2 } })
    else builder.add(page, 'paragraph', t.trim())
  }
}

export interface ParsedParts {
  blocks: Block[]
  pages: SourcePage[]
  warnings: string[]
}

export function parseTextLike(buf: Uint8Array, sourceId: string, kind: 'txt' | 'md'): ParsedParts {
  const { text, encoding } = decodeText(buf)
  const warnings: string[] = []
  if (encoding === 'gb18030') warnings.push('文件不是 UTF-8，已按 GBK/GB18030 解码')
  const normalized = text.replace(/\r\n?/g, '\n')
  const pagesRaw = normalized.split('\f')
  const builder = new DocBuilder(sourceId)
  pagesRaw.forEach((pt, k) => {
    builder.touchPage(k + 1)
    if (kind === 'md') addMarkdownPage(builder, k + 1, pt)
    else addPlainPage(builder, k + 1, pt)
  })
  return { blocks: builder.blocks, pages: builder.pages({ needsVision: (p) => p.garbled }), warnings }
}
