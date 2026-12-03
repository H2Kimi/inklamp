/**
 * 课程表：GET 现状（含 stale、当前该上哪节）；POST 同步生成（同一门课同时只跑一个；没分析完 409）；改课的状态。
 */
import { learner, tutor } from '@exam/core'
import type { ExamPoint } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { effectiveView } from '../analysis.ts'
import { all, run, tx } from '../db.ts'
import { type Course, getCourse, getPages, listSources, loadStates } from '../repo.ts'
import { type LessonCtx, jsonLlm, loadLessonCtx, withModel } from './common.ts'
import type { Db } from '../db.ts'
import { deletePlan, getPlan, getSyllabus, listPlans, newId, planLessonIds, saveSyllabus, setLessonStatus } from './store.ts'
import { gatePoints } from './gate.ts'
import { openingQuestion, selectAnchor, uploadedPapers, type OpeningQuestion } from './anchor.ts'
import { SEG_MIN, type LessonProgress, type SegResult, courseCoverage, lessonCoverage, lessonMinutes, progressOf, verifiedLessonStatuses } from './progress.ts'

type SyllabusLesson = tutor.SyllabusLesson

export interface LessonView {
  anchor?: OpeningQuestion
  id: string
  no: number
  title: string
  kind: tutor.LessonKind
  pointIds: string[]
  points: { id: string; name: string; tier: string }[]
  prereqs: string[]
  goal: string
  keywords: string[]
  status: tutor.LessonStatus
  /** 学过一点 / 复习过、而且这节课的考点都已进入复习期：界面提示「可以跳过」 */
  skippable: boolean
  /** 分段计划已经生成过 */
  hasPlan: boolean
  /** 上这节课（没上完的是剩下的部分）大约几分钟 */
  minutes: number
  /** 各段的检查结果（答过几段、跳过几段）；没上过或旧数据为 null */
  progress: LessonProgress | null
}

export interface SyllabusView {
  syllabus: { chapters: { title: string; lessons: LessonView[] }[]; origin: string; createdAt: string; updatedAt: string } | null
  /** 考点有变化（修正、重新分析）：界面给「考点有变化，重新排课」，不自动重排 */
  stale: boolean
  /** 课程分析完了、能排课 */
  ready: boolean
  /** 不能排课时的原因 */
  notReadyReason?: string
  /** 正在排课 */
  generating: boolean
  /** 该上的课：进行中的第一节，否则第一节没上的；都上完了为 null */
  current: { id: string; no: number; title: string } | null
  counts: { lessons: number; done: number; skip: number }
}

const generating = new WeakMap<AppContext, Set<string>>()
const genSet = (ctx: AppContext) => {
  let s = generating.get(ctx)
  if (!s) generating.set(ctx, (s = new Set()))
  return s
}

/** 排课用的生效考点（不考的不排） */
function activePoints(lc: LessonCtx): ExamPoint[] {
  return lc.view.points.filter((p) => p.tier !== 'none')
}

export function currentPointsHash(lc: LessonCtx): string {
  return tutor.pointsHash(activePoints(lc))
}

function readiness(ctx: AppContext, lc: LessonCtx): { ready: boolean; reason?: string } {
  const running = ctx.jobs.activeJobFor(lc.course.id)
  if (running) return { ready: false, reason: '课程还在分析，分析完再排课' }
  if (activePoints(lc).length === 0) return { ready: false, reason: '还没分析出考点：先在资料页传好资料，点「开始分析」' }
  return { ready: true }
}

/** 分段计划和各段检查结果（课程表一次取全，单节课时现取） */
export interface LessonExtra {
  plan: tutor.LessonPlan | undefined
  cov: Map<string, SegResult> | undefined
}

export function lessonView(ctx: AppContext, lc: LessonCtx, l: SyllabusLesson, plans: Set<string>, phases?: Map<string, string>, extra?: LessonExtra): LessonView {
  const ph = phases ?? phaseMap(ctx, lc)
  const plan = extra ? extra.plan : getPlan(ctx.db, lc.course.id, l.id)
  const x = extra ?? { plan, cov: lessonCoverage(ctx.db, lc.course.id, l.id, plan) }
  const status = lc.status(l.id)
  const skippable =
    lc.course.base !== 'zero' && l.kind === 'exam' && l.pointIds.length > 0 && l.pointIds.every((id) => ph.get(id) === 'review')
  return {
    id: l.id,
    no: l.no,
    title: l.title,
    kind: l.kind,
    pointIds: l.pointIds,
    points: l.pointIds.map((id) => lc.points.get(id)).filter((p): p is ExamPoint => !!p).map((p) => ({ id: p.id, name: p.name, tier: p.tier })),
    prereqs: l.prereqs,
    goal: l.goal,
    keywords: l.keywords,
    status,
    skippable,
    hasPlan: plans.has(l.id),
    minutes: lessonMinutes(x.plan, x.cov, status),
    progress: status === 'doing' ? progressOf(x.plan, x.cov) : null,
  }
}

