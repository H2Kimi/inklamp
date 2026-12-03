/**
 * 模拟冲刺里的拍照交：考场里先把照片附在题上（不调模型、不看答案），交卷后在复盘里按报价让 AI 判。
 * 判完写进这道题的成绩（status 'ai'，和 AI 判文字答案的一样），只记作答（grader llm，进错题本），不动掌握度；
 * 学生在复盘里确认或改分（PATCH /mocks/:mid/items/:ord，mock/grading.ts 的 setItemScore）后才按现有规则算掌握度。
 * 这里只读写 mock_items / mock_papers 的现有字段，没改模拟冲刺的代码。
 */
import { randomUUID } from 'node:crypto'
import { mock } from '@exam/core'
import type { Attempt } from '@exam/core'
import type { PhotoGradeResult } from '@exam/core/photo-grade/index.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { tx } from '../db.ts'
import { type Course, listCourseAttempts } from '../repo.ts'
import { recordAttemptOnly } from '../lessons/common.ts'
import { type ItemRow, type MockRow, getMock, listItems, saveAnswer, saveItem, saveMock, updateAttemptRow } from '../mock/store.ts'
import { summaryOf } from '../mock/grading.ts'
import { updateAttemptInput } from './store.ts'
import { mockItemOr404, photoItem } from './target.ts'

/** 考场里、交卷后都能附照片；交卷后已经定了分的（学生确认过）不能再换 */
export function checkAttach(ctx: AppContext, course: Course, mockId: string, ord: number): { m: MockRow; it: ItemRow } {
  const { m, it } = mockItemOr404(ctx, course, mockId, ord)
  if (m.status === 'draft') throw new ApiError(409, '还没开考')
  if (!photoItem(it)) throw new ApiError(400, '这道题直接填答案就行，不用拍照')
  if (m.status === 'submitted' && it.grade && it.grade.status === 'final' && it.grade.by !== 'none') throw new ApiError(409, '这道题的分已经定了')
  return { m, it }
}

/** 考场里附了照片：这道题算「在纸上做的」（作答自动保存会带上，这里再兜一次底） */
export function markPaper(ctx: AppContext, m: MockRow, it: ItemRow): void {
  if (m.status !== 'doing' && m.status !== 'paused') return
  if (it.answer?.paper) return
  saveAnswer(ctx.db, m.id, it.ord, { ...(it.answer ?? {}), paper: true }, undefined)
}

/** 能不能按照片判：交了卷、不是 AI 正在判的、分还没定（没答的也行） */
export function checkGrade(ctx: AppContext, course: Course, mockId: string, ord: number, regrade = false): { m: MockRow; it: ItemRow } {
  const { m, it } = mockItemOr404(ctx, course, mockId, ord)
  if (m.status !== 'submitted') throw new ApiError(409, '交卷以后才能判')
  const g = it.grade
  if (g?.status === 'pending_ai') throw new ApiError(409, 'AI 正在判这一套，等一下再试')
  if (regrade ? g?.status !== 'ai' : g?.status === 'final' && g.by !== 'none') throw new ApiError(409, '这道题的分已经定了')
  return { m, it }
}

/** 这道题的用时：按分值分摊整套卷的用时（同 mock/grading.ts） */
function secondsFor(m: MockRow, it: ItemRow): number {
  const total = Math.max(1, m.blueprint.totalScore)
  return Math.max(5, Math.min(3600, Math.round((m.clock.usedSec * it.score) / total)))
}

/**
 * 照片判的分写进这道题：成绩是「AI 判了、等学生确认」，作答只记不动掌握度。
 * 以前记过作答的（AI 判过文字答案、重新拍照判）改那一条的对错和「我的答案」，不另记。
 */
export function applyMockGrade(ctx: AppContext, course: Course, mockId: string, ord: number, pointId: string | null, result: PhotoGradeResult, transcript: string): void {
  const m = getMock(ctx.db, mockId)
  const it = listItems(ctx.db, mockId).find((x) => x.ord === ord)
  if (!m || !it || !it.questionId) return
  const input = transcript.slice(0, 2000) || null
  tx(ctx.db, () => {
    // 考场里没写字也没勾「在纸上做」、交卷后才拍照的：算在纸上做的
    if (!it.answer || !mock.answered(it.answer)) it.answer = { paper: true }
    it.grade = {
      status: 'ai', score: result.score, max: it.score, correct: result.correct, answered: true, by: 'ai',
      points: result.points, comment: result.comment, aiScore: result.score,
      ...(result.program?.ok === false && result.program.reason ? { reason: result.program.reason } : {}),
    }
    const old = it.attemptId ? listCourseAttempts(ctx.db, course.id).find((a) => a.id === it.attemptId) : undefined
    if (old) {
      const { input: _input, ...attempt } = old
      updateAttemptRow(ctx.db, course.id, { ...attempt, correct: result.correct, grader: 'llm' } as Attempt & Record<string, unknown>)
      updateAttemptInput(ctx.db, course.id, old.id, input)
    } else if (pointId) {
      const seen = listCourseAttempts(ctx.db, course.id).some((a) => a.questionId === it.questionId)
      const a: Attempt = {
        id: randomUUID(), pointId, questionId: it.questionId!, at: ctx.now().toISOString(), correct: result.correct, confidence: 'maybe', confidenceDefault: true,
        hints: 0, seconds: secondsFor(m, it), novel: !seen, grader: 'llm',
      }
      recordAttemptOnly(ctx, course.id, a, input)
      it.attemptId = a.id
    }
    saveItem(ctx.db, it)
    saveMock(ctx.db, { ...m, report: summaryOf(listItems(ctx.db, mockId)), updatedAt: ctx.now().toISOString() })
  })
}

/** 学生确认过分了没有（复盘里改分、确认走模拟冲刺自己的接口） */
export function mockConfirmed(ctx: AppContext, mockId: string, ord: number): boolean {
  const it = listItems(ctx.db, mockId).find((x) => x.ord === ord)
  return !!it?.grade && it.grade.status === 'final' && it.grade.by === 'ai'
}
