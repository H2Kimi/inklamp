/**
 * 公共课和老师资料合并时的挂钩（app.ts 只加一行 publicCourseHooks(ctx)）：
 * 分析任务最后一步「排课程表」之前，先让包里的分层修正给老师资料的分层让位（reconcileTeacherTiers），
 * 这样重排课程表时用的就是合并后的分层。没开自动排课（AUTO_SYLLABUS=0）时不挂，分析任务的步骤不变。
 */
import type { AppContext } from '../context.ts'
import { reconcileTeacherTiers } from './index.ts'

export function publicCourseHooks(ctx: AppContext): void {
  const next = ctx.jobs.syllabusHook
  if (!next) return
  ctx.jobs.syllabusHook = async (courseId) => {
    try {
      reconcileTeacherTiers(ctx, courseId)
    } catch (e) {
      // 合并分层出错不影响排课
      console.error('[public-courses] 合并分层出错：', e instanceof Error ? e.message : e)
    }
    return next(courseId)
  }
}
