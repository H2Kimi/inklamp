import { learner } from '@exam/core'
import type { AppContext } from '../context.ts'
import { activeStates, examAtOf, examInfo, localDate } from '../analysis.ts'
import { getMeta } from '../repo.ts'
import type { LessonCtx } from './common.ts'
import { planLessons } from './syllabus.ts'

export interface LessonPace {
  days: number
  budgetMin: number
  neededMin: number
  availableMin: number
  sprint: boolean
  tradeoff: string
}

export function lessonPace(ctx: AppContext, lc: LessonCtx): LessonPace {
  const { course, view } = lc
  const now = ctx.now()
  const examAt = examAtOf(course)
  const date = localDate(now)
  const prefs = JSON.parse(getMeta(ctx.db, 'lessonPlanTime') ?? '{}') as { budgetMin?: number; startTime?: string; bedtime?: string }
  const budgetMin = prefs.budgetMin ?? 180
  const states = activeStates(ctx.db, course.id, view)
  const lessons = planLessons(ctx, course, view)?.lessons
  const learning = lessons ? lessons.reduce((sum, l) => sum + l.minutes, 0) :
    states.reduce((sum, s) => sum + (s.taughtAt || learner.hasMemory(s) ? 0 : learner.teachMinutes(s)), 0)
  const neededMin = learning + states.filter(s => s.phase !== 'dropped').reduce((sum, s) => sum + learner.retrievalMinutes(s), 0)
  const { days, availableMin } = learner.classroomTime(examAt, now, budgetMin, prefs.startTime, prefs.bedtime)
  const sprint = neededMin > availableMin
  let tradeoff = ''
  if (sprint) {
    const shared = JSON.parse(getMeta(ctx.db, 'lessonPlanDrops:' + course.id) ?? 'null') as { date: string; names: string[] } | null
    const names = shared?.date === date ? shared.names : learner.planDay({
      date, ...prefs, budgetMin, now: now.toISOString(), states, courses: [{
        id: course.id, examAt, weight: course.weight, passOnly: course.passOnly,
        passLine: examInfo(view.papers).totalScore * 0.6, ...(course.base === 'zero' ? { lessons } : {}),
      }],
    }).dropped.map(p => lc.points.get(p.pointId)?.name).filter((n): n is string => !!n)
    tradeoff = names.length ? `按今天的计划先放下${names.slice(0, 3).join('、')}，先练眼前的典型题。` : '时间紧，先放下拓展例题，留时间做典型题和检查。'
  }
  return { days, budgetMin, neededMin, availableMin, sprint, tradeoff }
}
