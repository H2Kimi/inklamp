/**
 * 交卷后的判分和记账：
 * - 程序核对、直接比对的：交卷时当场定分，按现有作答规则记作答、更新掌握度（grader cas / exact）
 * - AI 按要点判的：只记作答（grader llm，进错题本），不动掌握度；学生确认或改分后才更新掌握度（和课堂里模型判的题一致）
 * - 自评的（在纸上做的、选了自己打分的、没接 AI 的）：学生对照参考答案打分后记作答、更新掌握度（grader self）
 * - 没答的：0 分，不记作答
 * 得分到满分的 8 成算做对。作答记录的题目 id：往年题用原题 id、换数题 variant:…、AI 出的题 gen:…，错题本照常认。
 */
import { randomUUID } from 'node:crypto'
import { learner, mock } from '@exam/core'
import type { Attempt } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { type EffectiveView, effectiveView, syncMastery } from '../analysis.ts'
import { tx } from '../db.ts'
import { type Course, getState, listCourseAttempts, listOverrides, saveState } from '../repo.ts'
import { mergedInto } from '../practice.ts'
import { recordAttempt, recordAttemptOnly } from '../lessons/common.ts'
import { aiGrade } from '../qgen/service.ts'
import { prepareKeys } from './prepare.ts'
import { type ItemRow, type MockRow, type MockSummary, getMock, listItems, saveItem, saveMock, updateAttemptRow } from './store.ts'

const GRADER: Record<string, Attempt['grader']> = { program: 'cas', match: 'exact', ai: 'llm', self: 'self' }

/** 考点被合并过时顺着合并找现在的考点；找不到返回 null（只记作答，不动掌握度） */
function livePoint(ctx: AppContext, courseId: string, view: EffectiveView, pid: string): string | null {
  if (view.points.some((p) => p.id === pid)) return pid
  return mergedInto(listOverrides(ctx.db, courseId).map((o) => o.op), pid, new Set(view.points.map((p) => p.id)))
}

/** 这道题的用时：按分值分摊整套卷的用时 */
function secondsFor(m: MockRow, it: ItemRow): number {
  const total = Math.max(1, m.blueprint.totalScore)
  return Math.max(5, Math.min(3600, Math.round((m.clock.usedSec * it.score) / total)))
}

function makeAttempt(it: ItemRow, pointId: string, correct: boolean, grader: Attempt['grader'], at: string, seconds: number, novel: boolean): Attempt {
  return { id: randomUUID(), pointId, questionId: it.questionId!, at, correct, confidence: 'maybe', confidenceDefault: true, hints: 0, seconds, novel, grader }
}

/** 记一次作答；mastery 为真时同时更新掌握度 */
function record(ctx: AppContext, course: Course, view: EffectiveView, m: MockRow, it: ItemRow, mastery: boolean, seen: Set<string>): void {
  const g = it.grade!
  if (!it.questionId || !g.answered) return
  const pid = livePoint(ctx, course.id, view, it.pointId)
  const at = ctx.now().toISOString()
  const a = makeAttempt(it, pid ?? it.pointId, g.correct, GRADER[g.by] ?? 'self', at, secondsFor(m, it), !seen.has(it.questionId))
  const input = mock.answerText(it.answer).slice(0, 2000) || null
  if (mastery && pid) recordAttempt(ctx, course.id, view, a, input)
  else recordAttemptOnly(ctx, course.id, a, input)
  it.attemptId = a.id
}

/** 学生确认 AI 的分（或改了分）之后：按这次作答更新掌握度（作答记录早就记了，这里改对错、补上掌握度） */
function applyConfirmed(ctx: AppContext, course: Course, view: EffectiveView, it: ItemRow): void {
  if (!it.attemptId) return
  const row = listCourseAttempts(ctx.db, course.id).find((a) => a.id === it.attemptId)
  if (!row) return
  const { input: _input, ...attempt } = row
  const a: Attempt = { ...attempt, correct: it.grade!.correct }
  const pid = livePoint(ctx, course.id, view, a.pointId)
  tx(ctx.db, () => {
    updateAttemptRow(ctx.db, course.id, a as Attempt & Record<string, unknown>)
    if (!pid) return
    const now = ctx.now()
    let s = getState(ctx.db, course.id, pid)
    if (!s) {
      syncMastery(ctx.db, course.id, now.toISOString(), view)
      s = getState(ctx.db, course.id, pid)
    }
    if (!s) return
    saveState(ctx.db, learner.onAttempt(s, { ...a, pointId: pid }, now).state, now.toISOString())
  })
}

