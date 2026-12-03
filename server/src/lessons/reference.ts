/** 用卷面已有的解答和评分要点评阅。每项得分必须能引到待核文字中的原话。 */
import { mock } from '@exam/core'
import type { AppContext } from '../context.ts'
import type { Course } from '../repo.ts'
import { aiGrade } from '../qgen/service.ts'
import type { LessonAnchor } from './anchor.ts'

export async function reviewReference(ctx: AppContext, course: Course, anchor: LessonAnchor, text: string, purpose: 'grade' | 'guard') {
  const { response, score, items, required } = anchor.rubric!
  const rubric = purpose === 'grade' ? items : items.map(p => ({ ...p,
    text: '只对明确给出本题特定条件下的这个结论或中间结果给分。通用方法、其他条件的例子和单纯提问均计零分。' + p.text }))
  const result = await aiGrade(ctx, course, { response, score, stem: anchor.stem, reference: anchor.reference, rubric, student: text })
  const correct = mock.isCorrect(result.score, score) && required.every(i => result.points[i].got === result.points[i].max)
  return { correct, costYuan: result.costYuan, revealed: result.points.find(p => p.got > 0)?.evidence }
}
