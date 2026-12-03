/**
 * 字幕窗口：在字幕里找这一段关键词最密集的一段连续时间（默认 2–10 分钟），边界对齐到字幕句子。
 * 字幕格式同 B 站字幕 JSON：{ body: [{ from, to, content }] }，时间单位秒。
 */
import { type SegmentLike, keywordMatch, lightNormalize, normalize, prepareText, round3, stripNumbering, uniqueKeywords } from './text.ts'

export interface SubtitleLine {
  from: number
  to: number
  content: string
}

/** 从 B 站字幕 JSON 里取出有效的行（按开始时间排序，丢掉时间不合法和空的行） */
export function parseSubtitleBody(json: unknown): SubtitleLine[] {
  const body = (json as { body?: unknown } | null)?.body
  if (!Array.isArray(body)) return []
  const out: SubtitleLine[] = []
  for (const x of body) {
    const from = Number((x as SubtitleLine)?.from)
    const to = Number((x as SubtitleLine)?.to)
    const content = (x as SubtitleLine)?.content
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || from < 0) continue
    if (typeof content !== 'string' || content.trim() === '') continue
    out.push({ from, to, content: content.trim() })
  }
  return out.sort((a, b) => a.from - b.from)
}

export interface Term {
  text: string
  weight: number
}

/**
 * 一段用来在字幕里找的词：关键词（4 个字以上的权重 1.5，其余 1），段标题去掉编号后不超过 8 个字时也算一个词。
 * 课程名之类的通用词不要（stop）。
 */
export function segmentTerms(seg: SegmentLike, stop: readonly string[] = []): Term[] {
  const out: Term[] = []
  const seen = new Set<string>()
  const add = (t: string) => {
    const n = normalize(t).replace(/\s+/g, '')
    if (n.length < 2 || seen.has(n)) return
    seen.add(n)
    out.push({ text: t.trim(), weight: n.length >= 4 ? 1.5 : 1 })
  }
  for (const k of uniqueKeywords(seg.keywords ?? [], stop)) add(k)
  let title = lightNormalize(stripNumbering(seg.title))
  for (const p of stop) {
    const n = lightNormalize(p)
    if (n.length >= 2) title = title.split(n).join('')
  }
  if (title.length >= 2 && title.length <= 8) add(title)
  return out
}

export interface WindowOptions {
  /** 最短窗口（秒），默认 120 */
  minSec?: number
  /** 最长窗口（秒），默认 600 */
  maxSec?: number
  /** 至少命中几次才算找到，默认 2 */
  minHits?: number
  /** 摘录最多几个字，默认 120 */
  excerptChars?: number
  /** 句子边界最多往外扩几秒，默认 15 */
  alignSec?: number
}

export interface SubtitleWindow {
  startSec: number
  endSec: number
  /** 窗口里命中的词，按次数从多到少 */
  hits: string[]
  /** 窗口里命中的总次数 */
  hitCount: number
  /** 窗口里不同的命中词个数 / 词表大小 */
  coverage: number
  /** 窗口命中密度 / 全片命中密度（> 1 说明比全片平均集中） */
  lift: number
  /** 0–1，给排序用：命中次数、覆盖面、集中程度合起来 */
  score: number
  /** 一段字幕原文摘录（命中最密的几句） */
  excerpt: string
}

const SENTENCE_END = /[。！？!?…；;]$/

/**
 * 关键词密度最高的连续窗口。
 * 每行的分 = 命中词权重之和；窗口的分 = 窗口内分数之和 − λ × 窗口时长，λ 是全片平均密度
 * （只挑比全片平均更集中的那一段）。在时长 [minSec, maxSec] 内取最大；全片比 minSec 还短就取整片。
 * 选出来后去掉两头没命中的行（不短于 minSec），再把起止对齐到句子边界（前一行以句号结尾或两行之间停顿 ≥ 1 秒）。
 */
