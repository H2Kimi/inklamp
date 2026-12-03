import { learner, math } from '@exam/core'
import type { Attempt } from '@exam/core'
import { z } from 'zod'
import { effectiveView, localDate, syncMastery } from '../analysis.ts'
import type { AppContext } from '../context.ts'
import { get, tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { getLessonQuestion } from '../lessons/store.ts'
import { mergedInto, parseVariantId } from '../practice.ts'
import { getGen } from '../qgen/store.ts'
import { type Course, getMeta, getState, insertAttempt, listOverrides, saveState } from '../repo.ts'
import { AttemptBody, Id } from '../schemas.ts'
import { readMarks, readSelfTest, writeMarks } from '../sheets/store.ts'
import { MAX_CODE, MAX_INPUT, MAX_ROWS, decisionIndex, decodeReport } from './format.ts'
import { gradeVariant } from './grading.ts'
import { SIGNING_KEY, attemptId, decisionProof, questionKey, validSeal } from './seal.ts'

const rowSchema = z.strictObject({
  pointId: Id, questionId: z.string().min(1).max(160), seal: z.string().regex(/^[\w-]{22}$/),
  at: z.number().int().positive(), seconds: z.number().int().min(0).max(86400),
  correct: z.boolean(), confidence: AttemptBody.shape.confidence, cause: AttemptBody.shape.cause, input: z.string().max(MAX_INPUT),
})
const reportSchema = z.strictObject({
  id: z.uuid(), courseId: Id, issuedAt: z.number().int().positive(), rows: z.array(rowSchema).min(1).max(MAX_ROWS),
})

export function importScores(ctx: AppContext, course: Course, text: string) {
  if (text.length > MAX_CODE) throw new ApiError(413, '成绩文字太长，请一次粘贴一段')
  let raw: unknown
  try {
    raw = decodeReport(text.trim())
  } catch (e) {
    throw new ApiError(400, (e as Error).message)
  }
  const parsed = reportSchema.safeParse(raw)
  if (!parsed.success) throw new ApiError(400, '成绩格式不对，请从手机重新导出')
  const report = parsed.data
  if (report.courseId !== course.id) throw new ApiError(409, '课程没选对，请选择导出这份练习的课程')
  const { db } = ctx
  const key = getMeta(db, SIGNING_KEY)
  if (!key) throw new ApiError(409, '请回到导出这份练习的电脑导入')
  const now = ctx.now()
  const slack = 5 * 60_000
  const view = effectiveView(db, course.id)
  const live = new Set(view.points.map(p => p.id))
  const overrides = listOverrides(db, course.id).map(o => o.op)
  const sheets = new Set(readSelfTest(db, course.id)?.groups.map(g => g.pointId))
  const rows = [...report.rows].sort((a, b) => a.at - b.at)
  return tx(db, () => {
    let added = 0
    let duplicates = 0
    for (const row of rows) {
      const { pointId, questionId, input } = row
      if (row.at < report.issuedAt - slack || row.at > now.getTime() + slack || report.issuedAt > now.getTime() + slack) {
        throw new ApiError(400, '作答时间对不上，请检查手机和电脑的日期和时间')
      }
      const v = parseVariantId(questionId)
      const spec = v ? math.variantFamily(v.family)!.make(v.seed).answer : undefined
      const signing = questionKey(key, report, pointId, questionId, spec)
      const signed = decisionProof(signing, decisionIndex(row.correct, row.confidence, row.cause))
      if (!validSeal(signed, row.seal)) throw new ApiError(400, '成绩和练习包对不上，请从原来的文件重新导出')
      let owner: string | undefined = pointId
      const isSheet = questionId === `sheet:${pointId}`
      if (isSheet && !sheets.has(pointId)) owner = undefined
      else if (questionId.startsWith('lesson:')) owner = getLessonQuestion(db, course.id, questionId)?.pointId
      else if (questionId.startsWith('gen:')) owner = getGen(db, course.id, questionId)?.q.pointId
      else if (!v && !isSheet) owner = Object.hasOwn(view.assignment, questionId) ? view.assignment[questionId] : undefined
      // 题目移到了新考点、原考点刚合并：按现在的归属记；题目或考点删掉则整段不入库。
      const current = owner && (live.has(owner) ? owner : mergedInto(overrides, owner, live))
      if (!current) throw new ApiError(409, '有题目或考点已从课程移除，这段成绩没有导入')
      const grade = spec ? gradeVariant(spec, input) : undefined
      if (grade?.unreadable || (grade && grade.ok !== row.correct) || (row.correct && row.cause)) {
        throw new ApiError(400, '作答和成绩对不上，请从手机重新导出')
      }
      const id = attemptId(signing)
      if (get(db, 'SELECT 1 FROM attempts WHERE id = ?', id)) {
        duplicates++
        continue
      }
      const at = new Date(row.at)
      const attempt: Attempt = {
        id, questionId, pointId: current, at: at.toISOString(), correct: row.correct, confidence: row.confidence,
        hints: 0, seconds: row.seconds, novel: !isSheet && !get(db, 'SELECT 1 FROM attempts WHERE course_id = ? AND question_id = ? LIMIT 1', course.id, questionId),
        grader: spec ? 'cas' : 'self', ...(row.cause ? { cause: row.cause } : {}),
      }
      let state = getState(db, course.id, current)
      if (!state) {
        syncMastery(db, course.id, now.toISOString(), view)
        state = getState(db, course.id, current)
        if (!state) throw new ApiError(409, '考点已变动，请重新导出练习包')
      }
      // 晚到的作答保留手机时间；掌握度已经有更新的接触时，接着已有状态核算，避免把复习时钟拨回去。
      const last = state.lastContactAt ?? state.lastReview
      const when = last && last > attempt.at ? new Date(last) : at
      const next = learner.onAttempt(state, attempt, when)
      insertAttempt(db, course.id, attempt, input || null)
      saveState(db, next.state, now.toISOString())
      if (isSheet) {
        const marks = readMarks(db, course.id)
        if (!marks[current] || marks[current].at <= attempt.at) {
          marks[current] = { at: attempt.at, day: localDate(at), mark: row.correct ? 'know' : 'dontknow' }
          writeMarks(db, course.id, marks)
        }
      }
      added++
    }
    return { added, duplicates }
  })
}
