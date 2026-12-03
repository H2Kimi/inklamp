/**
 * 学习：作答（更新掌握度）、看讲解、掌握度、预计卷面分、当天计划。
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { learner } from '@exam/core'
import type { Attempt, MasteryState } from '@exam/core'
import { type AppContext, courseOr404, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { activeStates, effectiveView, examAtOf, examInfo, localDate, syncMastery } from '../analysis.ts'
import { tx } from '../db.ts'
import { getState, insertAttempt, listAttempts, listAttemptsSince, listCourses, saveState, setMeta } from '../repo.ts'
import { AttemptBody, PlanQuery, parseOr400 } from '../schemas.ts'
import { getLessonQuestion } from '../lessons/store.ts'
import { type LessonRef, examLessonByPoint, planLessons, setLessonWanted, syllabusView } from '../lessons/syllabus.ts'
import { makeupOf, planBoost } from '../afterexam/service.ts'
import { unpracticeable } from '../practice.ts'
import { sampleMark } from '../sample/index.ts'

const FUTURE_SLACK_MS = 5 * 60_000
/** 及格线 = 卷面总分 × 0.6 */
const PASS_RATIO = 0.6

/**
 * 刚刚连续学的那一段：从最近一次作答往前，同一门课、相邻两次作答之间不到一次休息（10 分钟）的算一段。
 * 每次作答的区间按 [提交时间 − 用时, 提交时间] 算。看讲解没有记用时，不计入。
 */
export function recentBlock(
  rows: { courseId: string; at: string; seconds: number }[],
  now: Date,
  breakMin = learner.PLAN_DEFAULTS.breakMin,
): learner.PlanInput['recent'] | undefined {
  const sorted = rows
    .map((r) => ({ courseId: r.courseId, end: new Date(r.at).getTime(), sec: r.seconds }))
    .filter((r) => Number.isFinite(r.end) && r.end <= now.getTime())
    .sort((a, b) => b.end - a.end)
  if (!sorted.length) return undefined
  const gapMs = breakMin * 60_000
  const last = sorted[0]
  if (now.getTime() - last.end >= gapMs) return undefined
  let blockStart = last.end - last.sec * 1000
  for (const r of sorted.slice(1)) {
    if (r.courseId !== last.courseId || blockStart - r.end >= gapMs) break
    blockStart = Math.min(blockStart, r.end - r.sec * 1000)
  }
  const minutes = Math.round((last.end - blockStart) / 60_000)
  return minutes > 0 ? { courseId: last.courseId, minutes, endAt: new Date(last.end).toISOString() } : undefined
}

/** 卷面总分（卷头读出来的，读不出按 100） */
function totalScoreOf(ctx: AppContext, courseId: string): number {
  return examInfo(effectiveView(ctx.db, courseId).papers).totalScore
}

function forecastPayload(ctx: AppContext, courseId: string, now: Date) {
  const view = effectiveView(ctx.db, courseId)
  const states = activeStates(ctx.db, courseId, view)
  const names = new Map(view.points.map((p) => [p.id, p.name]))
  return {
    forecast: learner.forecast(courseId, states, { totalScore: examInfo(view.papers).totalScore }),
    points: states
      .map((s) => ({
        pointId: s.pointId,
        name: names.get(s.pointId) ?? s.pointId,
        w: s.w,
        /** 从现在起不再复习、考试时还记得的概率（答错不会让它上升） */
        pAtExam: Math.round(learner.probAtExam(s) * 1000) / 1000,
        phase: learner.effectivePhase(s, now),
        /** 还没学 / 记得牢 / 快忘了（unlearned / solid / fading），memoryText 是给学生看的字 */
        memory: learner.memoryStatus(s, now),
        memoryText: learner.MEMORY_STATUS_TEXT[learner.memoryStatus(s, now)],
      }))
      .sort((a, b) => b.w - a.w),
  }
}

