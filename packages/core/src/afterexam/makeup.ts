/**
 * 转补考（M2-H）：补考日期不知道时先按哪天排、回忆里「考了」的考点在排程里上调多少。
 *
 * 加权只乘在排程的「增益 ÷ 分钟」上（learner.planDay 的 PlanCourse.boost），决定先排谁；
 * 不改每个考点的分值、预计分和放弃清单里的「少几分」。没考的、记不清的维持原样。
 */
import type { RecallPointMark } from './recall.ts'

/** 补考日期不知道时，先按转补考后几天排（以后能改） */
export const MAKEUP_ASSUMED_DAYS = 28
/** 补考常和期末同一题库：自己这次回忆里「考了」的考点 */
export const MAKEUP_BOOST = 1.5
/** 课程包里学长学姐的回忆：每份回忆里「考了」的考点加这么多，合计封顶 */
export const PACK_RECALL_STEP = 0.15
export const PACK_RECALL_CAP = 1.3
/** 排程接受的加权范围 */
export const BOOST_MIN = 1
export const BOOST_MAX = 3

/** 本地日期 YYYY-MM-DD 加 n 天 */
export function addDaysKey(from: Date, days: number): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 补考日期还不知道：先按 4 周后排 */
export function assumedMakeupDate(now: Date): string {
  return addDaysKey(now, MAKEUP_ASSUMED_DAYS)
}

/**
 * 排程加权：pointId → 倍数（只列 > 1 的）。
 * - own：转补考时用的那份回忆（自己的），「考了」的 × 1.5；
 * - pack：课程包里别人的回忆，每份「考了」+0.15，最多 1.3（参考往届，不压过自己的）。
 * 同一考点取两者较大的。
 */
export function recallBoost(own: RecallPointMark[] | null, pack: RecallPointMark[][] = []): Record<string, number> {
  const out: Record<string, number> = {}
  const counts = new Map<string, number>()
  for (const marks of pack) {
    const seen = new Set<string>()
    for (const m of marks) {
      if (m.mark !== 'hit' || seen.has(m.pointId)) continue
      seen.add(m.pointId)
      counts.set(m.pointId, (counts.get(m.pointId) ?? 0) + 1)
    }
  }
  for (const [id, n] of counts) out[id] = Math.min(PACK_RECALL_CAP, 1 + PACK_RECALL_STEP * n)
  for (const m of own ?? []) if (m.mark === 'hit') out[m.pointId] = Math.max(out[m.pointId] ?? 1, MAKEUP_BOOST)
  return out
}

/** 排程用：把加权限制在 [1, 3]，不是数的按 1 */
export function clampBoost(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) ? Math.min(BOOST_MAX, Math.max(BOOST_MIN, x)) : 1
}
