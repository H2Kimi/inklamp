import { createHash } from 'node:crypto'
import type { Attempt, Confidence } from '@exam/core'
import { effectiveView } from '../analysis.ts'
import { courseOr404, type AppContext } from '../context.ts'
import { get, tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { recordAttempt } from '../lessons/common.ts'
import type { Submission } from './grading.ts'

export interface RecordOptions {
  courseId: string
  pointId: string
  submissionId: string
  seconds: number
  confidence?: Confidence
}

export function recordGrade(ctx: AppContext, opts: RecordOptions, questionId: string, answer: Submission, correct: boolean) {
  const { db } = ctx
  const id = 'code:' + opts.submissionId
  // 作答表兼容旧版导入的 2000 字限制。指纹另存进本条记录，长程序的重试也能区分。
  const full = Array.isArray(answer) ? answer.join('\n') : answer
  const input = full.slice(0, 2000)
  return tx(db, () => {
    courseOr404(ctx, opts.courseId)
    const view = effectiveView(db, opts.courseId)
    if (!view.points.some(p => p.id === opts.pointId)) throw new ApiError(404, '这门课里找不到这个考点。')
    const previous = get<{ course_id: string; point_id: string; question_id: string; data_json: string }>(
      db, 'SELECT course_id, point_id, question_id, data_json FROM attempts WHERE id = ?', id)
    const digest = createHash('sha256').update(JSON.stringify(answer)).digest('hex')
    if (previous) {
      const stored = JSON.parse(previous.data_json) as Attempt & { codeDigest?: string }
      if (previous.course_id !== opts.courseId || previous.point_id !== opts.pointId || previous.question_id !== questionId ||
          stored.codeDigest !== digest) throw new ApiError(409, '这次提交编号已用过，请重新提交。')
      if (stored.correct !== correct) throw new ApiError(409, '这次作答已有评分，请查看作答记录。', { attemptId: id, correct: stored.correct })
      return { attemptId: id, recorded: false }
    }
    const seen = get(db, 'SELECT 1 FROM attempts WHERE course_id = ? AND question_id = ? LIMIT 1', opts.courseId, questionId)
    const attempt: Attempt & { codeDigest: string } = { id, questionId, pointId: opts.pointId, at: ctx.now().toISOString(), correct,
      confidence: opts.confidence ?? 'maybe', ...(opts.confidence ? {} : { confidenceDefault: true }),
      seconds: opts.seconds, hints: 0, novel: !seen, grader: 'cas', codeDigest: digest }
    recordAttempt(ctx, opts.courseId, view, attempt, input)
    return { attemptId: id, recorded: true }
  })
}
