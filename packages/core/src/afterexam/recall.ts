/**
 * 考后回忆（M2-H）：三种标记、命中率、什么时候提示「考完了？」、学期标签。全是纯函数。
 *
 * 命中率按回忆当时的分层算（回忆里存了每个考点当时的名字和分层），以后考点改过也不变：
 *   「预测的必考 12 个，考了 10 个；重点 8 个，考了 5 个；有 3 道题不在考点里」。
 * 「记不清」不算考了也不算没考；「不在考点里」是学生补充的文字、照片里对不上已有考点的条数。
 */
import type { Tier } from '../types.ts'
import { DAY_MS, MINUTE_MS, dayKey, parseInstant } from '../learner/clock.ts'

export type RecallMark = 'hit' | 'miss' | 'unsure'
export const RECALL_MARKS: readonly RecallMark[] = ['hit', 'miss', 'unsure']
export const MARK_TEXT: Record<RecallMark, string> = { hit: '考了', miss: '没考', unsure: '记不清' }

/** 回忆里一个考点的标记（存回忆当时的名字和分层） */
export interface RecallPointMark {
  pointId: string
  name: string
  tier: Tier
  mark: RecallMark
  /** 怎么来的：学生点的，还是补充的文字对上的 */
  from?: 'mark' | 'text'
}

export interface TierHit {
  /** 这一层一共几个考点（预测的数量） */
  predicted: number
  hit: number
  miss: number
  unsure: number
}

export interface HitRate {
  must: TierHit
  key: TierHit
  low: TierHit
  none: TierHit
  /** 不在考点里的题（补充里对不上已有考点的条数） */
  extra: number
  /** 点过标记的考点数 */
  marked: number
}

const emptyTier = (): TierHit => ({ predicted: 0, hit: 0, miss: 0, unsure: 0 })

/** 每层一共几个考点 */
export function predictedOf(points: { tier: Tier }[]): Record<Tier, number> {
  const out: Record<Tier, number> = { must: 0, key: 0, low: 0, none: 0 }
  for (const p of points) out[p.tier]++
  return out
}

/**
 * 命中率。points 是回忆时的全部考点（决定每层「预测的」有几个），marks 是标过的；
 * 不给 points 时按 marks 里的考点数，predicted（回忆时存下的每层考点数）给了就取较大的。
 */
export function hitRate(
  marks: RecallPointMark[],
  extra = 0,
  points?: { id: string; tier: Tier }[],
  predicted?: Partial<Record<Tier, number>>,
): HitRate {
  const out: HitRate = { must: emptyTier(), key: emptyTier(), low: emptyTier(), none: emptyTier(), extra: Math.max(0, extra), marked: 0 }
  const byId = new Map(marks.map((m) => [m.pointId, m]))
  const all = points ?? marks.map((m) => ({ id: m.pointId, tier: m.tier }))
  for (const p of all) {
    const m = byId.get(p.id)
    const tier = m?.tier ?? p.tier
    const t = out[tier]
    t.predicted++
    if (!m) continue
    out.marked++
    t[m.mark]++
  }
  if (predicted) for (const k of ['must', 'key', 'low', 'none'] as const) out[k].predicted = Math.max(out[k].predicted, predicted[k] ?? 0)
  return out
}

/** 「预测的必考 12 个，考了 10 个；重点 8 个，考了 5 个；有 3 道题不在原来的考点里」 */
export function hitRateText(r: HitRate, basis: 'materials' | 'papers' = 'papers'): string {
  const parts: string[] = []
  if (r.must.predicted) parts.push(`预测的必考 ${r.must.predicted} 个，考了 ${r.must.hit} 个`)
  if (r.key.predicted) parts.push(`重点 ${r.key.predicted} 个，考了 ${r.key.hit} 个`)
  const surprise = r.low.hit + r.none.hit
  if (basis === 'materials') {
    if (r.low.hit) parts.push(`了解级的考了 ${r.low.hit} 个`)
    if (r.none.hit) parts.push(`说不考的考了 ${r.none.hit} 个`)
  } else if (surprise) parts.push(`往年考得少的考了 ${surprise} 个`)
  // 「原来的」：回忆时加进考点的题也算在内（命中率量的是分析时预测得准不准）
  if (r.extra) parts.push(`有 ${r.extra} 道题不在原来的考点里`)
  return parts.join('；')
}

/* ============================== 什么时候提示 ============================== */

/** 考完多少天以内提示「考完了？」（再往后就不打扰了，课程「⋯」里照样能进） */
export const RECALL_WINDOW_DAYS = 60
/** 不知道考试时长时按 2 小时算 */
export const DEFAULT_EXAM_MINUTES = 120

/**
 * 「考完了？花 2 分钟记一下考了什么」要不要出现：
 * 定了考试日期（没定的课不提示）、考试结束了（只写日期按当天 09:00 开考）、考完 60 天以内、
 * 这场考试还没记过（记好了或点过「以后再说」都算）、课程有考点；补考日期是先估的时候不提示。
 */
export function recallDue(o: {
  examAt: string | null
  minutes?: number | null
  now: Date
  recorded: boolean
  hasPoints: boolean
  assumed?: boolean
}): boolean {
  if (!o.examAt || o.recorded || !o.hasPoints || o.assumed) return false
  let start: Date
  try {
    start = parseInstant(o.examAt)
  } catch {
    return false
  }
  const end = start.getTime() + (o.minutes && o.minutes > 0 ? o.minutes : DEFAULT_EXAM_MINUTES) * MINUTE_MS
  const t = o.now.getTime()
  return t >= end && t - end <= RECALL_WINDOW_DAYS * DAY_MS
}

/* ============================== 学期标签 ============================== */

/**
 * 「2026–2027 学年第一学期」：9–12 月和次年 1–2 月是第一学期，3–8 月是第二学期。
 * 课程包里的回忆只带这个标签和年月，不带具体日期以外的个人信息。
 */
export function termLabel(at: string | Date): string {
  let d: Date
  try {
    d = typeof at === 'string' ? parseInstant(at) : at
  } catch {
    return ''
  }
  if (Number.isNaN(d.getTime())) return ''
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  if (m >= 9) return `${y}–${y + 1} 学年第一学期`
  if (m <= 2) return `${y - 1}–${y} 学年第一学期`
  return `${y - 1}–${y} 学年第二学期`
}

export type RecallKind = 'final' | 'makeup'

/** 「2026–2027 学年第一学期期末 · 考后回忆」 */
export function recallTitle(term: string, kind: RecallKind): string {
  return `${term}${kind === 'makeup' ? '补考' : '期末'} · 考后回忆`
}

/** 考试月份 YYYY-MM（课程包里只放到月） */
export function examMonth(at: string | null | undefined): string | null {
  if (!at) return null
  try {
    return dayKey(parseInstant(at)).slice(0, 7)
  } catch {
    return null
  }
}
