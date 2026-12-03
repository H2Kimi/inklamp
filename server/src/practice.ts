/**
 * 练习数据和错题本共用的小工具：母题匹配、变式题 id、被合并掉的考点去哪了、错题状态。
 * 都是纯函数（不碰数据库），方便单测。
 */
import { math } from '@exam/core'
import type { ExamPoint, Override } from '@exam/core'
import type { StoredAttempt } from './repo.ts'

/* ============================== 母题匹配 ============================== */

export interface VariantOffer {
  family: math.VariantFamilyId
  label: string
}

/**
 * 能给这个考点出换数题的母题：考点名、别名命中的排前面，其次按命中的题干数。
 * 只认 math.VARIANT_FAMILIES 里的母题；没有命中返回空数组（不只认线代，别的课一般就是空的）。
 */
export function matchVariants(point: Pick<ExamPoint, 'name' | 'aliases'>, stems: string[]): VariantOffer[] {
  const nameText = [point.name, ...(point.aliases ?? [])].join('\n')
  const scored = math.VARIANT_FAMILIES.map((f, order) => {
    const hit = (t: string) => f.keywords.some((re) => re.test(t))
    return { f, order, byName: hit(nameText), byStem: stems.filter(hit).length }
  }).filter((x) => x.byName || x.byStem > 0)
  scored.sort((a, b) => Number(b.byName) - Number(a.byName) || b.byStem - a.byStem || a.order - b.order)
  return scored.map((x) => ({ family: x.f.family, label: x.f.label }))
}

/**
 * 练习页上没东西可练的考点：没有往年题、资料习题，也不能换数出题（练习页只出这几种）。
 * 计划不给它们排练习和复习，只排上课（见 learner.PlanCourse.noPractice）。
 */
export function unpracticeable(points: Pick<ExamPoint, 'id' | 'name' | 'aliases' | 'questionIds'>[]): string[] {
  // 有题的考点（题干也能命中母题）一定能练；没题的只看名字和别名能不能换数
  return points.filter((p) => !p.questionIds.length && matchVariants(p, []).length === 0).map((p) => p.id)
}

/* ============================== 变式题 id ============================== */

const MAX_SEED = 2 ** 31 - 1
const VARIANT_ID = /^variant:([a-z_]+):(\d{1,10})$/

/** 变式题 id 是 variant:<family>:<seed>；认不出（母题不存在、seed 越界）返回 null */
export function parseVariantId(id: string): { family: math.VariantFamilyId; seed: number } | null {
  const m = VARIANT_ID.exec(id)
  if (!m) return null
  const f = math.variantFamily(m[1])
  const seed = Number(m[2])
  if (!f || !Number.isSafeInteger(seed) || seed > MAX_SEED) return null
  return { family: f.family, seed }
}

/** 用同一 seed 重新生成变式题（只要题干，答案不下发） */
export function variantStem(family: math.VariantFamilyId, seed: number): string | null {
  const f = math.variantFamily(family)
  if (!f) return null
  try {
    return f.make(seed).stem
  } catch {
    return null
  }
}

/* ============================== 被合并掉的考点 ============================== */

/**
 * 考点被学生合并掉之后去哪了：顺着 merge 修正往下找，直到一个还在生效视图里的考点。
 * 考点本身还在、或者找不到（不是被合并掉的），返回 null。
 */
export function mergedInto(ops: Override[], pointId: string, live: Set<string>): string | null {
  let cur = pointId
  const seen = new Set<string>()
  while (!live.has(cur)) {
    if (seen.has(cur)) return null
    seen.add(cur)
    let into: string | null = null
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i]
      if (op.op === 'merge' && op.from.includes(cur)) {
        into = op.into
        break
      }
    }
    if (!into) return null
    cur = into
  }
  return cur === pointId ? null : cur
}

/* ============================== 作答汇总 ============================== */

export interface AttemptSummary {
  total: number
  wrong: number
  lastAt?: string
  lastCorrect?: boolean
}

/** 按题目汇总作答（attempts 按时间升序） */
export function summarizeByQuestion(attempts: StoredAttempt[]): Map<string, AttemptSummary> {
  const out = new Map<string, AttemptSummary>()
  for (const a of attempts) {
    const s = out.get(a.questionId) ?? { total: 0, wrong: 0 }
    s.total++
    if (!a.correct) s.wrong++
    s.lastAt = a.at
    s.lastCorrect = a.correct
    out.set(a.questionId, s)
  }
  return out
}

/* ============================== 错题状态 ============================== */

export type MistakeStatus = 'pending' | 'stuck' | 'fixed'

/**
 * 错题状态（attempts 是这道题的全部作答，新的在前）：
 * - 从没答错过 → null（不进错题本）
 * - 最近一次答对 → fixed
 * - 最近一次答错：答错 ≥ 2 次、或者考点正处于暂停（parked）→ stuck；否则 pending
 */
export function mistakeStatus(attemptsNewestFirst: Pick<StoredAttempt, 'correct'>[], parked: boolean): MistakeStatus | null {
  const wrong = attemptsNewestFirst.filter((a) => !a.correct).length
  if (wrong === 0) return null
  if (attemptsNewestFirst[0].correct) return 'fixed'
  return wrong >= 2 || parked ? 'stuck' : 'pending'
}