export function subtitleWindow(terms: readonly Term[], lines: readonly SubtitleLine[], opts: WindowOptions = {}): SubtitleWindow | null {
  const minSec = opts.minSec ?? 120
  const maxSec = Math.max(opts.maxSec ?? 600, minSec)
  const minHits = opts.minHits ?? 2
  const excerptChars = opts.excerptChars ?? 120
  const alignSec = opts.alignSec ?? 15
  if (lines.length === 0 || terms.length === 0) return null

  // 字幕行里只认精确出现的词（近似匹配在短句里误报多）
  const prepared = lines.map((l) => prepareText(l.content))
  const lineHits: string[][] = prepared.map((p) => terms.filter((t) => keywordMatch(t.text, p) === 'exact').map((t) => t.text))
  const weightOf = new Map(terms.map((t) => [t.text, t.weight]))
  const w = lineHits.map((hs) => hs.reduce((s, h) => s + (weightOf.get(h) ?? 1), 0))
  const total = w.reduce((s, x) => s + x, 0)
  if (total === 0) return null

  const t0 = lines[0].from
  const t1 = lines[lines.length - 1].to
  const span = Math.max(1, t1 - t0)
  const lambda = total / span

  let best: { i: number; j: number; score: number } | null = null
  if (span <= minSec) {
    best = { i: 0, j: lines.length - 1, score: total }
  } else {
    // prefix[k] = w[0] + … + w[k-1]
    const prefix = [0]
    for (const x of w) prefix.push(prefix[prefix.length - 1] + x)
    for (let i = 0; i < lines.length; i++) {
      if (w[i] === 0) continue // 从命中的行开始（两头没命中的行之后再补）
      for (let j = i; j < lines.length; j++) {
        const dur = lines[j].to - lines[i].from
        if (dur > maxSec) break
        if (w[j] === 0) continue
        const eff = Math.max(dur, minSec)
        const s = prefix[j + 1] - prefix[i] - lambda * eff
        if (!best || s > best.score + 1e-9) best = { i, j, score: s }
      }
    }
  }
  if (!best) return null
  let { i, j } = best

  // 补到最短时长：往两边交替扩
  while (lines[j].to - lines[i].from < minSec && (i > 0 || j < lines.length - 1)) {
    const left = i > 0 ? lines[i].from - lines[i - 1].from : Infinity
    const right = j < lines.length - 1 ? lines[j + 1].to - lines[j].to : Infinity
    if (left <= right) i--
    else j++
  }

  // 对齐句子边界
  const isStart = (k: number) => k === 0 || SENTENCE_END.test(lines[k - 1].content) || lines[k].from - lines[k - 1].to >= 1
  const isEnd = (k: number) => k === lines.length - 1 || SENTENCE_END.test(lines[k].content) || lines[k + 1].from - lines[k].to >= 1
  for (let k = i; k >= 0 && lines[i].from - lines[k].from <= alignSec; k--) {
    if (isStart(k)) {
      i = k
      break
    }
  }
  for (let k = j; k < lines.length && lines[k].to - lines[j].to <= alignSec; k++) {
    if (isEnd(k)) {
      j = k
      break
    }
  }

  const counts = new Map<string, number>()
  let hitCount = 0
  for (let k = i; k <= j; k++) {
    for (const h of lineHits[k]) {
      counts.set(h, (counts.get(h) ?? 0) + 1)
      hitCount++
    }
  }
  if (hitCount < minHits) return null
  const hits = [...counts].sort((a, b) => b[1] - a[1]).map(([h]) => h)
  const startSec = Math.max(0, Math.floor(lines[i].from))
  const endSec = Math.ceil(lines[j].to)
  const winW = w.slice(i, j + 1).reduce((s, x) => s + x, 0)
  const lift = round3(winW / Math.max(1, endSec - startSec) / lambda)
  const coverage = round3(counts.size / terms.length)
  const score = round3(Math.min(1, 0.45 * coverage + 0.35 * Math.min(1, hitCount / 8) + 0.2 * Math.min(1, Math.max(0, lift - 1) / 2)))

  return { startSec, endSec, hits, hitCount, coverage, lift, score, excerpt: excerptAround(lines, w, i, j, excerptChars) }
}

/** 命中最密的那几句：找窗口内命中权重最高的连续 4 行，拼起来截到 maxChars */
function excerptAround(lines: readonly SubtitleLine[], w: number[], i: number, j: number, maxChars: number): string {
  let bestK = i
  let bestS = -1
  for (let k = i; k <= j; k++) {
    const s = w.slice(k, Math.min(k + 4, j + 1)).reduce((a, b) => a + b, 0)
    if (s > bestS) {
      bestS = s
      bestK = k
    }
  }
  let text = ''
  for (let k = bestK; k <= j && text.length < maxChars; k++) {
    const c = lines[k].content
    text += text && !SENTENCE_END.test(text) ? `，${c}` : c
  }
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
}