export function summaryOf(items: ItemRow[]): MockSummary {
  const counted = items.filter((it) => it.grade && (it.grade.status === 'final' || it.grade.status === 'ai'))
  return {
    score: Math.round(counted.reduce((n, it) => n + it.grade!.score, 0) * 10) / 10,
    total: Math.round(items.reduce((n, it) => n + it.score, 0) * 10) / 10,
    pending: items.filter((it) => it.grade && it.grade.status !== 'final').length,
  }
}

function saveSummary(ctx: AppContext, m: MockRow, items: ItemRow[]): MockRow {
  const next = { ...m, report: summaryOf(items), updatedAt: ctx.now().toISOString() }
  saveMock(ctx.db, next)
  return next
}

/** 交卷时判分（不调模型）：程序核对、直接比对的定分并记作答；按要点的标成等 AI 或等自评 */
export function gradeOnSubmit(ctx: AppContext, course: Course, m: MockRow, items: ItemRow[]): MockRow {
  const view = effectiveView(ctx.db, course.id)
  const before = new Set(listCourseAttempts(ctx.db, course.id).map((a) => a.questionId))
  const aiReady = !!ctx.llm()
  tx(ctx.db, () => {
    for (const it of items) {
      if (!it.data.key) {
        // 答案还在后台配（开考时开始配的）：等 AI 判分那一步先配完再判；没接 AI 只能自评
        it.grade = { status: aiReady ? 'pending_ai' : 'pending_self', score: 0, max: it.score, correct: false, answered: mock.answered(it.answer), by: aiReady ? 'ai' : 'self' }
      } else {
        it.grade = mock.gradeItem(it.data.key, it.data.kind, it.answer, it.score, { selfGrade: !!m.options.selfGrade, aiReady })
      }
      if (!it.grade.answered) it.grade = { ...it.grade, status: 'final', score: 0, correct: false, by: 'none' }
      if (it.grade.status === 'final' && it.grade.answered) record(ctx, course, view, m, it, true, before)
      saveItem(ctx.db, it)
    }
  })
  return saveSummary(ctx, m, items)
}

/* ============================== AI 判分 ============================== */

const grading = new WeakMap<AppContext, Map<string, Promise<void>>>()
const gradingOf = (ctx: AppContext) => {
  let g = grading.get(ctx)
  if (!g) grading.set(ctx, (g = new Map()))
  return g
}

export const aiGrading = (ctx: AppContext, mockId: string) => gradingOf(ctx).has(mockId)

/**
 * 判还没判的题：先等后台配答案（没配完的这时配完）；配好答案的选择、填空、程序核对的题照常定分、更新掌握度；
 * 大题让 AI 按要点判（每道一次调用，最多 3 道同时判），判完只记作答（进错题本），不动掌握度。
 * 同一套卷同时只判一次；一道失败不影响别的，失败的留着等下次（学生也可以自己打分）。
 */
export async function aiGradeMock(ctx: AppContext, course: Course, mockId: string): Promise<{ failed: number; error?: string }> {
  const map = gradingOf(ctx)
  const running = map.get(mockId)
  if (running) {
    await running
    return { failed: 0 }
  }
  let failed = 0
  let error: string | undefined
  const p = (async () => {
    try {
      await prepareKeys(ctx, mockId)
    } catch (e) {
      // 配答案失败：没有答案的题这次判不了
      if (e instanceof ApiError && (e.extra?.needKey || e.extra?.budget)) throw e
      error = e instanceof Error ? e.message : String(e)
    }
    const m = getMock(ctx.db, mockId)
    if (!m) return
    const view = effectiveView(ctx.db, course.id)
    const all = listItems(ctx.db, mockId)
    const mine = new Set(all.flatMap((it) => (it.attemptId ? [it.attemptId] : [])))
    const before = new Set(listCourseAttempts(ctx.db, course.id).filter((a) => !mine.has(a.id)).map((a) => a.questionId))
    // 配好了答案、不用 AI 判的：当场定分
    const rubric: ItemRow[] = []
    for (const it of all) {
      if (it.grade?.status !== 'pending_ai') continue
      if (!it.data.key) {
        failed++
        continue
      }
      const g = mock.gradeItem(it.data.key, it.data.kind, it.answer, it.score, { selfGrade: !!m.options.selfGrade, aiReady: true })
      if (g.status === 'pending_ai') {
        rubric.push(it)
        continue
      }
      it.grade = g
      if (g.status === 'final' && g.answered) record(ctx, course, view, m, it, true, before)
      saveItem(ctx.db, it)
    }
    let i = 0
    const worker = async () => {
      while (i < rubric.length) {
        const it = rubric[i++]
        const key = it.data.key!
        try {
          const r = await aiGrade(ctx, course, {
            response: it.data.response,
            score: it.score,
            stem: it.data.stem,
            reference: key.reference ?? '',
            rubric: key.rubric ?? [],
            student: it.answer?.text ?? '',
          })
          const fresh = listItems(ctx.db, mockId).find((x) => x.ord === it.ord)
          if (!fresh || fresh.grade?.status !== 'pending_ai') continue
          fresh.grade = { ...fresh.grade, status: 'ai', score: r.score, correct: mock.isCorrect(r.score, it.score), by: 'ai', points: r.points, comment: r.comment, aiScore: r.score }
          record(ctx, course, view, m, fresh, false, before)
          saveItem(ctx.db, fresh)
        } catch (e) {
          failed++
          error = error ?? (e instanceof Error ? e.message : String(e))
          if (e instanceof ApiError && (e.extra?.needKey || e.extra?.budget)) throw e
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, rubric.length) }, worker))
    const after = getMock(ctx.db, mockId)
    if (after) saveSummary(ctx, after, listItems(ctx.db, mockId))
  })()
  map.set(mockId, p)
  try {
    await p
  } finally {
    map.delete(mockId)
  }
  return { failed, ...(error ? { error } : {}) }
}

