import { extract } from '@exam/core'
import type { Paper } from '@exam/core'
import type { PageWithBlocks } from './repo.ts'

interface PageSpan {
  page: PageWithBlocks
  start: number
  end: number
  text: string
}

/** 从逐题提取的题干和选项回找页码。不能可靠定位时保守地保留所有识别页。 */
export function attachQuestionSources(paper: Paper, pages: PageWithBlocks[]): void {
  const recognized = pages.filter((p) => p.vision?.recognized)
  if (!recognized.length) return
  let offset = 0
  const spans: PageSpan[] = pages.map((page) => {
    const text = extract.normalizeStem(page.text)
    const start = offset
    offset += text.length
    return { page, start, end: offset, text }
  })
  const document = spans.map((s) => s.text).join('')
  for (const q of paper.questions) {
    const stem = extract.normalizeStem(q.stem)
    const exact = new Set<number>()
    const addExact = (text: string, minLength: number) => {
      if (text.length < minLength) return
      let from = 0
      while (from < document.length) {
        const i = document.indexOf(text, from)
        if (i < 0) break
        for (const span of spans) if (span.start < i + text.length && span.end > i) exact.add(span.page.page)
        from = i + text.length
      }
    }
    addExact(stem, 5)
    if (exact.size === 0 && stem.length >= 12) {
      // 模型可能把 LaTeX 或标点改写。用分散的较长片段定位，跨页的续文也算。
      const anchors = new Set<string>()
      for (let i = 0; i <= stem.length - 8; i += 4) anchors.add(stem.slice(i, i + 8))
      const scores = spans.map((s) => [...anchors].filter((part) => s.text.includes(part)).length)
      const best = Math.max(...scores)
      if (best >= 2) {
        for (const [i, score] of scores.entries()) {
          if (score >= Math.max(2, best * 0.18)) exact.add(spans[i].page.page)
        }
      }
    }
    if (exact.size > 0) {
      for (const option of q.options ?? []) addExact(extract.normalizeStem(option), 8)
    }
    q.srcBlockIds = recognized.filter((p) => !exact.size || exact.has(p.page)).flatMap((p) => p.blocks.map((b) => b.id))
  }
}