function phaseMap(ctx: AppContext, lc: LessonCtx): Map<string, string> {
  const now = ctx.now()
  return new Map(loadStates(ctx.db, lc.course.id).map((s) => [s.pointId, learner.effectivePhase(s, now)]))
}

export function syllabusView(ctx: AppContext, course: Course): SyllabusView {
  const lc = loadLessonCtx(ctx, course)
  const r = readiness(ctx, lc)
  const base = { ready: r.ready, ...(r.reason ? { notReadyReason: r.reason } : {}), generating: genSet(ctx).has(course.id) }
  if (!lc.syl) return { syllabus: null, stale: false, current: null, counts: { lessons: 0, done: 0, skip: 0 }, ...base }
  const plans = planLessonIds(ctx.db, course.id)
  const phases = phaseMap(ctx, lc)
  const planMap = listPlans(ctx.db, course.id)
  const covMap = courseCoverage(ctx.db, course.id, planMap)
  const papers = uploadedPapers(ctx.db, course.id, lc.view)
  const previous = papers.length ? new Map(all<{ lesson_id: string; qid: string }>(ctx.db,
    "SELECT lesson_id, json_extract(state_json,'$.anchor.questionId') AS qid FROM lesson_sessions WHERE course_id=? AND json_type(state_json,'$.anchor')='object' ORDER BY rowid", course.id)
    .map(r => [r.lesson_id, r.qid])) : new Map<string, string>()
  const chapters = lc.syl.syllabus.chapters.map((c) => ({
    title: c.title,
    lessons: c.lessons.map(l => {
      const view = lessonView(ctx, lc, l, plans, phases, { plan: planMap.get(l.id), cov: covMap.get(l.id) })
      const anchor = selectAnchor(papers, lc.view, l.pointIds, previous.get(l.id))
      if (anchor) view.anchor = openingQuestion(anchor)
      return view
    }),
  }))
  const flat = chapters.flatMap((c) => c.lessons)
  const cur = flat.find((l) => l.status === 'doing') ?? flat.find((l) => l.status === 'todo')
  return {
    syllabus: { chapters, origin: lc.syl.origin, createdAt: lc.syl.createdAt, updatedAt: lc.syl.updatedAt },
    stale: lc.syl.pointsHash !== currentPointsHash(lc),
    current: cur ? { id: cur.id, no: cur.no, title: cur.title } : null,
    counts: { lessons: flat.length, done: flat.filter((l) => l.status === 'done').length, skip: flat.filter((l) => l.status === 'skip').length },
    ...base,
  }
}

/** 排课的输入：生效考点（带 1–2 道题干）、划重点文字、课件标题 */
export function syllabusInput(ctx: AppContext, lc: LessonCtx): tutor.SyllabusInput {
  const stems = new Map<string, { stem: string; score: number; year: string }[]>()
  for (const p of lc.view.papers) {
    for (const q of p.questions) {
      const pid = lc.view.assignment[q.id]
      if (!pid) continue
      const list = stems.get(pid) ?? []
      if (!list.some((x) => x.stem === q.stem)) list.push({ stem: q.stem, score: q.score, year: p.year ?? '' })
      stems.set(pid, list)
    }
  }
  const points = activePoints(lc).map((p) => ({
    id: p.id,
    name: p.name,
    aliases: p.aliases,
    tier: p.tier,
    papersHit: p.stats.papersHit,
    papersTotal: p.stats.papersTotal,
    avgScore: p.stats.avgScorePerPaper,
    responseTypes: p.stats.responseTypes,
    stems: (stems.get(p.id) ?? [])
      .sort((a, b) => b.score - a.score || b.year.localeCompare(a.year))
      .slice(0, 2)
      .map((x) => x.stem),
  }))
  let outline = ''
  const slideTitles: string[] = []
  for (const s of listSources(ctx.db, lc.course.id)) {
    if (s.role !== 'outline' && s.role !== 'slides') continue
    for (const pg of getPages(ctx.db, lc.course.id, s.id)) {
      if (pg.garbled) continue
      if (s.role === 'outline' && outline.length < 2000) outline += `${pg.text}\n`
      if (s.role === 'slides') for (const b of pg.blocks) if (b.kind === 'heading' && b.text.trim()) slideTitles.push(b.text.trim())
    }
  }
  return {
    courseName: lc.course.name,
    base: lc.course.base,
    points,
    ...(outline.trim() ? { outlineText: outline.trim() } : {}),
    ...(slideTitles.length ? { slideTitles: [...new Set(slideTitles)].slice(0, 60) } : {}),
  }
}

