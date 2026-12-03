/**
 * 错题本：答错过的题（往年题和母题变式题），按状态分 pending / stuck / fixed。
 * 规则见 practice.ts 的 mistakeStatus。变式题的 id 是 variant:<family>:<seed>，用同一 seed 重新生成题干。
 */
import { Hono } from 'hono'
import { learner } from '@exam/core'
import type { Confidence, ErrorCause, Question } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { effectiveView } from '../analysis.ts'
import { type Course, type StoredAttempt, getCourse, listCourseAttempts, listCourses, listOverrides, loadStates } from '../repo.ts'
import { type MistakeStatus, mergedInto, mistakeStatus, parseVariantId, variantStem } from '../practice.ts'
import { getSyllabus, listLessonQuestions } from '../lessons/store.ts'
import { tutor } from '@exam/core'
import { MistakesQuery, parseOr400 } from '../schemas.ts'
import { GEN_LABEL, genQuestionRef, isGenId } from '../qgen/resolve.ts'

export interface MistakeAttempt {
  at: string
  correct: boolean
  confidence: Confidence
  /** 学生没选把握，confidence 是后端补的默认值：界面不显示把握 */
  confidenceDefault?: true
  cause?: ErrorCause
  input?: string
  grader: StoredAttempt['grader']
}

export interface MistakeItem {
  questionId: string
  courseId: string
  courseName: string
  pointId: string
  pointName: string
  stem: string
  options?: string[]
  year?: string
  code?: string
  score?: number
  variant?: { family: string; seed: number }
  /** 模拟冲刺里 AI 出的题（id 为 gen:…，M2-E）：出处 code 写「AI 出的题」 */
  generated?: { verified: boolean }
  /** 课堂里老师问的题（id 为 lesson:…）：参考答案来自模型，显示时要标明 */
  lesson?: { lessonId: string; lessonNo?: number; lessonTitle?: string; reference?: string; referenceFrom: 'model' }
  status: MistakeStatus
  wrongCount: number
  lastAt: string
  lastCause?: ErrorCause
  /** 新的在前 */
  attempts: MistakeAttempt[]
}

const UNKNOWN_POINT = '未归类'

/**
 * 把握是不是后端补的：新记录带 confidenceDefault；旧记录里课堂上模型判错的题（lesson: 题、grader llm，
 * 由课堂写入，学生从没选过把握）也算。旧的课堂检查题和练习页的变式题分不出来，照原样显示。
 */
function confidenceDefaulted(a: StoredAttempt): boolean {
  return a.confidenceDefault === true || (a.grader === 'llm' && a.questionId.startsWith('lesson:'))
}

