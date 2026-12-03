/**
 * 课程包公开层里的考后回忆（recalls.jsonl，每行一份）。
 * 只带：期末还是补考、学期标签、考试年月、当时每层预测了几个考点、每个考点的标记（考了 / 没考 / 记不清）和当时的分层、
 * 回忆时新加的考点、不在考点里的题数。
 * 不带：估分、补充的原话、照片、具体日期、回忆的 id 和时间（都只在本机）。
 */
import type { Tier } from '../types.ts'
import type { RecallKind, RecallMark, RecallPointMark } from './recall.ts'

export const RECALL_PACK_FILE = 'recalls.jsonl'
/** 一个课程包最多带几份回忆（新的在前） */
export const RECALL_PACK_MAX = 20

export interface PackRecall {
  version: 1
  kind: RecallKind
  /** 「2025–2026 学年第一学期」 */
  term: string
  /** 考试年月 YYYY-MM，不知道为 null */
  month: string | null
  /** 回忆时每层一共几个考点（命中率的分母） */
  predicted: Record<Tier, number>
  marks: { pointId: string; name: string; tier: Tier; mark: RecallMark }[]
  /** 回忆时新加进考点的（补充里对不上、学生确认加的），算作「考了」 */
  added: string[]
  /** 不在考点里的题数 */
  extra: number
}

export function toPackRecall(r: {
  kind: RecallKind; term: string; month: string | null; predicted: Record<Tier, number>; marks: RecallPointMark[]; added: string[]; extra: number
}): PackRecall {
  const n = (x: number) => Math.max(0, Math.min(5000, Math.round(x)))
  return {
    version: 1,
    kind: r.kind,
    term: r.term.slice(0, 40),
    month: r.month,
    predicted: { must: n(r.predicted.must), key: n(r.predicted.key), low: n(r.predicted.low), none: n(r.predicted.none) },
    marks: r.marks.map((m) => ({ pointId: m.pointId, name: m.name.slice(0, 60), tier: m.tier, mark: m.mark })),
    added: r.added.slice(0, 100),
    extra: Math.max(0, Math.min(200, Math.round(r.extra))),
  }
}