/**
 * 已有课程表且不要求重排时直接返回。重排时在同类课中按同名或 pointIds 重合 ≥ 一半沿用旧 id 和状态。
 * 课的内容变了（标题或考点变了）或课已经不在了，删掉它的分段计划（下次开课重新生成）。
 */
export async function generateSyllabus(
  ctx: AppContext,
  course: Course,
  opts: { regenerate?: boolean; fromJob?: boolean } = {},
): Promise<{ view: SyllabusView; created: boolean }> {
  const lc = loadLessonCtx(ctx, course)
  // 分析任务最后一步排课时任务自己还在跑：只看有没有考点
  const r = opts.fromJob ? (activePoints(lc).length ? { ready: true } : { ready: false, reason: '还没分析出考点' }) : readiness(ctx, lc)
  if (!r.ready) throw new ApiError(409, r.reason!)
  if (lc.syl && !opts.regenerate) return { view: syllabusView(ctx, course), created: false }
  const llm = jsonLlm(ctx, course.id)
  const set = genSet(ctx)
  if (set.has(course.id)) throw new ApiError(409, '正在排课，稍等一下')
  set.add(course.id)
  try {
    const input = syllabusInput(ctx, lc)
    const { user, pointRefs } = tutor.buildSyllabusUser(input)
    let basicRetryHint = ''
    const validate = tutor.makeSyllabusValidator(input, pointRefs, (hint) => { basicRetryHint = hint })
    const generate = (prompt: string) => withModel(() => llm.chatJson({
      step: tutor.SYLLABUS_STEP,
      promptVersion: tutor.SYLLABUS_VERSION,
      system: tutor.SYLLABUS_SYSTEM,
      user: prompt,
      validate,
      temperature: 0.3,
      maxTokens: 8000,
    }), ctx)
    let res = await generate(user)
    if (basicRetryHint) res = await generate(`${user}\n\n${basicRetryHint}`)
    // 排课期间考点可能又变了：用排课开始时的指纹（stale 会如实提示）
    const old = getSyllabus(ctx.db, course.id)
    const syl = tutor.finalizeSyllabus(res.data, old?.syllabus ?? null, () => newId('les_'))
    const at = ctx.now().toISOString()
    tx(ctx.db, () => {
      saveSyllabus(ctx.db, course.id, syl, tutor.pointsHash(input.points.map((p) => lc.points.get(p.id)!)), 'model', at)
      if (old) {
        const before = new Map(tutor.syllabusLessons(old.syllabus).map((l) => [l.id, l]))
        const after = new Map(tutor.syllabusLessons(syl).map((l) => [l.id, l]))
        for (const [id, l] of before) {
          const n = after.get(id)
          if (!n || n.title !== l.title || n.pointIds.join() !== l.pointIds.join()) deletePlan(ctx.db, course.id, id)
        }
      }
    })
    return { view: syllabusView(ctx, course), created: true }
  } finally {
    set.delete(course.id)
  }
}

/**
 * 分析任务的最后一步（M2-B「分析完自动排课程表」）：还没有课程表就排；考点变了（例如加了一套卷重新分析）就重排，
 * 沿用课的 id 和上课进度（同「重新排课」）；考点没变就跳过。没接上 AI 时跳过，学生接上后在课堂页排。
 */
export async function syllabusAfterAnalysis(ctx: AppContext, courseId: string): Promise<{ status: 'done' | 'skipped'; result: unknown }> {
  const course = getCourse(ctx.db, courseId)
  if (!course) return { status: 'skipped', result: { reason: '课程已经删除' } }
  const lc = loadLessonCtx(ctx, course)
  if (activePoints(lc).length === 0) return { status: 'skipped', result: { reason: '没有分析出考点' } }
  if (lc.syl && lc.syl.pointsHash === currentPointsHash(lc)) {
    return { status: 'skipped', result: { reason: '课程表已经排好了', lessons: tutor.syllabusLessons(lc.syl.syllabus).length } }
  }
  if (!ctx.llm()) return { status: 'skipped', result: { reason: '还没接上 AI，接上后到课堂页排课程表' } }
  const { view } = await generateSyllabus(ctx, course, { regenerate: !!lc.syl, fromJob: true })
  return { status: 'done', result: { lessons: view.counts.lessons, regenerated: !!lc.syl } }
}

export function setStatus(ctx: AppContext, course: Course, lessonId: string, status: tutor.LessonStatus): LessonView {
  const lc = loadLessonCtx(ctx, course, effectiveView(ctx.db, course.id))
  if (!lc.syl) throw new ApiError(404, '还没有课程表')
  const l = lc.byId.get(lessonId)
  if (!l) throw new ApiError(404, '这节课不在课程表里（可能刚重新排过课），刷新一下')
  setLessonStatus(ctx.db, course.id, lessonId, status, ctx.now().toISOString())
  return lessonView(ctx, loadLessonCtx(ctx, course, lc.view), l, planLessonIds(ctx.db, course.id))
}

