/** 首页按钮和任务行共用同一项。优先按课程表上课，有自己的计划时把示例课让到后面。 */
export function nextPlanTask<T extends { courseId: string; action: string; lessonId?: string | null }>(items: T[], samples: Set<string>): T | undefined {
  const own = items.filter(item => !samples.has(item.courseId))
  const tasks = own.length ? own : items
  return tasks.find(item => item.action === 'teach' && item.lessonId) ?? tasks[0]
}
