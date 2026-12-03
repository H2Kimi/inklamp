import type { Block, SourceDoc, SourceKind, SourcePage, VisionDifference } from '../types.ts'
import { countChars } from '../ingest/util.ts'
import { compareVisionText, splitVisionText } from './compare.ts'

export function needsPageVision(kind: SourceKind, page: Pick<SourcePage, 'needsVision' | 'mathHeavy' | 'garbled'>): boolean {
  return (kind === 'pdf' || kind === 'image') && (page.needsVision || page.garbled || page.mathHeavy === true)
}

export function hasPageFormula(text: string): boolean {
  return splitVisionText(text).some((part) => part.formula !== undefined)
}

export function visionBlocks(sourceId: string, page: number, text: string, differences: VisionDifference[] = [], dual = false): Block[] {
  const blocks: Block[] = []
  let start = 0
  const append = (end: number) => {
    const raw = text.slice(start, end)
    const body = raw.trim()
    if (!body) return
    const at = start + raw.length - raw.trimStart().length
    const heading = /^(#{1,6})[\t ]+(.+)$/.exec(body)
    const math = splitVisionText(body)
    const latex = math.length === 1 ? math[0].formula?.trim() : undefined
    const disputed = differences.some((d) => d.start <= at + body.length && d.end >= at)
    const order = blocks.length + 1
    blocks.push({
      id: `${sourceId}:${page}:${order}`,
      kind: heading ? 'heading' : latex ? 'formula' : /^(?:\|[^\n]+\|\s*)+$/.test(body) ? 'table' : 'paragraph',
      page,
      order,
      text: heading?.[2] ?? body,
      ...(heading ? { meta: { level: heading[1].length } } : {}),
      ...(latex ? { latex } : {}),
      from: 'vision',
      confidence: disputed ? 0.6 : dual ? 0.98 : 0.82,
    })
  }
  for (const part of splitVisionText(text)) {
    if (part.formula !== undefined) continue
    const prose = text.slice(part.start, part.end)
    for (const m of prose.matchAll(/\n[\t ]*\n+|^#{1,6}[\t ]+[^\n]*\n/gm)) {
      const at = part.start + m.index
      if (m[0].startsWith('#') && (at === 0 || text[at - 1] === '\n')) append(at)
      else if (!m[0].startsWith('#')) append(at)
      else continue
      start = at + (m[0].startsWith('#') ? 0 : m[0].length)
      if (m[0].startsWith('#')) {
        append(at + m[0].length)
        start = at + m[0].length
      }
    }
  }
  append(text.length)
  return blocks
}

/** 将识别文字写入现有文档表示，保留其它页及该页的公式密集标记。 */
export function applyVisionPage(doc: SourceDoc, page: number, primary: string, secondary?: string): VisionDifference[] {
  const p = doc.pages.find((x) => x.page === page)
  if (!p) throw new Error('资料没有这一页')
  const differences = compareVisionText(primary, secondary)
  p.text = primary
  p.charCount = countChars(primary)
  p.garbled = false
  p.needsVision = false
  doc.blocks = doc.blocks.filter((b) => b.page !== page)
    .concat(visionBlocks(doc.id, page, primary, differences, secondary !== undefined))
    .sort((a, b) => a.page - b.page || a.order - b.order)
  return differences
}