/* ============================== 给课程列表和计划用（不算生效视图，便宜） ============================== */

export interface LessonRef {
  id: string
  no: number
  title: string
}

/**
 * 首页「继续上课：第 n 课」：进行中的第一节，否则第一节没上的（同 GET /syllabus 的 current）；
 * 没有课程表或全上完了为 null。
 */
export function currentLessonOf(db: Db, courseId: string): LessonRef | null {
  const syl = getSyllabus(db, courseId)
  if (!syl) return null
  const lessons = tutor.syllabusLessons(syl.syllabus)
  const st = verifiedLessonStatuses(db, courseId)
  const status = (id: string) => st.get(id) ?? 'todo'
  const cur = lessons.find((l) => status(l.id) === 'doing') ?? lessons.find((l) => status(l.id) === 'todo')
  return cur ? { id: cur.id, no: cur.no, title: cur.title } : null
}

/** 取齐课的依赖、剩余讲解和过关记录。课堂节奏仍可只取未完成的课。 */
export function planLessons(ctx: AppContext, course: Course, view?: ReturnType<typeof effectiveView>) {
  const lc = loadLessonCtx(ctx, course, view)
  if (!lc.syl) return undefined
  const plans = listPlans(ctx.db, course.id)
  const coverage = courseCoverage(ctx.db, course.id, plans)
  const wanted = new Set(all<{ lesson_id: string }>(ctx.db, 'SELECT lesson_id FROM route_wanted WHERE course_id=?', course.id).map(r => r.lesson_id))
  const syllabus = lc.lessons.map((l): learner.PlanLesson => {
    const plan = plans.get(l.id)
    const cov = coverage.get(l.id)
    const status = lc.status(l.id)
    const failed = plan?.segments.filter(s => ['failed', 'skipped', 'remedy'].includes(cov?.get(s.key) ?? '')) ?? []
    const retestPoints = [...new Set(failed.flatMap(seg => gatePoints(lc, l, seg)))]
    const unseen = plan?.segments.filter(s => !cov?.has(s.key)).length ?? 0
    const pointIds = l.pointIds.filter(id => lc.points.get(id)?.tier !== 'none' && lc.points.has(id))
    let probePoint: string | undefined
    if (course.base !== 'zero' && !pointIds.length) {
      const next = lc.lessons.find(x => x.pointIds.length && tutor.prereqDepths(lc.lessons, x.id, lc.lessons.length).has(l.id))
      probePoint = next?.pointIds.find(id => lc.points.has(id))
    }
    return {
      id: l.id, pointIds, prereqs: l.prereqs, status, minutes: lessonMinutes(plan, cov, status),
      wanted: wanted.has(l.id), probePoint,
      ...(failed.length ? {
        gate: failed.some(s => cov?.get(s.key) === 'remedy') ? 'unpassed' : 'deferred',
        retestPoints, ...(retestPoints.length ? { remainingTeachMin: unseen * SEG_MIN } : {}),
      } : {}),
    }
  })
  return {
    syllabus, lessons: syllabus.filter(l => l.status === 'todo' || l.status === 'doing'),
    refs: new Map(lc.lessons.map(l => [l.id, { id: l.id, no: l.no, title: l.title }])),
  }
}

export function setLessonWanted(ctx: AppContext, course: Course, lessonId: string, wanted: boolean) {
  const syl = getSyllabus(ctx.db, course.id)
  if (!syl || !tutor.syllabusLessons(syl.syllabus).some(l => l.id === lessonId)) throw new ApiError(404, '课程表里找不到这节课')
  if (wanted) run(ctx.db, 'INSERT OR IGNORE INTO route_wanted (course_id, lesson_id) VALUES (?, ?)', course.id, lessonId)
  else run(ctx.db, 'DELETE FROM route_wanted WHERE course_id=? AND lesson_id=?', course.id, lessonId)
}

/** 考点 → 讲它的考点课（exam 课里第一节含这个考点的）；没有课程表时为空 */
export function examLessonByPoint(db: Db, courseId: string): Map<string, LessonRef> {
  const out = new Map<string, LessonRef>()
  const syl = getSyllabus(db, courseId)
  if (!syl) return out
  for (const l of tutor.syllabusLessons(syl.syllabus)) {
    if (l.kind !== 'exam') continue
    for (const pid of l.pointIds) if (!out.has(pid)) out.set(pid, { id: l.id, no: l.no, title: l.title })
  }
  return out
}
