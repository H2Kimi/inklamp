/**
 * 一节课上到哪了：每段的过关和暂缓记录跨会话合起来算。
 * - 每个会话的状态里记着这次各段的检查结果（SessionState.gates）；按开课时间从早到晚合并，后面的覆盖前面的。
 * - 所有段都「过关」才算上完；有跳过的、没讲到的段就是「没上完」，下次进这节课只讲剩下的段（跳过的在前）。
 * - 旧会话没有 gates，不参与（以前的课照旧按课的状态算）。
 * - 段的 key 按位置编号（s1、s2…）。课程表重排后这节课的分段计划会重新生成，同一个 key 可能是完全不同的内容：
 *   合并时给了当前的分段计划，就只认「当时那一段和现在这一段是同一段」（标题、目标、考点都一样）的检查结果，
 *   旧计划里答过的 s1 不会让新计划的 s1 被当成讲过。
 */
import type { GradeSource, tutor } from '@exam/core'
import type { Db } from '../db.ts'
import { getPlan, lessonStatuses, listSessionsOf } from './store.ts'

export type SegResult = 'answered' | 'skipped' | 'failed' | 'remedy'

export type SegmentPhase = 'teaching' | 'waiting' | 'remedy' | 'passed' | 'deferred'

export type SmallQuestion =
  | { stem: string; answer: import('@exam/core').AnswerSpec; answers?: never }
  | { stem: string; answers: string[]; answer?: never; source?: GradeSource; checkedCalculation?: string }
export interface StepPath {
  stem: string
  original?: boolean
  family?: import('@exam/core').math.VariantFamilyId
  seed?: number
  items: SmallQuestion[]
  index: number
}

export interface SegGate {
  status: SegmentPhase
  explained?: boolean
  /** 下一段尚未生成时，暂缓点击也能在另一页推进后找到原来的过渡回合。 */
  deferredSubmission?: { id: string; hash: string; seq: number }
  kind: 'card' | 'chat'
  checkId?: string
  correct?: boolean
  wrong?: number
  itemWrong?: number
  streak?: number
  required?: number
  hints?: number
  stem?: string
  source?: GradeSource
  checkedCalculation?: string
  answers?: string[]
  pointId?: string | null
  questionId?: string
  retestOn?: string
  path?: StepPath
  /** 当前题作废时，只撤回由这道题带来的变化。 */
  beforeItem?: { wrong: number; streak: number; required: number }
}

type OldGate = Omit<SegGate, 'status'> & { status: 'open' | 'answered' | 'skipped'; helped?: boolean }
export function readGate(g: SegGate | OldGate): SegGate {
  if (g.status === 'answered') return { ...g, status: g.correct === true ? 'passed' : 'deferred' }
  if (g.status === 'skipped') return { ...g, status: 'deferred' }
  if (g.status === 'open') return { ...g, status: g.wrong || g.helped ? 'remedy' : 'waiting', hints: g.helped ? 1 : 0 }
  return g as SegGate
}
export const teachingGate = (): SegGate => ({ status: 'teaching', kind: 'chat' })
export const awaiting = (g: SegGate) => g.status === 'waiting' || g.status === 'remedy'

type SegLike = Pick<tutor.LessonSegment, 'key' | 'title' | 'goal' | 'pointIds'>
type GateState = { gates?: Record<string, SegGate>; plan?: { segments: SegLike[] } }

/** 一段的指纹：标题、目标、考点（缓存命中时重新生成的计划完全一样，进度照样算） */
const segSig = (s: SegLike) => JSON.stringify([s.title, s.goal ?? '', [...(s.pointIds ?? [])].sort()])

/** 一段大约几分钟（0 基础一段讲解 + 检查题） */
export const SEG_MIN = 7
/** 还没生成分段计划时一节课按几分钟算 */
export const DEFAULT_LESSON_MIN = 35

/**
 * 合并若干会话的检查结果（按开课时间从早到晚传入）。
 * plan：当前的分段计划。给了就只认和它同一段的结果（见文件头）；会话里没存计划的结果不认。
 * 不给（还没有分段计划时）就全认，只用来判断有没有上过。
 */
export function mergeGates(sessions: { state: GateState }[], plan?: { segments: SegLike[] }): Map<string, SegResult> {
  const out = new Map<string, SegResult>()
  const ref = plan ? new Map(plan.segments.map((x) => [x.key, segSig(x)])) : null
  for (const s of sessions) {
    const own = ref ? new Map((s.state?.plan?.segments ?? []).map((x) => [x.key, segSig(x)])) : null
    for (const [key, stored] of Object.entries(s.state?.gates ?? {})) {
      const g = readGate(stored)
      if (g.status === 'teaching' || g.status === 'waiting') continue
      if (ref && (!ref.has(key) || own!.get(key) !== ref.get(key))) continue
      out.set(key, g.status === 'passed' ? 'answered' : g.status === 'remedy' ? 'remedy' : 'failed')
    }
  }
  return out
}