export function learnRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const { db } = ctx

  /** 提交一次作答：更新该考点的掌握度，返回新状态、跟进动作和新的预计分 */
  r.post('/courses/:id/attempts', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(AttemptBody, await jsonBody(c), '作答')
    const view = effectiveView(db, co.id)
    // 课堂题（lesson:…）没有题目归属，考点记在 lesson_questions 里
    const lessonQ = b.questionId.startsWith('lesson:') ? getLessonQuestion(db, co.id, b.questionId) : undefined
    if (b.questionId.startsWith('lesson:') && !lessonQ) throw new ApiError(404, '这道课堂题不存在')
    const pointId = b.pointId ?? view.assignment[b.questionId] ?? lessonQ?.pointId
    if (!pointId) throw new ApiError(400, '这道题还没有归到考点，请带上 pointId')
    if (!view.points.some((p) => p.id === pointId)) throw new ApiError(404, '考点不存在')
    const serverNow = ctx.now()
    const at = b.at ? new Date(b.at) : serverNow
    if (at.getTime() > serverNow.getTime() + FUTURE_SLACK_MS) throw new ApiError(400, '作答时间不能晚于现在')
    const attempt: Attempt = {
      id: randomUUID(),
      pointId,
      questionId: b.questionId,
      at: at.toISOString(),
      correct: b.correct,
      confidence: b.confidence,
      hints: b.hints,
      seconds: b.seconds,
      novel: b.novel,
      grader: b.grader,
    }
    if (b.cause) attempt.cause = b.cause
    // 空串当作没写
    const input = b.input !== undefined && b.input !== '' ? b.input : null
    let state = getState(db, co.id, pointId)
    if (!state) {
      syncMastery(db, co.id, serverNow.toISOString(), view)
      state = getState(db, co.id, pointId)
      if (!state) throw new ApiError(500, '掌握度状态初始化失败')
    }
    const res = learner.onAttempt(state, attempt, at)
    tx(db, () => {
      insertAttempt(db, co.id, attempt, input)
      saveState(db, res.state, serverNow.toISOString())
    })
    return c.json(
      {
        attempt: input !== null ? { ...attempt, input } : attempt,
        state: res.state,
        followUps: res.followUps,
        forecast: learner.forecast(co.id, activeStates(db, co.id, view), { totalScore: totalScoreOf(ctx, co.id) }),
      },
      201,
    )
  })

  r.get('/courses/:id/attempts', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const n = Number(c.req.query('limit') ?? 100)
    const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 1000) : 100
    return c.json({ attempts: listAttempts(db, co.id, limit) })
  })

  /**
   * 看完这个考点的往年题考法（练习页「看完了，开始练」）：进入学习轮，不动记忆参数。
   * 不算听过课（onViewed，不记 taughtAt）：考点状态仍是「还没学」，0 基础的课也不会因此提前排它的练习。
   */
  r.post('/courses/:id/points/:pid/taught', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const pid = c.req.param('pid')
    const view = effectiveView(db, co.id)
    if (!view.points.some((p) => p.id === pid)) throw new ApiError(404, '考点不存在')
    const now = ctx.now()
    let state = getState(db, co.id, pid)
    if (!state) {
      syncMastery(db, co.id, now.toISOString(), view)
      state = getState(db, co.id, pid)!
    }
    const next = learner.onViewed(state, now)
    saveState(db, next, now.toISOString())
    return c.json({ state: next })
  })

  r.get('/courses/:id/mastery', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const now = ctx.now()
    const states = activeStates(db, co.id).map((s) => ({ ...s, effectivePhase: learner.effectivePhase(s, now) }))
    return c.json({ entry: learner.entryFor(co.base), states })
  })

  r.get('/courses/:id/forecast', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json({ examAt: examAtOf(co), ...forecastPayload(ctx, co.id, ctx.now()) })
  })

  /** 排计划的输入（今天的计划和到考试前的预估共用） */
  const planSetup = (query: Record<string, string>, routeFor?: string) => {
    const q = parseOr400(PlanQuery, query, '计划参数')
    const now = ctx.now()
    const date = q.date ?? localDate(now)
    const all = listCourses(db)
    // 示例课只在没有自己的课时排进计划（有了自己的课，示例课不再占学习时间；单看示例课时照排）
    const own = all.filter((co) => !sampleMark(co))
    const onlyId = routeFor ? (own.length && all.some(co => co.id === routeFor && sampleMark(co)) ? routeFor : undefined) : q.courseId
    const courses = onlyId ? all.filter(co => co.id === onlyId) : own.length ? own : all
    if (q.courseId && courses.length === 0) throw new ApiError(404, '课程不存在')
    const states: MasteryState[] = []
    const pointNames = new Map<string, string>()
    const planCourses: learner.PlanCourse[] = []
    /** 按课程表走的课（0 基础）：课 id → 课号和标题 */
    const lessonRefs = new Map<string, Map<string, LessonRef>>()
    for (const co of courses) {
      const view = effectiveView(db, co.id)
      const st = activeStates(db, co.id, view)
      states.push(...st)
      for (const p of view.points) pointNames.set(`${co.id}\u0000${p.id}`, p.name)
      // 及格线按这门课的卷面总分算（150 分的卷及格线是 90，不是 60）
      const total = examInfo(view.papers).totalScore
      const pc: learner.PlanCourse = { id: co.id, examAt: makeupOf(ctx, co)?.known === false ? null : co.examAt, weight: co.weight, passOnly: co.passOnly, passLine: Math.round(total * PASS_RATIO * 10) / 10 }
      pc.mustCount = view.points.filter(p => p.tier === 'must').length
      const pl = planLessons(ctx, co, view)
      if (pl) {
        pc.lessons = pl.syllabus
        pc.byPoint = co.base !== 'zero'
        pc.paperScores = Object.fromEntries(view.points.map(p => [p.id, p.stats.avgScorePerPaper]))
        lessonRefs.set(co.id, pl.refs)
      }
      if (!pl && !st.length) continue
      // 转补考后期末考了的考点、课程包里往届回忆考了的考点先排（M2-H）
      const boost = planBoost(ctx, co)
      if (boost) pc.boost = boost
      // 练习页上没题可练的考点：只排上课，不排练习和「隔一会儿再练一遍」
      const idle = unpracticeable(view.points)
      if (idle.length) pc.noPractice = idle
      planCourses.push(pc)
    }
    const courseNames = new Map(all.map((co) => [co.id, co.name]))
    const input: learner.PlanInput = { date, budgetMin: q.budgetMin, courses: planCourses, states, now: now.toISOString() }
    // 刚连续学了多久（重排时接着算 50 分钟上限）：只看排进计划的课
    const planned = new Set(planCourses.map((x) => x.id))
    const recent = recentBlock(
      listAttemptsSince(db, new Date(now.getTime() - 6 * 3600_000).toISOString()).filter((r) => planned.has(r.courseId)),
      now,
    )
    if (recent) input.recent = recent
    if (q.bedtime) input.bedtime = q.bedtime
    if (q.startTime) input.startTime = q.startTime
    return { input, courseNames, pointNames, lessonRefs }
  }

  /** 课程表从跨课程排程取出本课的那一份，保留和首页一致的时间竞争。 */
  r.get('/courses/:id/route', c => {
    const co = courseOr404(ctx, c.req.param('id'))
    const view = syllabusView(ctx, co)
    if (!view.syllabus) return c.json({ ...view, courseId: co.id, route: null })
    const { input, pointNames } = planSetup(c.req.query(), co.id)
    const route = learner.studySchedule(input).routes.get(co.id)
    const points = Object.fromEntries(route?.days.flatMap(d => d.items.filter(i => !i.lessonId).map(i =>
      [i.pointId, pointNames.get(`${co.id}\u0000${i.pointId}`) ?? '考点'])) ?? [])
    const next = route?.lessons.find(l => ['scheduled', 'partial', 'ordered'].includes(l.placement))
    const lesson = next && view.syllabus?.chapters.flatMap(ch => ch.lessons).find(l => l.id === next.id)
    return c.json({ ...view, current: lesson ? { id: lesson.id, no: lesson.no, title: lesson.title } : view.current, route, courseId: co.id, points })
  })

  r.patch('/courses/:id/route/:lid', async c => {
    const co = courseOr404(ctx, c.req.param('id'))
    const { wanted } = parseOr400(z.object({ wanted: z.boolean() }), await jsonBody(c), '是否要学')
    setLessonWanted(ctx, co, c.req.param('lid'), wanted)
    return c.json({ wanted })
  })

  /** 当天计划（跨课程）；courseId 只排这一门 */
  r.get('/plan', (c) => {
    const { input, courseNames, pointNames, lessonRefs } = planSetup(c.req.query())
    let plan: learner.DayPlanResult
    try {
      plan = learner.planDay(input)
    } catch (e) {
      throw new ApiError(400, `排不出计划：${e instanceof Error ? e.message : String(e)}`)
    }
    const label = <T extends { courseId: string; pointId: string }>(x: T) => ({
      ...x,
      courseName: courseNames.get(x.courseId) ?? x.courseId,
      pointName: pointNames.get(`${x.courseId}\u0000${x.pointId}`) ?? x.pointId,
    })
    // teach（上课）带上讲这个考点的考点课，界面点进那节课；没有课程表或课程表里没有这个考点就不带
    const lessonMaps = new Map<string, Map<string, LessonRef>>()
    const lessonOf = (courseId: string, pointId: string) => {
      let m = lessonMaps.get(courseId)
      if (!m) lessonMaps.set(courseId, (m = examLessonByPoint(db, courseId)))
      return m.get(pointId)
    }
    const withLesson = <T extends { courseId: string; pointId: string; action: string; lessonId?: string; routeLessonId?: string }>(x: T) => {
      // 按课程表走的「上课」自带 lessonId（基础课没有考点，名字用课名）
      const id = x.lessonId ?? (x.action === 'teach' ? x.routeLessonId : undefined)
      const own = id ? lessonRefs.get(x.courseId)?.get(id) : undefined
      if (own) {
        const named = label(x)
        return { ...named, pointName: x.pointId ? named.pointName : own.title, lessonId: own.id, lessonNo: own.no, lessonTitle: own.title }
      }
      const l = x.action === 'teach' ? lessonOf(x.courseId, x.pointId) : undefined
      if (x.action === 'first_steps') return { ...label(x), pointName: '必考题「第一步」快看' }
      return l ? { ...label(x), lessonId: l.id, lessonNo: l.no, lessonTitle: l.title } : label(x)
    }
    // 课堂用同一份可用时间决定补练次数，复测沿用今天实际排出的取舍。
    if (input.date === localDate(ctx.now()) && c.req.query('budgetMin') !== undefined) {
      tx(db, () => {
        setMeta(db, 'lessonPlanTime', JSON.stringify({ budgetMin: input.budgetMin, startTime: input.startTime, bedtime: input.bedtime }))
        for (const co of input.courses) {
          const names = plan.dropped.filter(p => p.courseId === co.id).map(p => label(p).pointName)
          setMeta(db, 'lessonPlanDrops:' + co.id, JSON.stringify({ date: input.date, names }))
        }
      })
    }
    return c.json({ plan: { ...plan, items: plan.items.map(withLesson), dropped: plan.dropped.map(label) } })
  })

  /**
   * 到考试前每天的安排（预估，M2-B 8-3）：参数同 /plan。第一天就是今天的计划，之后假设照计划做完、做对往后推。
   * 每天：上哪几节课（课号）、单独新学几个考点、做几次题、一共几分钟。
   */
  r.get('/plan/outlook', (c) => {
    const { input, courseNames, lessonRefs } = planSetup(c.req.query())
    let days: learner.OutlookDay[]
    try {
      days = learner.planOutlook(input)
    } catch (e) {
      throw new ApiError(400, `排不出安排：${e instanceof Error ? e.message : String(e)}`)
    }
    return c.json({
      days: days.map((d) => ({
        ...d,
        courses: d.courses.map((x) => ({
          ...x,
          courseName: courseNames.get(x.courseId) ?? x.courseId,
          lessonNos: x.lessonIds.map((id) => lessonRefs.get(x.courseId)?.get(id)?.no).filter((n): n is number => typeof n === 'number'),
        })),
      })),
    })
  })

  return r
}