/** 一门课的错题（不按状态过滤） */
export function courseMistakes(ctx: AppContext, course: Course, now: Date): MistakeItem[] {
  const { db } = ctx
  const attempts = listCourseAttempts(db, course.id)
  if (attempts.length === 0) return []
  const view = effectiveView(db, course.id)
  const names = new Map(view.points.map((p) => [p.id, p.name]))
  const live = new Set(names.keys())
  const ops = listOverrides(db, course.id).map((o) => o.op)
  const states = new Map(loadStates(db, course.id).map((s) => [s.pointId, s]))

  // 题目出处：同一道题取年份最新的一套（卷子按年份升序，后面的覆盖前面的）
  const refs = new Map<string, { q: Question; year?: string; code?: string }>()
  for (const p of view.papers) for (const q of p.questions) refs.set(q.id, { q, year: p.year, code: p.code })

  const byQuestion = new Map<string, StoredAttempt[]>()
  for (const a of attempts) {
    const list = byQuestion.get(a.questionId) ?? []
    list.push(a)
    byQuestion.set(a.questionId, list)
  }

  const resolvePoint = (pid: string) => (live.has(pid) ? pid : (mergedInto(ops, pid, live) ?? pid))
  // 课堂题（lesson:…）：题干和模型给的参考讲解在 lesson_questions 里
  const lessonQs = new Map(listLessonQuestions(db, course.id).map((q) => [q.id, q]))
  const syl = getSyllabus(db, course.id)
  const lessonById = new Map((syl ? tutor.syllabusLessons(syl.syllabus) : []).map((l) => [l.id, l]))

  const out: MistakeItem[] = []
  for (const [qid, asc] of byQuestion) {
    const newest = [...asc].reverse()
    const wrongCount = newest.filter((a) => !a.correct).length
    if (wrongCount === 0) continue

    const variant = parseVariantId(qid)
    let stem: string
    let pointId: string
    const extra: Partial<MistakeItem> = {}
    const lq = qid.startsWith('lesson:') ? lessonQs.get(qid) : undefined
    if (qid.startsWith('lesson:')) {
      if (!lq) continue
      stem = lq.stem
      pointId = resolvePoint(lq.pointId)
      const l = lessonById.get(lq.lessonId)
      extra.lesson = {
        lessonId: lq.lessonId,
        ...(l ? { lessonNo: l.no, lessonTitle: l.title } : {}),
        ...(lq.reference ? { reference: lq.reference } : {}),
        referenceFrom: 'model',
      }
    } else if (variant) {
      const s = variantStem(variant.family, variant.seed)
      if (s === null) continue
      stem = s
      pointId = resolvePoint(newest[0].pointId)
      extra.variant = variant
    } else if (isGenId(qid)) {
      // 模拟冲刺里 AI 出的题（M2-E）
      const g = genQuestionRef(db, course.id, qid)
      if (!g) continue
      stem = g.stem
      pointId = resolvePoint(g.pointId)
      if (g.options) extra.options = g.options
      extra.code = GEN_LABEL
      extra.score = g.score
      extra.generated = { verified: g.verified }
    } else {
      const ref = refs.get(qid)
      // 原题所在的资料被删掉了：错题本里不再显示
      if (!ref) continue
      stem = ref.q.stem
      pointId = view.assignment[qid] ?? resolvePoint(newest[0].pointId)
      if (ref.q.options) extra.options = ref.q.options
      if (ref.year) extra.year = ref.year
      if (ref.code) extra.code = ref.code
      extra.score = ref.q.score
    }

    const st = states.get(pointId)
    const parked = !!st && learner.effectivePhase(st, now) === 'parked'
    const status = mistakeStatus(newest, parked)
    if (!status) continue
    const lastCause = newest.find((a) => !a.correct && a.cause)?.cause

    const item: MistakeItem = {
      questionId: qid,
      courseId: course.id,
      courseName: course.name,
      pointId,
      pointName: names.get(pointId) ?? UNKNOWN_POINT,
      stem,
      ...extra,
      status,
      wrongCount,
      lastAt: newest[0].at,
      attempts: newest.map((a) => {
        const x: MistakeAttempt = { at: a.at, correct: a.correct, confidence: a.confidence, grader: a.grader }
        if (confidenceDefaulted(a)) x.confidenceDefault = true
        if (a.cause) x.cause = a.cause
        if (a.input !== undefined) x.input = a.input
        return x
      }),
    }
    if (lastCause) item.lastCause = lastCause
    out.push(item)
  }
  return out
}

export function mistakeRoutes(ctx: AppContext): Hono {
  const r = new Hono()

  /** 错题本：?courseId=（不传就跨全部课程）&status=pending|stuck|fixed|all（默认 all）。counts 不受 status 过滤影响 */
  r.get('/mistakes', (c) => {
    // ?courseId=&status= 这样的空参数当作没传
    const raw = Object.fromEntries(Object.entries(c.req.query()).filter(([, v]) => v !== ''))
    const q = parseOr400(MistakesQuery, raw, '错题本参数')
    let courses: Course[]
    if (q.courseId) {
      const co = getCourse(ctx.db, q.courseId)
      if (!co) throw new ApiError(404, '课程不存在')
      courses = [co]
    } else courses = listCourses(ctx.db)

    const now = ctx.now()
    const all = courses.flatMap((co) => courseMistakes(ctx, co, now))
    const counts = { pending: 0, stuck: 0, fixed: 0 }
    for (const it of all) counts[it.status]++
    const items = (q.status === 'all' ? all : all.filter((it) => it.status === q.status)).sort(
      (a, b) => b.lastAt.localeCompare(a.lastAt) || a.questionId.localeCompare(b.questionId),
    )
    return c.json({ items, counts })
  })

  return r
}