/* ============================== 学生打分、确认 ============================== */

/**
 * 学生给一道题打分：自评的（定分、记作答、更新掌握度）；AI 判的（确认或改分，记下 AI 原分，更新掌握度）；
 * 等 AI 判、但 AI 没在判的（判不了：没 Key、额度用完、出错）：按自评算；
 * 已经定了的再改（只改分和作答记录的对错，掌握度不再动一次）。
 */
export function setItemScore(ctx: AppContext, course: Course, m: MockRow, ord: number, score: number): MockRow {
  if (m.status !== 'submitted') throw new ApiError(409, '交卷以后才能打分')
  const items = listItems(ctx.db, m.id)
  const it = items.find((x) => x.ord === ord)
  if (!it || !it.grade) throw new ApiError(404, '这道题不存在')
  const g = it.grade
  if (!g.answered) throw new ApiError(400, '这道题没答，不用打分')
  if (g.by === 'program' || g.by === 'match') throw new ApiError(400, '这道题是程序判的，分数改不了')
  // 真在判的才拦；AI 判不了的（没 Key、额度用完、服务商出错）留在 pending_ai，学生可以自己打分（按自评算）
  if (g.status === 'pending_ai' && aiGrading(ctx, m.id)) throw new ApiError(409, 'AI 正在判这道题，等一下')
  const view = effectiveView(ctx.db, course.id)
  const wasFinal = g.status === 'final'
  const self = g.status === 'pending_self' || g.status === 'pending_ai'
  it.grade = mock.studentScore(g.status === 'pending_ai' ? { ...g, by: 'self' } : g, score)
  if (self) {
    const before = new Set(listCourseAttempts(ctx.db, course.id).map((a) => a.questionId))
    record(ctx, course, view, m, it, true, before)
  } else if (g.status === 'ai') {
    applyConfirmed(ctx, course, view, it)
  } else if (wasFinal && it.attemptId) {
    const row = listCourseAttempts(ctx.db, course.id).find((a) => a.id === it.attemptId)
    if (row) {
      const { input: _input, ...attempt } = row
      updateAttemptRow(ctx.db, course.id, { ...attempt, correct: it.grade.correct } as Attempt & Record<string, unknown>)
    }
  }
  saveItem(ctx.db, it)
  return saveSummary(ctx, m, items)
}

/** 确认全部 AI 判的分（照 AI 的分定下来，更新掌握度） */
export function confirmAll(ctx: AppContext, course: Course, m: MockRow): MockRow {
  const items = listItems(ctx.db, m.id)
  const view = effectiveView(ctx.db, course.id)
  for (const it of items) {
    if (it.grade?.status !== 'ai') continue
    it.grade = mock.studentScore(it.grade, it.grade.score)
    applyConfirmed(ctx, course, view, it)
    saveItem(ctx.db, it)
  }
  return saveSummary(ctx, m, items)
}

/** 测试用：等 AI 判分都结束 */
export async function gradingIdle(ctx: AppContext): Promise<void> {
  const m = grading.get(ctx)
  if (!m) return
  await Promise.allSettled([...m.values()])
}
