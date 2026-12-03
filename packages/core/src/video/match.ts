/**
 * 分 P 匹配和章节定位：把课堂里的一段对到视频的某一集、某一章。
 */
import { type Relevance, type SegmentLike, type TextMatchOptions, relevance } from './text.ts'

export interface VideoPage {
  page: number
  part: string
  durationSec: number
  cid?: number
}

export interface PageMatch extends Relevance {
  page: number
  part: string
  durationSec: number
  cid?: number
}

/** 单 P 视频的分 P 名常常是上传时的文件名（「1647147166273.mp4」），没有信息 */
export function meaningfulPart(part: string): boolean {
  const t = part.trim()
  if (!t) return false
  if (/^[\w\-. ]+\.(mp4|flv|mov|mkv|avi|wmv)$/i.test(t)) return false
  if (/^\d{6,}$/.test(t)) return false
  return true
}

/**
 * 按分 P 标题给每一集打分，从高到低。分数相同按集号小的在前（同一套课先讲的在前）。
 * 没有意义的分 P 名得 0 分。
 */
export function matchPages(seg: SegmentLike, pages: readonly VideoPage[], opts: TextMatchOptions = {}): PageMatch[] {
  const out: PageMatch[] = pages.map((p) => {
    const r = meaningfulPart(p.part) ? relevance(seg, p.part, opts) : { score: 0, titleScore: 0, keywordScore: 0, hits: [] }
    const m: PageMatch = { ...r, page: p.page, part: p.part, durationSec: p.durationSec }
    if (p.cid !== undefined) m.cid = p.cid
    return m
  })
  return out.sort((a, b) => b.score - a.score || a.page - b.page)
}

export interface ViewPoint {
  from: number
  to: number
  content: string
}

export interface ChapterMatch extends Relevance {
  from: number
  to: number
  content: string
  index: number
}

export interface ChapterOptions extends TextMatchOptions {
  /** 低于这个分数不算定位到（默认 0.3） */
  minScore?: number
  /** 视频总时长（最后一章 to 缺失时用） */
  durationSec?: number
  /** 合并后短于这个秒数不算定位到（默认 30） */
  minSec?: number
}

/**
 * 章节定位：在 UP 主设的章节里找和这一段最相关的一章。
 * 相邻两章分数都高且加起来不超过 12 分钟时合并成一段；别处还有分数差不多的章时不给时间（定位不确定）。
 */
export function locateChapter(seg: SegmentLike, points: readonly ViewPoint[], opts: ChapterOptions = {}): ChapterMatch | null {
  const minScore = opts.minScore ?? 0.3
  const list = points
    .filter((p) => Number.isFinite(p.from) && typeof p.content === 'string' && p.content.trim() !== '')
    .map((p, i, arr) => ({
      from: Math.max(0, Math.floor(p.from)),
      to: Math.ceil(Number.isFinite(p.to) && p.to > p.from ? p.to : (arr[i + 1]?.from ?? opts.durationSec ?? p.from + 300)),
      content: p.content.trim(),
    }))
    .sort((a, b) => a.from - b.from)
  if (list.length === 0) return null
  const scored = list.map((p, index) => ({ ...p, index, ...relevance(seg, p.content, opts) }))
  let best = scored[0]
  for (const c of scored) if (c.score > best.score) best = c
  if (best.score < minScore) return null
  // 和前后一章合并（老师常把「定义」「例题」拆成两章）：分数接近、合起来不超过 12 分钟
  const near = (c: (typeof scored)[number] | undefined) => !!c && c.score >= minScore && c.score >= best.score * 0.8
  let from = best.index
  let to = best.index
  if (near(scored[best.index + 1]) && scored[best.index + 1].to - best.from <= 720) to++
  else if (near(scored[best.index - 1]) && best.to - scored[best.index - 1].from <= 720) from--
  // 别处还有一章分数差不多（「数字型…」「抽象型…」都像）：定位不确定，不给时间
  const tie = scored.some((c) => (c.index < from || c.index > to) && c.score >= best.score - 0.05)
  if (tie) return null
  const parts = scored.slice(from, to + 1)
  const merged: ChapterMatch = {
    ...best,
    from: parts[0].from,
    to: parts[parts.length - 1].to,
    content: parts.map((p) => p.content).join(' / '),
    hits: [...new Set(parts.flatMap((p) => p.hits))],
  }
  // 太短的章（不到 30 秒）不算定位到
  if (merged.to - merged.from < (opts.minSec ?? 30)) return null
  return merged
}