/** 提前下课或重新开课也不能用第一次答对绕过补练。新会话用新题，不沿用旧题的提示。 */
export function pendingPractice(db: Db, courseId: string, lessonId: string, plan: tutor.LessonPlan) {
  const pending: Record<string, { wrong: number; streak: number }> = {}
  const ref = new Map(plan.segments.map((s) => [s.key, segSig(s)]))
  for (const { state } of listSessionsOf<GateState>(db, courseId, lessonId)) {
    for (const seg of state.plan?.segments ?? []) {
      const stored = state.gates?.[seg.key]
      const g = stored && readGate(stored)
      if (!g || ref.get(seg.key) !== segSig(seg)) continue
      if (g.status === 'passed') delete pending[seg.key]
      else if (g.status === 'remedy' || g.status === 'deferred') pending[seg.key] = { wrong: g.wrong ?? 0, streak: g.streak ?? 0 }
    }
  }
  return pending
}

/** 一节课的检查结果（这节课的全部会话；给了当前分段计划就只认同一段的） */
export function lessonCoverage(db: Db, courseId: string, lessonId: string, plan?: { segments: SegLike[] }): Map<string, SegResult> {
  return mergeGates(listSessionsOf<GateState>(db, courseId, lessonId), plan)
}

/** 老课堂曾把交过错误答案的课置为 done。只有还留有同一段的失败证据才恢复为进行中。 */
export function verifiedLessonStatuses(db: Db, courseId: string, coverage?: Map<string, Map<string, SegResult>>) {
  const statuses = lessonStatuses(db, courseId)
  for (const [id, status] of statuses) {
    if (status !== 'done') continue
    const cov = coverage ? coverage.get(id) : lessonCoverage(db, courseId, id, getPlan(db, courseId, id))
    if (cov && [...cov.values()].some(result => result !== 'answered')) statuses.set(id, 'doing')
  }
  return statuses
}

/** 一门课每节课的检查结果；plans 是各节课当前的分段计划（没有的课全认） */
export function courseCoverage(db: Db, courseId: string, plans?: Map<string, { segments: SegLike[] }>): Map<string, Map<string, SegResult>> {
  const byLesson = new Map<string, { state: GateState }[]>()
  for (const s of listSessionsOf<GateState>(db, courseId)) {
    const arr = byLesson.get(s.lessonId)
    if (arr) arr.push(s)
    else byLesson.set(s.lessonId, [s])
  }
  return new Map([...byLesson].map(([id, ss]) => [id, mergeGates(ss, plans?.get(id))]))
}

export interface LessonProgress {
  /** 这节课一共几段 */
  total: number
  answered: number
  skipped: number
  unpassed?: { key: string; title: string }[]
}

export function progressOf(plan: tutor.LessonPlan | undefined, cov: Map<string, SegResult> | undefined): LessonProgress | null {
  if (!plan || !cov || cov.size === 0) return null
  const keys = plan.segments.map((s) => s.key)
  const unpassed = plan.segments.filter((s) => ['failed', 'remedy'].includes(cov.get(s.key) ?? '')).map(({ key, title }) => ({ key, title }))
  return {
    total: keys.length,
    answered: keys.filter((k) => cov.get(k) === 'answered').length,
    skipped: keys.filter((k) => cov.get(k) === 'skipped' || cov.get(k) === 'failed').length,
    ...(unpassed.length ? { unpassed } : {}),
  }
}

/** 所有段都已过关（没有段的计划也算上完） */
export function allAnswered(keys: readonly string[], cov: Map<string, SegResult>): boolean {
  return keys.every((k) => cov.get(k) === 'answered')
}

/**
 * 上这节课大约几分钟：有分段计划按段数（没上完的只算剩下的段）× 7 分钟，没有按 35 分钟。
 * 上完了的课按整节课算（重新上的时长）。
 */
export function lessonMinutes(plan: tutor.LessonPlan | undefined, cov: Map<string, SegResult> | undefined, status: tutor.LessonStatus): number {
  if (!plan || plan.segments.length === 0) return DEFAULT_LESSON_MIN
  const left = status === 'done' || !cov ? plan.segments.length : plan.segments.filter((s) => cov.get(s.key) !== 'answered').length
  return Math.max(10, (left || plan.segments.length) * SEG_MIN)
}
