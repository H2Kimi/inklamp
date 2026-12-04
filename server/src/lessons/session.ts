/**
 * 上课：开课（需要时先生成分段计划；取记忆；开场回顾；例题 / 检查题 seed）、每一轮（SSE）、下课写回。
 *
 * 入口：
 * - openSession(ctx, course, lessonId, { restart })  开课或接着上
 * - sessionPayload(ctx, sessionId)                    会话全貌（GET）
 * - prepareTurn / runTurn                              一轮（路由里先 prepare 做同步校验，再在 SSE 里 run）
 * - finishSession(ctx, sessionId)                      下课写回 + 讲到的段的考点 onTaught + 状态（一轮都没上：只结束会话）
 *
 * 段末检查由后端决定是否过关。补练保留累计错数与独立连对数，学生主动往下才记为没过关并排进复测。
 *
 * 后台预取（config.clipPrefetch，见 prefetch.ts）：开课后给这节课找 B 站片段；下课后给下一节课生成分段计划并找片段。
 */
import { importPublicCourse, publicMark } from '../public-courses/index.ts'
import { lessonScripts } from '../public-courses/scripts.ts'
import { tryGetContext } from 'hono/context-storage'
import { createHash, randomUUID } from 'node:crypto'
import { learner, llm as llmErrors, math, tutor } from '@exam/core'
import { verifiedSpans, type VerifiedSpan, type GradeSource, type Attempt } from '@exam/core'
import { plotHistory } from '@exam/core/plot/stream.ts'
import { PROMPT_VERSIONS, questionSystem } from '@exam/core/tutor/question.ts'
import { plotReply, lessonDeltas, withoutExtraQuestions, editLessonProse } from './plot.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { effectiveView, syncMastery } from '../analysis.ts'
import { run, tx } from '../db.ts'
import { trackedStream } from '../llm.ts'
import { getCourse, getState, saveState } from '../repo.ts'
import {
  type Emit,
  type LessonCtx,
  Locks,
  jsonLlm,
  lessonKeywords,
  lessonOr404,
  loadLessonCtx,
  pastQuestionExcerpts,
  pickMemories,
  pointForFamily,
  recapProblem,
  seedFor,
  slideSnippets,
  streamLlm,
  withModel,
  withRecapClips,
} from './common.ts'
import { queueLessonClips, queueSessionClips, track } from './prefetch.ts'
import { type Receipt, recordCheck, voidAttempts } from './attempt.ts'
import { type LessonPace, lessonPace } from './pacing.ts'
import { checkQuestion, checkExample, drawQuestion, attachQuestion, revealsKey, revealsIndex, revealsShortTerm, stemStatesAnswer, unseenQuestion } from './questions.ts'
import { checkOralQuiz, oralSteps } from './quiz.ts'
import { stemRevealsKey } from './leaks.ts'
import { classroomRelayThinking, questionMode } from './question-mode.ts'
import { anchorLeak, anchorSteps, openingQuestion, selectAnchor, uploadedPapers, type LessonAnchor, type OpeningQuestion } from './anchor.ts'
import { reviewReference } from './reference.ts'
import { firstHint, gateDirection, gateGrade, gatePoints, recoveryFamily } from './gate.ts'
import { type LessonProgress, type SegGate, type SegResult, type StepPath, awaiting, readGate, teachingGate, allAnswered, lessonCoverage, mergeGates, pendingPractice, progressOf } from './progress.ts'
import {
  type FactRow,
  type LessonLogRow,
  type OpenQuestionRow,
  type SessionRow,
  type TurnRow,
  abandonOpenSessions,
  countSessions,
  getFact,
  getLessonLog,
  getOpenQuestion,
  getPlan,
  getSession,
  insertFact,
  insertLessonLog,
  insertOpenQuestion,
  insertSession,
  insertTurn,
  listFacts,
  listOpenQuestions,
  listSessionsOf,
  latestSessionOf,
  listTurns,
  newId,
  nextTurnSeq,
  openSessionOf,
  planLessonIds,
  savePlan,
  setLessonStatus,
  turnsCost,
  updateOpenQuestion,
  updateSession,
} from './store.ts'
import { type LessonView, lessonView } from './syllabus.ts'

type LessonPlan = tutor.LessonPlan
type LessonMeta = tutor.LessonMeta & { source?: GradeSource }
type SyllabusLesson = tutor.SyllabusLesson

/* ============================== 状态 ============================== */

export interface CheckState {
  /** C1、C2… */
  id: string
  segmentKey: string
  family: math.VariantFamilyId | ''
  anchor?: 'original' | 'variant'
  seed: number
  /** 作答记在哪个考点上；找不到考点时为 null（只核对、不记作答） */
  pointId: string | null
  /** 附在哪一轮老师回复后面 */
  turnSeq: number
  answers: number
  /** 最近一次核对的结果 */
  correct?: boolean
  step?: number
  voided?: boolean
}

export interface SessionState {
  version: 1 | 2
  anchor?: LessonAnchor
  lessonGoal?: string
  scripts?: Record<string, tutor.LessonScript>
  /** 只在服务端保存，课堂检查题不能用公开例题的参数重建。 */
  questionSalt?: string
  pace?: LessonPace
  /** 这节课第几次开课（从 1 开始），例题按课次复现，检查题另用私有随机值。 */
  ordinal: number
  plan: LessonPlan
  recap: tutor.Recap
  memories: tutor.SelectedMemory[]
  examples: { segmentKey: string; family: math.VariantFamilyId; seed: number }[]
  excerpts: tutor.Excerpt[]
  /** 稳定的课程上下文（第一条用户消息的前半段），整节课不变 */
  context: string
  checks: CheckState[]
  end: boolean
  planCostYuan: number
  finishCostYuan: number
  finish?: FinishWritten
  /** 开课前这节课的状态（一轮都没上就下课时恢复成它）；旧会话没有 */
  statusBefore?: tutor.LessonStatus
  /** 每段末尾的检查（段 key → 状态）。旧会话没有：下课时照旧按段落指针算 */
  gates?: Record<string, SegGate>
  /** 这节课完整的段（接着上次时 plan 只剩这次要讲的段，算上完没有要用全部的） */
  fullKeys?: string[]
  priorPractice?: Record<string, { wrong: number; streak: number }>
  /** 接着上次没上完的课：上次答过的段、上次跳过的段 */
  resume?: { done: string[]; skipped: string[] }
}

export interface CheckResult {
  source?: GradeSource
  checkId: string
  correct: boolean
  /** 程序读出来的学生答案（规整后） */
  normalized: string
  /** 保留旧协议的字段；新课堂不从核对结果下发答案。 */
  expected: string
  voided?: boolean
  reason?: string
  parts?: math.CheckedPart[]
}

export interface StudentTurnData {
  /** 当时发给模型的那条消息（拼历史用，不下发给前端） */
  prompt: string
  submissionId?: string
  requestHash?: string
  receivedState?: ReturnType<typeof receiptState>
  replayRequests?: { id: string; hash: string }[]
  submissionFor?: string
  receipt?: Receipt
  voidFor?: string
  segment: number
  check?: CheckResult
}

export interface CheckCard {
  checkId: string
  anchor?: 'original' | 'variant'
  step?: { index: number; total: number }
  inputKind?: string
  family: math.VariantFamilyId
  label: string
  seed: number
  /** 题干（Markdown + LaTeX，代码生成） */
  stem: string
  segmentKey: string
  pointId: string | null
  /** 作答时 questionId 记成这个 */
  questionId: string
}

export interface TutorTurnData {
  judgeSource?: GradeSource
  verified?: VerifiedSpan[]
  meta: LessonMeta
  /** 模型原样输出的 META 行（拼历史用，不下发） */
  metaLine: string | null
  metaOk: boolean
  metaError?: string
  /** 这一轮之后的段落指针 */
  segment: number
  check?: CheckCard
  remembered?: { id: string; kind: tutor.MemoryFactKind; text: string }
  openQuestion?: { id: string; text: string }
  lessonQuestionId?: string
  /** 这一轮出的是哪一段的检查题（模型在正文里出的题；卡片看 check.segmentKey） */
  gateFor?: string
  stats: { firstTokenMs: number | null; ms: number; cached: boolean; promptTokens: number; completionTokens: number; cachedPromptTokens: number }
}

type Session = SessionRow<SessionState>

const locks = new WeakMap<AppContext, Locks>()
const locksOf = (ctx: AppContext) => {
  let l = locks.get(ctx)
  if (!l) locks.set(ctx, (l = new Locks()))
  return l
}

const FAMILY_LABEL = (f: math.VariantFamilyId) => math.variantFamily(f)?.label ?? f

function reviewText(check: CheckState, state: SessionState) {
  const ex = checkExample(check, state)
  return ex ? math.exampleStepsText(ex) : state.anchor?.reference ?? ''
}

/* ============================== 分段计划 ============================== */

type PlanResult = { plan: LessonPlan; costYuan: number; created: boolean }

const planFlights = new WeakMap<AppContext, Map<string, Promise<PlanResult>>>()
const flightsOf = (ctx: AppContext) => {
  let m = planFlights.get(ctx)
  if (!m) planFlights.set(ctx, (m = new Map()))
  return m
}

/**
 * 这节课的分段计划：有就用，没有就生成一次（JSON 调用）并存起来。返回计划和这次花的钱。
 * 同一节课同时只生成一次：下课后预取下一节时学生马上点开那节课，开课会等预取的结果，不会再调一次模型。
 */
export async function ensurePlan(ctx: AppContext, lc: LessonCtx, lesson: SyllabusLesson): Promise<PlanResult> {
  const existing = getPlan(ctx.db, lc.course.id, lesson.id)
  if (existing) return { plan: existing, costYuan: 0, created: false }
  const key = `${lc.course.id}\u0000${lesson.id}`
  const flights = flightsOf(ctx)
  const cur = flights.get(key)
  if (cur) {
    const r = await cur
    return { plan: r.plan, costYuan: 0, created: false }
  }
  const p = generatePlan(ctx, lc, lesson)
  flights.set(key, p)
  try {
    return await p
  } finally {
    flights.delete(key)
  }
}

async function generatePlan(ctx: AppContext, lc: LessonCtx, lesson: SyllabusLesson): Promise<PlanResult> {
  const llm = jsonLlm(ctx, lc.course.id)
  const stemsOf = (pid: string) => pastQuestionExcerpts(lc, [pid], 3).map((x) => x.text)
  const input: tutor.PlanInput = {
    courseName: lc.course.name,
    base: lc.course.base,
    lesson,
    points: lesson.pointIds
      .map((id) => lc.points.get(id))
      .filter((p) => !!p)
      .map((p) => ({ id: p!.id, name: p!.name, aliases: p!.aliases, stems: stemsOf(p!.id) })),
    prereqTitles: lesson.prereqs.map((id) => lc.byId.get(id)?.title).filter((t): t is string => !!t),
    before: lc.lessons.filter((l) => l.no < lesson.no).slice(-8).map((l) => ({ no: l.no, title: l.title, goal: l.goal })),
    after: lc.lessons.filter((l) => l.no > lesson.no).slice(0, 5).map((l) => ({ no: l.no, title: l.title })),
  }
  const { user, pointRefs } = tutor.buildPlanUser(input)
  const r = await withModel(() => llm.chatJson({
    step: tutor.PLAN_STEP,
    promptVersion: tutor.PLAN_VERSION,
    system: tutor.PLAN_SYSTEM,
    user,
    validate: tutor.makePlanValidator(input, pointRefs),
    temperature: 0.3,
    maxTokens: 3000,
  }), ctx)
  const plan = tutor.toLessonPlan(lesson.id, r.data)
  savePlan(ctx.db, lc.course.id, lesson.id, plan, 'model', ctx.now().toISOString())
  return { plan, costYuan: r.costYuan, created: true }
}

/* ============================== 开课 ============================== */

export interface OpenResult {
  payload: SessionPayload
  created: boolean
}

/**
 * 开课：一节课同时只有一个进行中的会话。有就接着上（restart 时旧的置 abandoned，新开一个）。
 * 新开：需要时生成分段计划 → 取记忆 → 开场回顾 → 例题 seed → 拼稳定的课程上下文。不调用对话模型。
 */
export async function openSession(ctx: AppContext, courseId: string, lessonId: string, opts: { restart?: boolean } = {}): Promise<OpenResult> {
  const course = getCourse(ctx.db, courseId)
  if (!course) throw new ApiError(404, '课程不存在')
  const lc = loadLessonCtx(ctx, course)
  const lesson = lessonOr404(lc, lessonId)
  const existing = openSessionOf<SessionState>(ctx.db, courseId, lessonId)
  if (existing && !opts.restart) {
    // 接着上：上次没找完、失败超过 10 分钟或者计划变了的会重找，找过的直接跳过
    queueSessionClips(ctx, courseId, lessonId, existing.state.recap)
    return { payload: sessionPayload(ctx, existing.id), created: false }
  }
  if (existing && locksOf(ctx).has(existing.id)) throw new ApiError(409, '这节课正在回复，等这一轮结束再重新开始')

  const key = `open:${courseId}:${lessonId}`
  const release = locksOf(ctx).acquire(key, '正在开课，稍等一下')
  try {
    const { plan: fullPlan, costYuan } = await ensurePlan(ctx, lc, lesson)
    const now = ctx.now().toISOString()
    // 没上完的课（不是重新上）：只讲还没答过的段，上次跳过的在前（按段的顺序，跳过的一定在没讲到的前面）
    const fullKeys = fullPlan.segments.map((x) => x.key)
    // 只认和这份分段计划同一段的结果（课程表重排、分段计划重新生成后，旧计划的 s1 不算新计划的 s1）
    const cov = !opts.restart && lc.status(lessonId) === 'doing' ? lessonCoverage(ctx.db, courseId, lessonId, fullPlan) : new Map<string, SegResult>()
    const remaining = fullPlan.segments.filter((x) => cov.get(x.key) !== 'answered')
    const resume = cov.size > 0 && remaining.length > 0
      ? { done: fullKeys.filter((k) => cov.get(k) === 'answered'), skipped: remaining.filter((x) => ['failed', 'skipped'].includes(cov.get(x.key) ?? '')).map((x) => x.key) }
      : undefined
    const plan: LessonPlan = resume ? { ...fullPlan, segments: remaining } : fullPlan
    const papers = uploadedPapers(ctx.db, courseId, lc.view)
    const previous = papers.length ? latestSessionOf<SessionState>(ctx.db, courseId, lessonId)?.state.anchor : undefined
    const anchor = selectAnchor(papers, lc.view, lesson.pointIds, previous?.questionId)
    const keywords = lessonKeywords(lc, lesson, plan)
    const memories = pickMemories(ctx, lc, { lesson, pointIds: lesson.pointIds, keywords }).filter(m => !anchor || !anchorLeak(anchor, m.text))
    const recap = tutor.buildRecap({ lesson, lessons: lc.lessons, status: lc.status, problem: recapProblem(ctx, lc) })
    if (anchor) for (const item of recap.items) {
      if (item.note && anchorLeak(anchor, item.note)) delete item.note
    }
    const ordinal = countSessions(ctx.db, courseId, lessonId) + 1
    const published = publicMark(course)
    if (published) await importPublicCourse(ctx, published.id, { base: course.base })
    const scripts = lessonScripts(ctx.db, courseId, lesson, plan)
    if (anchor) for (const [key, script] of Object.entries(scripts)) {
      const ex = script.program && math.exampleSteps(script.program.family, script.program.seed)
      if (anchorLeak(anchor, tutor.scriptText(script)) || ex && anchorLeak(anchor, math.exampleStepsText(ex))) delete scripts[key]
    }
    const examples = plan.segments.flatMap(s => {
      const script = scripts[s.key]
      const program = script ? script.program : s.family && { family: s.family, seed: seedFor(courseId, lessonId, ordinal, s.key, 'example') }
      if (!program) return []
      if (!anchor) return [{ segmentKey: s.key, ...program }]
      // 例题可以公开查解。选种子时就避开原卷的数据和核算结果。
      for (let n = 0; n < 32; n++) {
        const seed = n ? seedFor(courseId, lessonId, ordinal, s.key, 'example', n) : program.seed
        const ex = math.exampleSteps(program.family, seed)
        if (!anchorLeak(anchor, math.exampleStepsText(ex))) return [{ segmentKey: s.key, family: program.family, seed }]
      }
      return []
    })
    const excerpts: tutor.Excerpt[] = [
      ...pastQuestionExcerpts(lc, lesson.pointIds, 3).filter(x => x.questionId !== anchor?.questionId).map((x) => {
        // 认得出的往年题：程序从题干算出中间结果和答案，讲到时数字以它为准
        const ex = math.stemSteps(x.text)
        return { source: x.source, text: x.text, ...(ex ? { computed: math.exampleFactsText(ex) } : {}) }
      }),
      ...slideSnippets(ctx, courseId, keywords, 2),
    ].filter(x => !anchor || !anchorLeak(anchor, x.text + ('computed' in x ? x.computed : '')))
      .map((x, i) => ({ ref: `S${i + 1}`, ...x }))
    const context = tutor.buildLessonContext({
      courseName: course.name,
      base: course.base,
      lesson,
      points: lesson.pointIds
        .map((id) => lc.points.get(id))
        .filter((p) => !!p)
        .map((p) => ({ id: p!.id, name: p!.name, tier: p!.tier, papersHit: p!.stats.papersHit, papersTotal: p!.stats.papersTotal, avgScore: p!.stats.avgScorePerPaper })),
      plan,
      recap,
      memories,
      lessonNo: (id) => lc.byId.get(id)?.no,
      scripts, ...(anchor ? { anchor: { stem: anchor.stem, byReference: anchor.byReference, avoid: [anchor.reference, ...anchor.facts.map(f => f.name + ' = ' + f.value)].join('\n') } } : {}),
      examples: examples.map((e) => ({ segmentKey: e.segmentKey, text: math.exampleStepsText(math.exampleSteps(e.family, e.seed)) })),
      excerpts,
      basis: lc.view.basis,
      ...(resume
        ? { resume: { done: resume.done.map((k) => ({ key: k, title: fullPlan.segments.find((x) => x.key === k)?.title ?? k })), skipped: resume.skipped } }
        : {}),
    })
    const state: SessionState = {
      version: 2, lessonGoal: lesson.goal, scripts, questionSalt: randomUUID(), pace: lessonPace(ctx, lc), ordinal, plan, recap, memories, examples, excerpts, context, checks: [], end: false, planCostYuan: costYuan, finishCostYuan: 0,
      statusBefore: lc.status(lessonId), ...(anchor ? { anchor } : {}),
      gates: Object.fromEntries(plan.segments.map(seg => [seg.key, teachingGate()])), priorPractice: pendingPractice(ctx.db, courseId, lessonId, plan),
      fullKeys,
      ...(resume ? { resume } : {}),
    }
    const session: Session = {
      id: newId('ses_'), courseId, lessonId, status: 'open', segment: 0, state, startedAt: now, finishedAt: null,
    }
    tx(ctx.db, () => {
      abandonOpenSessions(ctx.db, courseId, lessonId, now)
      insertSession(ctx.db, session)
      if (lc.status(lessonId) === 'todo' || lc.status(lessonId) === 'skip') setLessonStatus(ctx.db, courseId, lessonId, 'doing', now)
    })
    // 分段计划有了：后台按它给各段找片段（不阻塞开课，B 站出错只记在片段状态里）；再给有问题的前置课找「回看片段」
    queueSessionClips(ctx, courseId, lessonId, recap)
    return { payload: sessionPayload(ctx, session.id), created: true }
  } finally {
    release()
  }
}

/* ============================== 会话全貌 ============================== */

export interface TurnView {
  verified?: VerifiedSpan[]
  seq: number
  role: 'student' | 'tutor'
  action: string | null
  text: string
  createdAt: string
  costYuan: number
  /** 学生 check 轮：核对结果 */
  check?: CheckResult
  /** 老师轮 */
  voidedCheckId?: string
  meta?: LessonMeta
  segment?: number
  /** 老师轮后面附的检查题卡片（answered / correct 是现在的状态） */
  checkCard?: CheckCard & { answered: boolean; correct?: boolean }
  remembered?: { id: string; kind: tutor.MemoryFactKind; text: string }
  openQuestion?: { id: string; text: string }
  /** 老师轮：这一轮在正文里出的是哪一段的检查题 */
  gateFor?: string
}

/** 当前段的检查：none 还没出；open 出了、等学生答；answered 答过；skipped 跳过了 */
export interface GateView {
  segmentKey: string
  inputKind?: LessonAnchor['answer']['type']
  status: 'none' | 'open' | 'answered' | 'skipped'
  phase: SegGate['status']
  stem?: string
  step?: { index: number; total: number }
  hints?: number
  stubborn?: boolean
  kind?: SegGate['kind']
  checkId?: string
  wrong?: number
  streak?: number
  required?: number
  retry?: boolean
}

export interface SessionPayload {
  anchor?: OpeningQuestion
  session: {
    id: string
    courseId: string
    lessonId: string
    status: string
    segment: number
    segmentKey: string | null
    end: boolean
    costYuan: number
    startedAt: string
    finishedAt: string | null
    /** 当前段的检查（旧会话为 null：不要求检查） */
    gate: GateView | null
    /** 整节课的进度（各段的检查结果，含以前的会话）；旧会话为 null */
    progress: LessonProgress | null
    /** 接着上次没上完的课：上次答过几段、跳过了几段 */
    resumed?: { done: number; skipped: number }
  }
  lesson: LessonView
  plan: LessonPlan
  recap: tutor.Recap
  memories: { ref: string; id: string; kind: string; text: string; lessonId?: string; lessonNo?: number }[]
  /** steps 段的程序例题（母题 + seed；同一 seed 用 GET /api/math/variants/:family?seed= 能取到题目） */
  examples: { segmentKey: string; family: string; seed: number }[]
  /** 有审定稿的段 key（公共课讲解稿，事先核对过） */
  scripted?: string[]
  /** 资料编号（老师回复 META.cites 里的 S1、S2…）对应的出处，只带出处、不带原文；旧会话也有（开课时就存了） */
  excerpts: { ref: string; source: string }[]
  turns: TurnView[]
  finish?: FinishWritten
}

function sessionOr404(ctx: AppContext, sid: string): Session {
  const s = getSession<SessionState>(ctx.db, sid)
  if (!s) throw new ApiError(404, '这次上课不存在')
  if (s.state.gates || s.status === 'open') {
    const previous = s.state.gates ?? {}
    s.state.gates = Object.fromEntries(s.state.plan.segments.map(seg => [seg.key, previous[seg.key] ? readGate(previous[seg.key]) : teachingGate()]))
  }
  return s
}

export function sessionCost(ctx: AppContext, s: Session): number {
  return round4(turnsCost(ctx.db, s.id) + (s.state.planCostYuan ?? 0) + (s.state.finishCostYuan ?? 0))
}

const round4 = (x: number) => Math.round(x * 10000) / 10000

export function turnView(t: TurnRow<StudentTurnData | TutorTurnData>, checks: CheckState[], previous?: StudentTurnData): TurnView {
  const v: TurnView = { seq: t.seq, role: t.role, action: t.action, text: t.text, createdAt: t.createdAt, costYuan: round4(t.costYuan) }
  if (t.role === 'student') {
    const d = t.data as StudentTurnData
    if (d.check) {
      const source = d.check.source ?? (checks.some(c => c.id === d.check!.checkId) ? 'program' : undefined)
      v.check = { ...d.check, ...(source ? { source } : {}), expected: '' }
    }
    if (d.voidFor) v.voidedCheckId = d.voidFor
  } else {
    const d = t.data as TutorTurnData
    v.verified = d.verified ?? []
    v.meta = d.meta
    if (d.meta?.judge) {
      const source = d.judgeSource ?? (previous?.check ? previous.check.source ?? (checks.some(c => c.id === previous.check!.checkId) ? 'program' : undefined) : 'tutor')
      if (source) v.meta = { ...d.meta, source }
    }
    v.segment = d.segment
    if (d.check) {
      const st = checks.find((c) => c.id === d.check!.checkId)
      const { checkId, family, label, stem, segmentKey, pointId, step, inputKind, anchor } = d.check
      // 保留旧课程包的整数字段。-1 在换数题有效范围外，题号只在本课堂有效。
      v.checkCard = { checkId, seed: -1, questionId: checkId, family, label, stem, segmentKey, pointId, ...(step ? { step } : {}), ...(inputKind ? { inputKind } : {}), ...(anchor ? { anchor } : {}), answered: !!st && (st.answers > 0 || !!st.voided), ...(st?.correct !== undefined ? { correct: st.correct } : {}) }
    }
    if (d.remembered) v.remembered = d.remembered
    if (d.openQuestion) v.openQuestion = d.openQuestion
    if (d.gateFor) v.gateFor = d.gateFor
  }
  return v
}

/** 当前段的检查状态 */
export function gateView(state: SessionState, segment: number, ctx?: AppContext, courseId?: string): GateView | null {
  if (!state.gates) return null
  const segs = state.plan.segments
  const seg = segs[Math.min(Math.max(0, segment), Math.max(0, segs.length - 1))]
  if (!seg) return null
  const g = state.gates[seg.key]
  const phase = g?.status ?? 'teaching'
  const status = phase === 'passed' ? 'answered' : phase === 'deferred' ? 'skipped' : phase === 'teaching' ? 'none' : 'open'
  const original = g?.kind === 'chat' && state.anchor && state.checks.find(c => c.id === g.checkId)?.anchor === 'original' ? state.anchor : undefined
  return {
    segmentKey: seg.key, phase, status,
    ...(g && status === 'open' ? { kind: g.kind, checkId: g.checkId, stem: g.stem, hints: g.hints ?? 0,
      ...(original ? { inputKind: original.answer.type } : {}),
      retry: !!g.itemWrong, wrong: g.wrong ?? 0, streak: g.streak ?? 0, required: g.required ?? 1,
      stubborn: (g.wrong ?? 0) >= 3 || !!(ctx && courseId && g.pointId && (getState(ctx.db, courseId, g.pointId)?.lessonWrong ?? 0) >= 3), ...(g.path ? { step: { index: g.path.index + 1, total: g.path.items.length } } : {}),
    } : {}),
  }
}

/** 整节课的进度：以前的会话 + 这次的检查结果 */
function progressView(ctx: AppContext, s: Session): LessonProgress | null {
  if (!s.state.gates) return null
  const plan = getPlan(ctx.db, s.courseId, s.lessonId) ?? s.state.plan
  return progressOf(plan, mergeGatesUpTo(ctx, s)) ?? { total: plan.segments.length, answered: 0, skipped: 0 }
}

/**
 * 这节课到这个会话为止的检查结果（之后才开的会话不算，例如看以前那次上课的下课卡片时）。
 * 只认和当前分段计划同一段的（见 progress.ts）；分段计划被删了（课程表刚重排）就按这次会话自己的段算。
 */
function mergeGatesUpTo(ctx: AppContext, s: Session): Map<string, SegResult> {
  const plan = getPlan(ctx.db, s.courseId, s.lessonId) ?? s.state.plan
  const sessions = listSessionsOf<SessionState>(ctx.db, s.courseId, s.lessonId)
  return mergeGates(sessions.slice(0, sessions.findIndex(x => x.id === s.id) + 1), plan)
}

export function sessionPayload(ctx: AppContext, sid: string): SessionPayload {
  const s = sessionOr404(ctx, sid)
  const course = getCourse(ctx.db, s.courseId)
  if (!course) throw new ApiError(404, '课程不存在')
  const lc = loadLessonCtx(ctx, course)
  const lesson = lc.byId.get(s.lessonId)
  const lv: LessonView = lesson
    ? lessonView(ctx, lc, lesson, planLessonIds(ctx.db, course.id))
    : { id: s.lessonId, no: 0, title: '（已不在课程表里）', kind: 'exam', pointIds: [], points: [], prereqs: [], goal: '', keywords: [], status: 'todo', skippable: false, hasPlan: true, minutes: 0, progress: null }
  const turns = listTurns<StudentTurnData | TutorTurnData>(ctx.db, s.id)
  const segs = s.state.plan.segments
  return {
    session: {
      id: s.id,
      courseId: s.courseId,
      lessonId: s.lessonId,
      status: s.status,
      segment: s.segment,
      segmentKey: segs[s.segment]?.key ?? null,
      end: s.state.end,
      costYuan: sessionCost(ctx, s),
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      gate: gateView(s.state, s.segment, ctx, s.courseId),
      progress: progressView(ctx, s),
      ...(s.state.resume ? { resumed: { done: s.state.resume.done.length, skipped: s.state.resume.skipped.length } } : {}),
    },
    lesson: lv,
    ...(s.state.anchor ? { anchor: openingQuestion(s.state.anchor) } : {}),
    plan: s.state.plan,
    recap: withRecapClips(ctx, lc, s.state.recap),
    memories: s.state.memories.map((m) => ({
      ref: m.ref,
      id: m.id,
      kind: m.kind,
      text: m.text,
      ...(m.lessonId ? { lessonId: m.lessonId } : {}),
      ...(m.lessonId && lc.byId.get(m.lessonId) ? { lessonNo: lc.byId.get(m.lessonId)!.no } : {}),
    })),
    // 评分要点可能被换一种说法讲出来。这类讲例只通过核对后的老师正文公开。
    examples: s.state.anchor?.rubric ? [] : s.state.examples,
    // 有审定稿（公共课讲解稿，事先核对过）的段
    scripted: Object.keys(s.state.scripts ?? {}),
    excerpts: (s.state.excerpts ?? []).map(({ ref, source }) => ({ ref, source })),
    turns: turns.map((t, i) => turnView(t, s.state.checks, turns[i - 1]?.data as StudentTurnData | undefined)),
    ...(s.state.finish ? { finish: finishView(ctx, s.courseId, s.state.finish) } : {}),
  }
}

/** 下课卡片按现在的记忆显示：学生在记忆里改过的显示改后的，删掉的不再显示（下课时的快照在会话状态里） */
function finishView(ctx: AppContext, courseId: string, f: FinishWritten): FinishWritten {
  const log = f.log ? getLessonLog(ctx.db, courseId, f.log.id) : undefined
  return {
    ...f,
    log: log ? logOut(log) : null,
    facts: f.facts.flatMap((x) => {
      const r = getFact(ctx.db, courseId, x.id)
      return r ? [factOut(r)] : []
    }),
    questions: f.questions.flatMap((x) => {
      const r = getOpenQuestion(ctx.db, courseId, x.id)
      return r ? [qOut(r)] : []
    }),
  }
}

/* ============================== 每一轮 ============================== */

export interface TurnBody {
  submissionId?: string
  action: tutor.StudentAction
  text?: string
  checkId?: string
  answer?: string
  confidence?: 'sure' | 'maybe' | 'guess'
  seconds?: number
}

export interface TurnPrep {
  session: Session
  body: TurnBody
  requestHash?: string
  brief?: boolean
  replay?: number
  release: () => void
}

/** 没有提交编号的旧客户端继续按题号和规范化内容找回执。 */
function submission(body: TurnBody) {
  return (body.action === 'check' ? body.answer : body.action === 'answer' ? body.text : '')?.trim().normalize('NFKC') ?? ''
}

export function prepareTurn(ctx: AppContext, sid: string, body: TurnBody): TurnPrep {
  const req = tryGetContext()?.req
  const submissionId = body.submissionId ?? req?.header('Idempotency-Key')
  if (submissionId !== undefined && !/^[a-zA-Z0-9_-]{1,80}$/.test(submissionId)) throw new ApiError(400, '提交编号无效')
  body = { ...body, submissionId }
  const requestHash = submissionId && createHash('sha256').update(JSON.stringify([
    body.action, body.checkId, body.text, body.answer, body.seconds, body.confidence,
  ])).digest('hex')
  const s = sessionOr404(ctx, sid)
  if (['answer', 'ask'].includes(body.action) && !body.text?.trim()) throw new ApiError(400, '要写点内容')
  if (body.action === 'check' && (!body.checkId || !body.answer?.trim())) throw new ApiError(400, '请填写当前检查题的答案')
  const turns = listTurns<StudentTurnData | TutorTurnData>(ctx.db, sid)
  const current = s.state.gates?.[s.state.plan.segments[s.segment]?.key]
  const id = body.checkId ?? current?.checkId
  const input = submission(body)
  const intent = submissionId && Object.values(s.state.gates ?? {}).find(g => g.deferredSubmission?.id === submissionId)?.deferredSubmission
  if (intent && intent.hash !== requestHash) throw new ApiError(409, '提交编号已用于另一条回答')
  const previous = turns.findLast(t => {
    if (t.role !== 'student') return false
    const d = t.data as StudentTurnData
    if (submissionId) return d.submissionId === submissionId || !!d.replayRequests?.some(r => r.id === submissionId)
    if (d.submissionId) return false
    return !!input && !!id && d.submissionFor === id && t.text.trim().normalize('NFKC') === input ||
      !!body.checkId && d.voidFor === body.checkId && body.action === 'ask' && body.text === '这题有问题'
  }) ?? (intent ? turns.find((t, i) => {
    const after = turns[i + 1]?.data as TutorTurnData | undefined
    return t.role === 'student' && t.seq >= intent.seq && (after?.meta?.advance || after?.meta?.end) &&
      s.state.gates?.[s.state.plan.segments[t.data.segment]?.key]?.deferredSubmission?.id === submissionId
  }) : undefined)
  // 老客户端的口答不带题号。紧跟换题的相同内容可能是网络重发，要求先取当前题号。
  const last = turns.at(-2)
  if (previous && submissionId && !intent) {
    const d = previous.data as StudentTurnData
    const hash = d.submissionId === submissionId ? d.requestHash : d.replayRequests?.find(r => r.id === submissionId)?.hash
    if (hash !== requestHash) throw new ApiError(409, '提交编号已用于另一条回答')
  }
  if (!previous && s.status !== 'open') throw new ApiError(409, '这节课已经结束了')
  if (!submissionId && !previous && !body.checkId && input && last?.role === 'student' && (last.data as StudentTurnData).submissionFor &&
    (last.data as StudentTurnData).submissionFor !== id && last.text.trim().normalize('NFKC') === input) {
    throw new ApiError(409, '题目已经换了，请在当前题目再提交')
  }
  if (!previous) {
    if (body.checkId && body.checkId !== current?.checkId) throw new ApiError(409, '题目已经换了，请回答当前这道题')
    if (s.state.end) throw new ApiError(409, '这节课已经可以下课了')
    if (body.action === 'start' && turns.length) throw new ApiError(409, '已经开始上课了')
    if (body.action !== 'start' && !turns.length) throw new ApiError(400, '请先开始上课')
    if (body.action === 'check' && (!current || !awaiting(current))) throw new ApiError(409, '这道题已经核对过了')
    if (body.action !== 'skip') streamLlm(ctx)
  }
  const release = locksOf(ctx).acquire(s.id, '上一轮还没结束')
  return { session: s, body, requestHash, brief: req?.header('Prefer') === 'return=minimal', release, replay: previous?.seq }
}

const ACTION_TEXT: Partial<Record<tutor.StudentAction, string>> = {
  start: '开始上课', next: '下一段', rephrase: '没听懂，换个讲法', hint: '提示一下', skip: '先往下（记成没掌握）',
}
export const GATE_CARD_TEXT = '自己试试下面这道题。'
interface Rejection { seq: number; action: string; count: number; detail: string; length: boolean; separate: boolean }
const badReplyAt = new WeakMap<AppContext, Map<string, Rejection>>()

/** 只交了一个错误数字，能判断结果有误，无法据此判断学生用了哪种方法。 */
function studentEvidence(text: string, check?: CheckResult) {
  return check && !check.correct && /^[-+−]?\d+(?:[./]\d+)?$/.test(text.trim())
    ? '学生只提交了一个数值，核对未通过，没有给出计算过程。' : text
}

function receiptState(ctx: AppContext, s: Session) {
  return { segment: s.segment, segmentKey: s.state.plan.segments[s.segment]?.key, end: s.state.end,
    costYuan: sessionCost(ctx, s), gate: gateView(s.state, s.segment, ctx, s.courseId), progress: progressView(ctx, s) }
}

function publicDone(ctx: AppContext, s: Session, student: TurnRow<StudentTurnData>, teacher: TurnRow<TutorTurnData>) {
  const saved = student.data.receivedState
  const submitted = turnView(student, s.state.checks)
  if (saved && submitted.check) delete submitted.check.voided
  return {
    student: submitted, turn: turnView(teacher, saved ? [] : s.state.checks, student.data),
    session: saved ?? receiptState(ctx, s),
    metaOk: teacher.data.metaOk, firstTokenMs: teacher.data.stats.firstTokenMs, cached: teacher.data.stats.cached,
  }
}

/** 模型学习本段和说明反馈。题号、核对、步骤顺序和段落指针都由同一事务维护。 */
export async function runTurn(ctx: AppContext, prep: TurnPrep, emit: Emit, signal: AbortSignal, anchorRetry = 0, rejectedCost = 0,
  priorReview?: Awaited<ReturnType<typeof reviewReference>>): Promise<void> {
  const { db } = ctx
  const s = sessionOr404(ctx, prep.session.id)
  const state = s.state
  const gates = state.gates!
  const turns = listTurns<StudentTurnData | TutorTurnData>(db, s.id)
  const { body } = prep
  const current = state.plan.segments[s.segment]
  if (!current) throw new ApiError(409, '这节课没有可讲的段落')
  const old = gates[current.key]
  const pending = awaiting(old)
  const utterance = (body.action === 'check' ? body.answer : body.text)?.trim() ?? ''
  const explicitMove = /^(?:下一段|先往下(?:（记成没掌握）)?)[。！!]?$/u.test(utterance)
  const skip = old.status !== 'passed' && (body.action === 'skip' || pending && explicitMove && body.action !== 'check')
  const move = skip || (old.status === 'passed' || old.status === 'deferred') && (['next', 'skip'].includes(body.action) || explicitMove)
  let replay = prep.replay
  if (!replay && body.action === 'next' && pending && !skip && old.checkId) replay = turns.at(-2)?.seq
  if (replay) {
    const st = turns.find(t => t.seq === replay) as TurnRow<StudentTurnData>
    const tt = turns.find(t => t.seq === replay + 1) as TurnRow<TutorTurnData>
    const done = publicDone(ctx, s, st, tt)
    if (!prep.replay && body.submissionId && prep.requestHash) {
      const requests = [...(st.data.replayRequests ?? []), { id: body.submissionId, hash: prep.requestHash }]
      run(db, "UPDATE lesson_turns SET meta_json=json_set(meta_json,'$.replayRequests',json(?)) WHERE session_id=? AND seq=?",
        JSON.stringify(requests), s.id, replay)
    }
    await emit('student', done.student)
    await emit('done', done)
    return
  }
  const course = getCourse(db, s.courseId)
  if (!course || s.status !== 'open') throw new ApiError(409, '这次上课已经结束')
  const lc = loadLessonCtx(ctx, course)
  const lesson = lc.byId.get(s.lessonId)
  const seq = nextTurnSeq(db, s.id)
  const now = ctx.now().toISOString()
  const segs = state.plan.segments
  const last = s.segment === segs.length - 1
  // 先保存学生的决定。此时段落指针仍在原段，生成失败后 next 或原样重试均只生成新段。
  if (skip && old.status !== 'deferred') tx(db, () => {
    setLessonStatus(db, course.id, s.lessonId, 'doing', now)
    syncMastery(db, course.id, now, lc.view)
    const deferred: SegGate = { ...old, status: 'deferred', streak: 0 }
    if (body.submissionId && prep.requestHash) deferred.deferredSubmission = { id: body.submissionId, hash: prep.requestHash, seq }
    const deferredPoints = gatePoints(lc, lesson, current)
    if (last && state.anchor) deferredPoints.push(state.anchor.pointId)
    for (const pid of new Set(deferredPoints)) {
      const currentState = getState(db, course.id, pid)
      if (!currentState) continue
      const next = learner.deferLessonPoint(currentState, ctx.now(), old.wrong ?? 0)
      deferred.retestOn = next.lessonRetestOn
      saveState(db, next, now)
    }
    gates[current.key] = deferred
    updateSession(db, s.id, { state: { ...state, gates } })
  })
  const index = move && !last ? s.segment + 1 : s.segment
  const seg = segs[index]
  const anchor = state.anchor
  const finalAnchor = index === segs.length - 1 ? anchor : undefined
  const points = finalAnchor ? [finalAnchor.pointId] : gatePoints(lc, lesson, seg)
  const pace = lessonPace(ctx, lc)
  const target = pace.sprint && points.length > 0 && points.every(id => lc.points.get(id)?.tier === 'low') ? 1 : 2
  const family = finalAnchor ? finalAnchor.family : recoveryFamily(lc, seg, move ? '' : old.path?.stem ?? old.stem ?? '')
  const pointId = !move && old.pointId || (family ? pointForFamily(lc, family, points) : points[0]) || null
  const stuck = body.action === 'rephrase' || ['ask', 'answer', 'check'].includes(body.action) &&
    /^(?:我|这步|这一步|这里|这道题|还是|完全|有点|都|刚才)*(?:没听懂|没懂|不懂|没听明白|没看懂|听不懂|不太懂|不明白)/u.test(utterance)
  const voiding = pending && body.action === 'ask' && utterance === '这题有问题' && body.checkId === old.checkId
  const st = state.checks.find(c => c.id === old.checkId)
  const legacyQuiz = pending && (!old.checkId || old.kind === 'chat' && !old.answers?.length && !st)
  const grading = pending && !skip && !stuck && !legacyQuiz && (body.action === 'check' || body.action === 'answer')
  if (grading && (!pointId || !lc.points.has(pointId))) throw new ApiError(409, '这道题关联的考点已失效，请从课程表重新选课。')
  const input = body.action === 'check' ? body.answer!.trim() : utterance
  const review = grading && st?.anchor === 'original' && !old.path && anchor?.rubric ?
    priorReview ?? await reviewReference(ctx, course, anchor, input, 'grade') : undefined
  const check: CheckResult | undefined = review ? { checkId: old.checkId!, correct: review.correct, source: 'tutor', normalized: input, expected: '' } :
    grading ? checkQuestion(old, state, input) : undefined
  const novel = grading && unseenQuestion(db, s.courseId, s.id, old, st)
  const grade = check ? gateGrade(old, check.correct, target, novel) : undefined
  const helping = pending && !voiding && !skip && (stuck || body.action === 'hint' || body.action === 'ask')
  const prior = state.priorPractice?.[seg.key]
  let progress: SegGate = grade?.gate ?? { ...gates[seg.key] }
  if (progress.status === 'teaching' && prior) progress = { ...progress, ...prior, status: 'remedy', required: target }
  if (helping) progress = { ...progress, status: 'remedy', required: target, hints: (progress.hints ?? 0) + 1, streak: 0 }
  if (voiding) {
    const before = old.beforeItem ?? { wrong: 0, streak: 0, required: 1 }
    progress = { ...teachingGate(), ...before, status: before.wrong || before.required > 1 || old.path ? 'remedy' : 'waiting' }
  }

  const ready = !move && old.status === 'teaching' && old.explained && body.action === 'next'
  const retryMap = badReplyAt.get(ctx) ?? new Map<string, Rejection>()
  badReplyAt.set(ctx, retryMap)
  const rejected = retryMap.get(s.id)
  const retrying = rejected?.seq === seq && rejected.action === body.action
  const entering = !move && old.status === 'teaching' || move && !last
  const lectureOnly = entering && !ready && (seg.kind === 'memorize' && (prep.brief || !!body.submissionId) || old.explained && !move ||
    !family && retrying && rejected.separate)
  const passedOrSkipped = move && last || grade?.feedback === 'pass' && last
  const splitting = pending && !move && !old.path && (stuck || grade?.feedback === 'solution' || grade?.feedback === 'prerequisite')
  const needWhole = !lectureOnly && !passedOrSkipped && !splitting && (entering || legacyQuiz || grade?.feedback === 'practice' || voiding && !old.path)
  let root = st?.family && st.anchor !== 'original' ? { family: st.family, seed: st.seed, stem: old.path?.stem ?? old.stem! } : undefined
  // 原题的完整算式会一起公开。补练复用解题步骤，换一组条件让学生自己算。
  if (splitting && root && grade && ['solution', 'prerequisite'].includes(grade.feedback)) root = drawQuestion(s, root.family)
  if (splitting && st?.anchor === 'original' && family && grade) root = drawQuestion(s, family)
  if (splitting && !root && family && !old.stem) root = drawQuestion(s, family)
  let path: StepPath | undefined
  if (splitting) {
    const original = !root && st?.anchor === 'original' ? anchor : undefined
    const items: StepPath['items'] = root ? math.splitVariant(root.family, root.seed) : original?.family ? anchorSteps(original) : oralSteps(old.stem ?? '') ?? []
    const prerequisite = grade?.feedback === 'prerequisite' && root && math.prerequisiteStep(root.family, root.seed)
    if (prerequisite && items.length) items.unshift(prerequisite)
    path = { stem: root?.stem ?? old.stem ?? seg.title, ...(root ? { family: root.family, seed: root.seed } : {}), ...(original && items.some(i => i.answer) ? { original: true } : {}), items, index: 0 }
    progress = { ...progress, status: 'remedy', required: target, streak: 0 }
  } else if (grade?.feedback === 'prerequisite' && old.path) {
    const pre = old.path.family && old.path.seed !== undefined ? math.prerequisiteStep(old.path.family, old.path.seed) : null
    path = { ...old.path, index: 0, items: pre ? [pre, ...old.path.items.slice(old.path.index)] : [] }
  } else if (grade?.feedback === 'step') path = { ...old.path!, index: old.path!.index + 1 }
  else if ((voiding || grade?.feedback === 'solution') && old.path) {
    if (old.path.family) {
      const replacement = drawQuestion(s, old.path.family)
      path = { ...replacement, items: math.splitVariant(replacement.family, replacement.seed), index: 0 }
    } else path = { ...old.path, items: [], index: 0 }
  }
  // 若以前的讲例已经公开过同组数据，收尾改用同母题的新数字。
  const seen = needWhole && finalAnchor && (state.examples.some(e => anchorLeak(finalAnchor, math.exampleStepsText(math.exampleSteps(e.family, e.seed)))) ||
    turns.some(t => {
      if (t.role !== 'tutor') return false
      const data = t.data as TutorTurnData
      return [t.text, data.check?.stem, data.remembered?.text, data.openQuestion?.text].some(v => v && anchorLeak(finalAnchor, v))
    }))
  const original = needWhole && finalAnchor && !state.checks.some(c => c.anchor) && !seen ? finalAnchor : undefined
  const whole = needWhole && !original && family ? drawQuestion(s, family) : undefined
  // 只有参考答案、没有换数母题的旧记录，已经讲过或作废后留待复测。
  const deferOriginal = needWhole && finalAnchor && !original && !family &&
    !state.checks.some(c => c.anchor && c.correct && c.step === undefined && !c.voided && !(voiding && c === st)) &&
    !(st?.anchor && !old.path && check?.correct)
  const close = passedOrSkipped || !!deferOriginal
  const needQuiz = needWhole && !whole && !original && !deferOriginal
  const needSteps = !!path && !path.items.length
  const relayThinking = classroomRelayThinking(ctx)
  const mode = questionMode(ctx, needQuiz || needSteps, relayThinking)
  const questionsOnly = ready || needSteps && (seg.kind === 'memorize' || retrying && rejected.separate)
  const facts = listFacts(db, s.courseId).filter(f => f.kind === 'misconception' && f.pointIds.some(id => points.includes(id))).slice(0, 3)
  const tiers = points.map(id => ({ must: '必考', key: '重点', low: '了解', none: '不考' })[lc.points.get(id)!.tier])
  const direction = [
    `${course.examAt ? '距考试' : '考试日期待定，按排程暂估还有'} ${pace.days} 天，每天可学 ${pace.budgetMin} 分钟，${pace.sprint ? '冲刺，少铺垫' : '正常'}。本段分层：${tiers.join('、') || '基础'}。本段目标「${seg.goal}」。`,
    ...(pointId && lc.points.has(pointId) ? [`本轮实际核对「${lc.points.get(pointId)!.name}」用得上的本段步骤，只考当前已讲的内容。`] : []),
    ...(entering && seg.family && segs[index + 1]?.family === seg.family ? [
      `这道讲例跨两个目标。本轮只演示「${seg.goal}」用到的部分，停在本目标。下一段「${segs[index + 1].goal}」用到的技巧和计算留到下一段。`,
    ] : []),
    ...(facts.length ? ['这个考点以往的误解：' + facts.map(f => tutor.sanitizeMaterial(f.text, 120)).join('；')] : []),
    ...(lectureOnly ? ['本轮只讲「' + seg.title + '」，说清事实和关系。学生点我会了以后才出题。本轮不要提问、不要写 quiz 或 steps。'] :
      ready ? ['学生点了我会了。只出检查题，正文只写「自己试试。」不要讲解或复述所问事实。'] :
      entering ? ['进入「' + seg.title + '」。先用简单例子讲清本段，正文最后不另提问。只留下面的一道待答题。'] : []),
    ...(grade ? [`后端已核对：${check!.correct ? '对' : '错'}。${gateDirection(grade.feedback)}`] : []),
    ...(!move && old.stem ? ['原题：' + tutor.sanitizeMaterial(old.stem, 1500)] : []),
    ...(st && grade && ['solution', 'prerequisite'].includes(grade.feedback) && !old.path ? [reviewText(st, state)] : []),
    ...(helping ? ['只解释学生卡住的当前步骤，不讲新知识，不给待答题答案，不收尾。'] : []),
    ...(voiding ? ['原题已被学生报告。直接换一道同考点、不同数字或情境的题。'] : []),
    ...(path ? ['拆原题「' + tutor.sanitizeMaterial(path.stem, 1500) + '」，一次只答一步。'] : []),
    ...(mode === 'separate' ? ['本次只讲解，练习由另一位出题老师准备。不要出题、写 quiz 或 steps。用已审定的例子说明方法，末行只写本次讲解的 META。'] : []),
    ...(needSteps && mode !== 'separate' ? ['讲清原题的方法，小题必须能独立作答。例子里已经报过结果的量，换一组条件再问。讲解里原话说过的结论（例如刚说「横着看是行」）不要直接问回去，让学生用它做一步（例如划掉第 1 行第 2 列后剩下哪几个数）。', '在 META 的 steps 中写 2 至 4 个先后衔接的小问题，每个用 {"stem":"单步题面","answers":["固定短答案"]}。数值小题还要在自己的对象内写 calculation，如 {"stem":"原有七本书，又借来两本。共有几本？","answers":["9"],"calculation":"7+2"}。从前置知识开始，每个题面给够条件。正文不写小题或它们的答案。'] : []),
    ...(needSteps && questionsOnly ? ['本轮只出小题，正文只写「每次做一步。」别重复事实或另写记忆。题干直接提问，不列包含答案的示例或备选词。'] : []),
    ...(needQuiz && mode !== 'separate' ? ['在 META 的 quiz 中只出一道同考点的新题，给足条件，只要求一个可核对的数、术语或字母。只在题面提问，正文不重复问题、答案。'] : []),
    ...((needQuiz || needSteps) && mode !== 'separate' ? ['题干不能直接写出所问答案，不列含答案的选项。计算题只收一个精确数值；每道在私有对象里用 calculation 写出代入条件的无变量算式。无法列式就换一个术语题。'] : []),
    ...(whole || original || path && !needSteps ? ['程序会附上待答题。正文不出题、不透露待答题答案。'] : []),
    ...(skip && !last ? ['上一段暂缓，明天还要自己做。只讲新段，用新的例子，不复述或解答上段的待补题。'] : []),
    ...(close && skip ? ['学生暂缓这段。只提醒明天复测，结束本节。'] : []),
    ...(grading && !check!.correct ? ['若作答清楚显示方法正确、仅算错，在 META 附 cause:"calc_slip"；概念混淆用 "concept_confusion"。证据不足不要断言学生的想法。'] : []),
  ].join('\n')
  const repair = retrying ? '\n第 ' + rejected.count + ' 次退回的原因：' + rejected.detail +
    (/calculation|算式|判据抄自/.test(rejected.detail) ? '\n改成术语题：请学生说出所用的法则或操作名称，只填一个词。单步也各问一个不同术语，题干里不出现所问的词。' : '') + '\n根据以上具体原因重新写。只留本轮要求的字段，末行写完整的 @@META 对象。' : ''
  const prompt = tutor.renderAction({ action: body.action, text: studentEvidence(input, check), plan: state.plan, segment: index, turnNo: (seq + 1) / 2,
    gateInstruction: direction + (mode === 'separate' && !rejected?.length ? '' : repair) })
  const studentTurn: TurnRow<StudentTurnData> = { seq, role: 'student', action: body.action, text: body.action === 'check' ? input : utterance || ACTION_TEXT[body.action] || '',
    createdAt: now, costYuan: 0, data: { prompt, segment: s.segment, ...(body.submissionId ? { submissionId: body.submissionId, requestHash: prep.requestHash } : {}), ...(check ? { submissionFor: old.checkId, check } : {}), ...(voiding ? { voidFor: old.checkId } : {}) } }
  const initialStudent = turnView(studentTurn, state.checks)
  delete initialStudent.check
  if (!anchorRetry) await emit('student', initialStudent)
  const historyTurns = skip ? turns.filter(t => t.data.segment !== s.segment) : turns
  const history: tutor.HistoryTurn[] = historyTurns.map(t => t.role === 'student' ? { role: 'student', content: studentEvidence(t.text, (t.data as StudentTurnData).check) } :
    { role: 'tutor', content: plotHistory(t.text), metaLine: tutor.historyMetaLine(null, (t.data as TutorTurnData).meta) })
  // 核对和拆步轮等正文与私有尾行都验完再发，即使模型漏了换行也不会把尾行流给学生。
  const localText = deferOriginal ? '这道原题留到下次独立练。' : grade?.feedback === 'pass' && prep.brief ? '这段已过关。' :
    close && skip ? '这段记为没过关，明天再练。' :
    splitting && !root && path?.items.length ? '我们用原题的条件，每次只做一步。' :
    !needQuiz && !needSteps && (voiding ? '已作废，换一道。' : grade?.feedback === 'hint' && st ? firstHint(st.family || undefined, old) : grade?.feedback === 'step' ? '这一步对了。接着做下一步。' :
    grade?.feedback === 'practice' ? '这道做对了。换一组数字，自己再算一次。' : undefined)
  const chunks: string[] = []
  // 纯讲解时没有待答题。只提前送完整的正文句子，任何疑似私有字段、围栏或提问都留到尾行校验后。
  let streamed = ''
  let sending = Promise.resolve()
  let sendError: unknown
  let streamLecture = (lectureOnly || mode === 'separate' && entering && !pending && !grade && !questionsOnly) && !skip && !pace.tradeoff && !anchor
  const splitter = plotReply(part => {
    chunks.push(part)
    if (!streamLecture) return
    const sentence = streamed ? part : part.trimStart()
    if (!/[。！]$/u.test(sentence) || /[@｛{}"`？?]|下一段|下课/u.test(sentence) ||
      withoutExtraQuestions(sentence) !== sentence.trim()) { streamLecture = false; return }
    streamed += sentence
    sending = sending.then(async () => {
      if (!sendError && !signal.aborted) await emit('delta', { text: sentence })
    }).catch(e => { sendError = e })
  })
  let received = false
  const introduction = localText ?? (mode === 'separate' && questionsOnly ? (needSteps ? '每次做一步。' : '自己试试。') : undefined)
  const lecture = introduction ? { text: introduction + '\n@@META {}', finishReason: 'stop', costYuan: 0, cached: false, ms: 0, firstTokenMs: null,
    usage: { promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0 } } :
    trackedStream(streamLlm(ctx), db, { courseId: course.id, now: ctx.now }, {
      ...(ctx.llmInfo.provider === 'openai' && { model: tutor.TEACHER_MODEL }),
      step: tutor.TURN_STEP, promptVersion: mode === 'separate' ? PROMPT_VERSIONS.lesson_explanation : tutor.TURN_VERSION, system: tutor.LESSON_SYSTEM,
      messages: tutor.buildTurnMessages(state.context, history, prompt), temperature: 0.3,
      maxTokens: (retrying && rejected.length ? 2 : 1) * (mode === 'whole' ? 6144 : 2200), signal,
      ...(relayThinking && { useDeepSeekRelayThinking: true, thinking: 'disabled' }), ...(mode === 'whole' && { thinking: 'enabled' }),
      onDelta(part) { received = true; splitter.push(part) },
    })
  const privateDraft = mode === 'separate' && (() => {
    const script = state.scripts?.[seg.key]
    const task = { goal: seg.goal, topic: seg.title, course: course.name, field: needSteps ? 'steps' : 'quiz',
      ...(path && { original: path.stem }), ...(script && { material: [script.conclusion, script.example] }),
      previous: historyTurns.filter(t => t.role === 'tutor' && t.data.segment === index).slice(-4).map(t => plotHistory(t.text)),
      ...(retrying && { attempt: rejected.count + 1, correction: rejected.detail }) }
    return trackedStream(streamLlm(ctx), db, { courseId: course.id, now: ctx.now }, {
      step: 'lesson_question', promptVersion: PROMPT_VERSIONS.lesson_question, system: questionSystem(needSteps),
      ...(relayThinking && { useDeepSeekRelayThinking: true }),
      messages: [{ role: 'user', content: JSON.stringify(task) }], thinking: 'enabled', maxTokens: retrying && rejected.length ? 12288 : 6144, signal,
    })
  })()
  // 两份请求并发。即使一方失败也等另一方结束计量，不能让私有请求悬挂到下一轮。
  const [lectureEnd, draftEnd] = await Promise.allSettled([lecture, privateDraft] as const)
  if (lectureEnd.status === 'rejected') throw lectureEnd.reason
  if (draftEnd.status === 'rejected') throw draftEnd.reason
  const result = lectureEnd.value, draft = draftEnd.value
  if (!received) splitter.push(result.text)
  const split = splitter.end()
  await sending
  if (sendError) throw sendError
  let invalidQuestion: 'quiz' | 'steps' | undefined
  let parsed = tutor.parseLessonMeta(split.metaRaw, { refs: state.memories.map(m => m.ref), cites: state.excerpts.map(e => e.ref) },
    field => { invalidQuestion = field })
  const invalid = (message: string, detail: string, separate = false): never => {
    retryMap.set(s.id, { seq, action: body.action, count: retrying ? rejected.count + 1 : 1, detail, length: result.finishReason === 'length', separate })
    throw new ApiError(502, message)
  }
  if (draft && parsed && result.finishReason === 'stop' && !invalidQuestion) {
    result.costYuan += draft.costYuan
    result.ms = Math.max(result.ms, draft.ms)
    result.cached = (Boolean(introduction) || result.cached) && draft.cached
    result.usage = { ...result.usage, promptTokens: result.usage.promptTokens + draft.usage.promptTokens,
      completionTokens: result.usage.completionTokens + draft.usage.completionTokens,
      cachedPromptTokens: (result.usage.cachedPromptTokens ?? 0) + (draft.usage.cachedPromptTokens ?? 0) }
    result.finishReason = draft.finishReason
    const questions = tutor.parseLessonMeta(draft.text, {}, field => { invalidQuestion = field })
    parsed = questions && { ...parsed, quiz: questions.quiz, steps: questions.steps }
  }
  const reviewingAnchor = !move && st?.anchor && !old.path && grade && ['solution', 'prerequisite', 'pass', 'practice'].includes(grade.feedback)
  const protectedQuestions: LessonAnchor[] = anchor && !reviewingAnchor ? [anchor] : []
  const variant = finalAnchor && whole || (!move && st?.anchor === 'variant' && !reviewingAnchor ? st : undefined)
  if (anchor && variant?.family) {
    const ex = math.exampleSteps(variant.family, variant.seed)
    protectedQuestions.push({ ...anchor, stem: ex.stem, answer: ex.answer, facts: ex.facts })
  }
  let guardCost = 0
  const retryAnchor = (value: string) => {
    const detail = '开场原题或同款待答题必须留给学生。避开「' + tutor.sanitizeMaterial(value, 160) + '」，只用不同条件和数值讲方法。'
    if (anchorRetry >= 2) return invalid('这次讲解带出了过关题，请重试', detail)
    retryMap.set(s.id, { seq, action: body.action, count: anchorRetry + 1, detail, length: false, separate: false })
    return runTurn(ctx, prep, emit, signal, anchorRetry + 1, rejectedCost + result.costYuan + guardCost, review)
  }
  const rejectAnchorLeak = (visible: (string | undefined | null)[]) => {
    for (const target of protectedQuestions) for (const content of visible) {
      const value = content && anchorLeak(target, content)
      if (value) return retryAnchor(value)
    }
  }
  const plot = protectedQuestions.length && split.plot
  const annotations = plot ? [plot.caption, ...plot.axes, ...plot.lines.flatMap(l => [l.name, l.slope == null ? '' : String(l.slope)]),
    ...plot.points.flatMap(p => [p.text, ...p.p.map(String)]), ...plot.fills.flatMap(f => [f.label.text, String(f.area), String(f.integral)]),
    ...plot.bars.flatMap(b => [b.text, String(b.p[1])]), ...plot.arrows.map(a => a.name)] : []
  if (protectedQuestions.length) {
    const retry = rejectAnchorLeak([plotHistory(split.text), parsed?.meta.remember?.text, parsed?.meta.openQuestion, ...(parsed?.meta.options ?? []),
      parsed?.quiz?.stem, ...(parsed?.steps.map(q => q.stem) ?? []), ...annotations])
    if (retry) return retry
  }
  if (result.finishReason === 'stop' && invalidQuestion) return invalid('这次没有配好新题和答案，请重试',
    invalidQuestion === 'quiz' ? 'quiz 缺少合法的题干或判据。给出一条完整的 stem 和非空的短答案数组 answers。' :
      'steps 需要至少两道不同的小题，每项都含题干 stem 和非空短答案数组 answers。')
  if (!parsed || result.finishReason !== 'stop' || /@@META|"(?:answers|calculation|quiz|steps)"\s*:/.test(split.text)) {
    return invalid('这次回复没有写完整，重试即可', result.finishReason === 'length'
      ? '输出达到长度上限，末行被截断。已增加可用长度，请缩短讲解并闭合末行。'
      : '上一次回复格式不完整，末行缺失、格式有误或私有字段混入正文。另起一行写 @@META 和合法对象。')
  }
  const quiz = needQuiz ? parsed.quiz : null
  if (needQuiz && !quiz) return invalid('这次没有配好新题和答案，请重试', '缺少 quiz。请给当前段一道完整新题，含 stem 和非空 answers。')
  if (quiz && turns.some(t => t.role === 'tutor' && (t.data as TutorTurnData).gateFor === seg.key && t.text.includes(quiz.stem))) {
    return invalid('这次重复了旧题，请重试', '新题题干「' + tutor.sanitizeMaterial(quiz.stem, 180) + '」与本段旧题重复，另设情境或条件。')
  }
  if (needSteps) {
    if (!parsed.steps.length || new Set(parsed.steps.map(q => q.stem)).size !== parsed.steps.length ||
      voiding && parsed.steps.some(q => q.stem === old.stem)) return invalid('这次小题没拆完整，请重试', 'steps 要有至少两道不同的小题，每道给全条件、题干和固定短答案，作废的原题不得再用。')
    path!.items = parsed.steps
  }
  const questions = [...(quiz ? [quiz] : []), ...(needSteps ? parsed.steps : [])]
  const meta: LessonMeta = splitter.review(parsed.meta)
  if (questionsOnly) { meta.remember = null; meta.openQuestion = null }
  let prose = questionsOnly ? (needSteps ? '每次做一步。' : '自己试试。') : split.text
  let rewritten = questionsOnly ? [] : split.rewritten
  if (!needSteps && !needQuiz && !move && pending && (grade?.feedback === 'hint' || body.action === 'hint')) {
    if (old.stem) ({ text: prose, rewritten } = editLessonProse(prose, rewritten, old.stem))
    if (old.answers?.some(k => revealsKey(prose, k))) { prose = firstHint(st?.family || undefined, old); rewritten = [] }
  }
  const publicParts = [
    ['讲解正文', plotHistory(prose)], ['可见记忆', meta.remember?.text], ['待解问题', meta.openQuestion],
  ] as const
  const leak = (label: string, key: string, where: string, content: string) => {
    const clause = content.split(/(?<=[。！？；\n])/u).find(p => revealsKey(p, key)) ?? content
    return invalid('题目里带出了答案，请重试换一道', label + '的答案「' + tutor.sanitizeMaterial(key, 160) + '」出现在' +
      where + '「' + tutor.sanitizeMaterial(clause, 220) + '」。题干不能含答案，独立练习请另设条件。', entering && !ready || needSteps)
  }
  const explainOld = grade && ['solution', 'prerequisite', 'pass', 'practice', 'step'].includes(grade.feedback)
  const active: { name: string; keys: string[] | undefined; stem?: string; stepIndex?: number }[] = pending && !move ? [
    ...(!explainOld ? [{ name: '原题 ' + old.checkId, keys: old.answers, stem: old.path?.stem ?? old.stem }] : []),
    ...(old.path?.items.slice(old.path.index + 1).map((q, i) => ({ name: '原题后续第 ' + (old.path!.index + i + 2) + ' 步', keys: q.answers, stem: q.stem })) ?? []),
  ] : []
  const script = state.scripts?.[seg.key]
  const evidence = [script?.conclusion, script?.example, ...turns.filter(t => t.role === 'tutor' && t.data.segment === index)
    .slice(-3).map(t => (t.data as TutorTurnData).gateFor ? t.text.split('\n\n').slice(0, -1).join('\n\n') : t.text)].filter(Boolean).join('\n\n')
  for (const [i, q] of questions.entries()) {
    const label = (quiz ? '新题' : '新题第 ' + (i + 1) + ' 步') + '「' + tutor.sanitizeMaterial(q.stem, 160) + '」'
    const priorKeys = [...q.answers]
    const problem = checkOralQuiz(q, path?.stem, evidence)
    if (problem) return invalid('这道题的数值答案没有核对好，请重试', label + '：' + problem)
    if (priorKeys.every(k => !q.answers.includes(k)) && priorKeys.some(k => publicParts.some(([, p]) => p && revealsKey(p, k)))) {
      return invalid('这次没有配好新题和答案，请重试', label + '的判据抄自讲例，和按题面复算的结果不一致。请重新配题。')
    }
    if (stemStatesAnswer(q.stem)) return leak(label, q.answers[0], '本题题干', q.stem)
    for (const key of q.answers) {
      if (stemRevealsKey(q.stem, key)) return leak(label, key, '本题题干', q.stem)
    }
    active.push({ name: label, keys: q.answers, stem: q.stem, stepIndex: i })
  }
  for (const { name, keys, stem, stepIndex } of active) for (const key of keys ?? []) {
    for (const [where, content] of publicParts) if (content && (revealsKey(content, key) || stem && (revealsShortTerm(content, key, stem) || revealsIndex(content, key, stem)))) return leak(name, key, where, content)
    // 后一步只在前一步答对后展示，可以用前一步的结果；眼前的题仍不能透露后面的答案。
    for (const q of questions.slice(0, stepIndex)) if (key.length >= 4 && revealsKey(q.stem, key)) return leak(name, key, '另一道小题题干', q.stem)
  }
  meta.advance = index !== s.segment
  meta.end = close
  meta.check = !!whole || !!original || !!path?.items[path.index]?.answer
  meta.judge = check ? check.correct ? 'correct' : check.parts?.some(p => p.correct) ? 'partial' : 'wrong' : null
  meta.options = []
  if (!grading && meta.remember?.kind === 'misconception' || grade?.feedback === 'hint') meta.remember = null
  if (grade && ['solution', 'prerequisite'].includes(grade.feedback) && meta.remember?.kind !== 'misconception') {
    meta.remember = { kind: 'misconception', text: `练「${seg.title}」时连续答错，需再核对${old.path ? '这个中间步骤' : '原题的解法'}。` }
  }
  let text = prose
  let reviewedCheck: math.ExampleSteps | undefined
  const forbiddenClose = /这一段.{0,4}(?:就到这里|到此|讲完)|(?:进入|转入|开始|我们[去来讲看]).{0,2}下一段|可以下课/
  if (!lectureOnly && (pending || entering) && !close && (!move || skip) && forbiddenClose.test(text)) text = ''
  if (grade?.feedback === 'hint' || body.action === 'hint') {
    if (!text || old.answers?.some(key => text.includes(key)) || /答案(?:是|为)|(?:结果|应为|正确值)[是为：]|算[得出].{0,2}[-\d$]/u.test(text)) text = firstHint(st?.family || undefined, old)
  }
  if (grade && st && !old.path && ['solution', 'prerequisite'].includes(grade.feedback)) {
    reviewedCheck = checkExample(st, state)
    const solution = reviewedCheck?.steps ?? [state.anchor!.reference]
    text = [grade.feedback === 'prerequisite' ? '先回到前置知识，把原题拆开看。' : '把原题分开算。', ...solution.map((line, i) => `${i + 1}. ${line}`)].join('\n\n')
  }
  if (text !== prose) rewritten = []
  if (whole || original || path || quiz || pending && !move && !close && grade?.feedback !== 'pass') {
    // 讲解中偶尔又问了一个问题。可操作的题只从待答位置展示。
    ;({ text, rewritten } = editLessonProse(text, rewritten, parsed.quiz?.stem, true))
  } else if (lectureOnly) ({ text, rewritten } = editLessonProse(text, rewritten, undefined, true))
  const example = state.examples.find(e => e.segmentKey === seg.key)
  // 讲评原题和本段讲例可能使用同一个字母、不同的 seed。每段讲解只取当前这一组条件。
  const fromCheck = !!check && !!explainOld && !move
  if (fromCheck && st && !old.path) reviewedCheck ??= checkExample(st, state)
  const verified = verifiedSpans(text, {
    example: example && !fromCheck && (entering || !pending) ? math.exampleSteps(example.family, example.seed) : undefined,
    check: reviewedCheck,
    oral: fromCheck && old.source === 'program' && old.checkedCalculation ? { calculation: old.checkedCalculation, answers: old.answers ?? [] } : undefined,
    plot: split.plot, rewritten,
  })
  let prefix = ''
  if (grade?.feedback === 'pass') {
    prefix = '这段已过关。'
    if (/过关|下一段|下课|再(?:来|做|试)/.test(text)) text = ''
  }
  if (!text && !prefix) text = entering ? '先从这一题开始。' : stuck ? '先把这道题拆小，只做一步。' : '留在这道题，再试一次。'
  if (pace.tradeoff && entering && !turns.some(t => t.role === 'tutor' && t.text.includes(pace.tradeoff))) prefix = pace.tradeoff + '\n\n' + prefix
  if (skip) {
    if (last) { text = ''; prefix = '' }
    prefix = '这段记为没过关，明天再练。' + (last ? '' : '\n\n' + prefix)
  }
  if (grade?.feedback === 'prerequisite' && !(prefix + text).startsWith('先回到前置知识')) prefix = '先查一下用得上的前置知识。\n\n' + prefix
  const retained = text ? verified.map(r => ({ ...r, start: r.start + prefix.length, end: r.end + prefix.length })) : []
  text = prefix + text
  if (protectedQuestions.length) {
    const retry = rejectAnchorLeak([plotHistory(text), meta.remember?.text, meta.openQuestion,
      whole && !finalAnchor ? whole.stem : undefined, !finalAnchor ? path?.stem : undefined, path?.items[path.index]?.stem])
    if (retry) return retry
  }
  if (anchor?.rubric && !reviewingAnchor && !localText) {
    // 文字答案可以换说法。同一套卷面要点再读一遍学生即将看到的文字，逐项查证据。
    const publicText = [plotHistory(text), meta.remember?.text, meta.openQuestion, ...questions.map(q => q.stem), ...annotations].filter(Boolean).join('\n')
    for (let offset = 0; offset < publicText.length; offset += 2700) {
      const audit = await reviewReference(ctx, course, anchor, publicText.slice(offset, offset + 3000), 'guard')
      guardCost += audit.costYuan
      if (audit.revealed) return retryAnchor(audit.revealed)
    }
  }
  if (path && !path.items[path.index].answer) text += `\n\n单步题 ${path.index + 1} / ${path.items.length}\n\n${path.items[path.index].stem}`
  else if (needQuiz) text += '\n\n' + quiz!.stem
  else if (original && !original.family) text += '\n\n' + original.stem
  const teacher: TurnRow<TutorTurnData> = { seq: seq + 1, role: 'tutor', action: null, text, createdAt: now, costYuan: result.costYuan + rejectedCost + guardCost + (review?.costYuan ?? 0),
    data: { verified: retained, ...(meta.judge ? { judgeSource: check?.source ?? 'tutor' } : {}), meta, metaLine: tutor.historyMetaLine(null, meta), metaOk: true, segment: index, stats: {
      ms: result.ms, firstTokenMs: result.firstTokenMs, cached: result.cached, promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens, cachedPromptTokens: result.usage.cachedPromptTokens ?? 0,
    } } }
  signal.throwIfAborted()
  tx(db, () => {
    if (getSession(db, s.id)?.status !== 'open' || nextTurnSeq(db, s.id) !== seq) throw new ApiError(409, '课堂进度已更新，请重新打开当前题目')
    if (grade && !grade.gate.correct) setLessonStatus(db, course.id, s.lessonId, 'doing', now)
    if (grading) syncMastery(db, course.id, now, lc.view)
    if (grading && old.questionId && pointId && check) {
      const a: Attempt & { lessonItem: string } = { id: randomUUID(), pointId, questionId: old.questionId, lessonItem: old.checkId!, at: now,
        correct: check.correct, confidence: body.confidence ?? 'maybe', ...(body.confidence ? {} : { confidenceDefault: true }),
        hints: (old.hints ?? 0) + (old.path ? 1 : 0), novel, seconds: body.seconds ?? 0, grader: old.kind === 'card' ? 'cas' : 'exact',
        ...(!check.correct ? { cause: parsed.cause === 'calc_slip' || body.text === '计算失误' && body.action === 'check' ? 'calc_slip' : 'concept_confusion' } : {}),
      }
      if (st && !old.path && old.questionId.startsWith('lesson:') && (check.correct || grade?.feedback === 'solution' || grade?.feedback === 'prerequisite')) {
        run(db, 'UPDATE lesson_questions SET reference=? WHERE course_id=? AND id=?',
          reviewText(st, state), course.id, old.questionId)
      }
      studentTurn.data.receipt = recordCheck(db, course.id, a, input)
      if (st) { st.answers++; st.correct = check.correct }
    }
    if (voiding) {
      const receipts = turns.flatMap(t => {
        const d = t.data as StudentTurnData
        return t.role === 'student' && d.submissionFor === old.checkId && d.receipt ? [d.receipt] : []
      })
      voidAttempts(db, course.id, receipts, now)
      run(db, `UPDATE lesson_turns SET meta_json=json_set(meta_json,'$.check.voided',json('true'))
        WHERE session_id=? AND role='student' AND json_extract(meta_json,'$.submissionFor')=?`, s.id, old.checkId!)
      if (st) { st.voided = true; st.answers = 0; delete st.correct }
    }
    if (deferOriginal) gates[seg.key] = { ...teachingGate(), status: 'deferred', wrong: progress.wrong }
    else if (needWhole || path) {
      const next = attachQuestion(db, s, seq + 1, now, { segment: seg, progress, pointId, whole, path, quiz,
        original: path?.original && path.items[path.index].answer ? anchor : original, variant: !!finalAnchor && !!whole })
      gates[seg.key] = next.gate
      if (next.card) teacher.data.check = next.card
      else teacher.data.gateFor = seg.key
    } else if (lectureOnly) gates[seg.key] = { ...teachingGate(), explained: true }
    else if (!skip) gates[current.key] = progress
    if (meta.remember) {
      const f = insertFact(db, course.id, { ...meta.remember, source: 'lesson:' + s.id, lessonId: s.lessonId, pointIds: points }, now)
      teacher.data.remembered = factOut(f)
    }
    if (meta.openQuestion) {
      const q = listOpenQuestions(db, course.id).find(q => q.status === 'open' && q.text === meta.openQuestion) ??
        insertOpenQuestion(db, course.id, { text: meta.openQuestion, lessonId: s.lessonId, pointIds: points }, now)
      teacher.data.openQuestion = qOut(q)
    }
    insertTurn(db, s.id, teacher)
    updateSession(db, s.id, { segment: index, state: { ...state, version: 2, pace, gates, end: close } })
    if (body.submissionId) studentTurn.data.receivedState = receiptState(ctx, sessionOr404(ctx, s.id))
    insertTurn(db, s.id, studentTurn)
  })
  retryMap.delete(s.id)
  const done = publicDone(ctx, sessionOr404(ctx, s.id), studentTurn, teacher)
  for (const part of streamed ? lessonDeltas(text.slice(streamed.length)) : text === chunks.join('') ? chunks : lessonDeltas(text)) await emit('delta', { text: part })
  if (done.turn.checkCard) await emit('check', done.turn.checkCard)
  await emit('done', done)
}

/* ============================== 下课 ============================== */

export interface FinishWritten {
  anchorSolved?: boolean
  log: { id: string; summary: string[]; performance: string | null } | null
  facts: { id: string; kind: tutor.MemoryFactKind; text: string }[]
  questions: { id: string; text: string }[]
  answered: { id: string; text: string }[]
  /** 这节课被标为学过（onTaught）的考点 */
  taughtPointIds: string[]
  costYuan: number
}

const logOut = (l: LessonLogRow) => ({ id: l.id, summary: l.summary, performance: l.performance })
const factOut = (f: FactRow) => ({ id: f.id, kind: f.kind, text: f.text })
const qOut = (q: OpenQuestionRow) => ({ id: q.id, text: q.text })

/**
 * 下课：一次 JSON 调用写回本课要点、表现、新的偏好 / 记号 / 易错点、新的问题、回答掉的旧问题；
 * 然后对讲到了的段的考点调用 onTaught（见 taughtPointIds），课程状态置 done，会话置 finished，后台预取下一节。
 * 一轮都没上就下课：不调模型、不写记忆、不 onTaught、不预取，只结束会话，课的状态恢复成开课前的。
 */
export async function finishSession(ctx: AppContext, sid: string): Promise<{ written: FinishWritten; payload: SessionPayload }> {
  const { db } = ctx
  const s = sessionOr404(ctx, sid)
  if (s.status === 'finished') throw new ApiError(409, '这节课已经下课了')
  if (s.status !== 'open') throw new ApiError(409, '这次上课已经结束，重新开始这节课')
  const course = getCourse(db, s.courseId)
  if (!course) throw new ApiError(404, '课程不存在')
  const release = locksOf(ctx).acquire(s.id, '这一轮还没结束，等它结束再下课')
  try {
    const lc = loadLessonCtx(ctx, course, effectiveView(db, course.id))
    const lesson = lc.byId.get(s.lessonId)
    const turns = listTurns<StudentTurnData | TutorTurnData>(db, s.id)
    const hasTutor = turns.some((t) => t.role === 'tutor')
    const now = ctx.now().toISOString()
    const written: FinishWritten = { log: null, facts: [], questions: [], answered: [], taughtPointIds: [], costYuan: 0 }
    const anchor = s.state.anchor
    if (anchor) written.anchorSolved = s.state.checks.some(c => c.anchor && c.step === undefined && c.correct && !c.voided)

    let out: tutor.FinishOutput | null = null
    let refs = new Map<string, OpenQuestionRow>()
    if (hasTutor) {
      const llm = jsonLlm(ctx, course.id)
      const open = listOpenQuestions(db, course.id).filter((q) => q.status === 'open').slice(0, 12)
      refs = new Map(open.map((q, i) => [`Q${i + 1}`, q]))
      const voidedTurns = new Set(turns.flatMap(t => t.role === 'student' && (t.data as StudentTurnData).check?.voided ? [t.seq, t.seq + 1] : []))
      const input: tutor.FinishInput = {
        courseName: course.name,
        lessonNo: lesson?.no ?? 0,
        lessonTitle: lesson?.title ?? '',
        // 各段这次的检查结果：要点只留答过检查的段（finish.ts 的校验按它过滤）；旧会话没有检查记录，不给状态
        segments: s.state.plan.segments.map((x) => {
          const g = s.state.gates?.[x.key]
          return {
            key: x.key, title: x.title, goal: x.goal,
            ...(s.state.gates ? { status: g?.status === 'passed' ? 'answered' as const : g?.status === 'deferred' ? 'skipped' as const : 'open' as const } : {}),
          }
        }),
        transcript: turns.filter(t => !voidedTurns.has(t.seq)).map((t) => ({ role: t.role, text: t.role === 'tutor' ? plotHistory(t.text) :
          t.action && !['answer', 'ask', 'check'].includes(t.action) ? `（${t.text}）` : studentEvidence(t.text, (t.data as StudentTurnData).check) })),
        checks: turns
          .filter((t) => t.role === 'student' && (t.data as StudentTurnData).check && !voidedTurns.has(t.seq))
          .map((t) => ({ stem: '', answer: studentEvidence(t.text, (t.data as StudentTurnData).check), correct: (t.data as StudentTurnData).check!.correct })),
        openQuestions: [...refs].map(([ref, q]) => ({ ref, text: q.text })),
        existingFacts: listFacts(db, course.id).slice(0, 20).map((f) => f.text),
      }
      const r = await withModel(async () => {
        try {
          return await llm.chatJson({
            step: tutor.FINISH_STEP, promptVersion: tutor.FINISH_VERSION, system: tutor.FINISH_SYSTEM,
            user: tutor.buildFinishUser(input), validate: tutor.makeFinishValidator(input), temperature: 0.2, maxTokens: 1500,
          })
        } catch (e) {
          if (!(e instanceof llmErrors.LlmValidationError)) throw e
          return { data: tutor.finishFromProgress(input), costYuan: Number((e as { costYuan?: number }).costYuan) || 0 }
        }
      }, ctx)
      out = r.data
      written.costYuan = r.costYuan
    }

    // 上完没有：新会话按每段的检查（以前的会话 + 这次），所有段都答过才算上完；旧会话照旧（有对话就算上完）
    const gates = s.state.gates
    const cov = gates ? mergeGatesUpTo(ctx, s) : null
    const fullKeys = s.state.fullKeys ?? s.state.plan.segments.map((x) => x.key)
    const complete = (!cov || allAnswered(fullKeys, cov)) && written.anchorSolved !== false
    // onTaught：讲到了的段的考点（考点课；还在生效视图里的）。新会话：这次答过的段的考点，整节课上完时是全部考点
    const answeredHere = new Set(Object.entries(gates ?? {}).filter(([, g]) => g.status === 'passed').map(([k]) => k))
    const taught = hasTutor && lesson && lesson.kind === 'exam'
      ? (gates
          ? complete
            ? [...lesson.pointIds]
            : lesson.pointIds.filter((id) => s.state.plan.segments.some((x) => answeredHere.has(x.key) && x.pointIds.includes(id)))
          : taughtPointIds(s.state.plan, s.segment, s.state.end, lesson.pointIds)
        ).filter((id) => lc.points.has(id) && (id !== anchor?.pointId || written.anchorSolved))
      : []
    tx(db, () => {
      if (hasTutor && anchor && !written.anchorSolved && gates) {
        const key = s.state.plan.segments.at(-1)!.key
        const g = gates[key]
        if (g.status !== 'deferred' || !g.retestOn) {
          syncMastery(db, course.id, now, lc.view)
          const st = getState(db, course.id, anchor.pointId)
          if (st) {
            const next = learner.deferLessonPoint(st, ctx.now(), g.wrong ?? 0)
            saveState(db, next, now)
            gates[key] = { ...g, status: 'deferred', streak: 0, retestOn: next.lessonRetestOn }
          }
        }
      }
      if (out) {
        const log = insertLessonLog(db, course.id, { lessonId: s.lessonId, sessionId: s.id, summary: out.summary, performance: out.performance }, now)
        written.log = logOut(log)
        const pts = lesson?.pointIds.filter((id) => lc.points.has(id)).slice(0, 3) ?? []
        for (const f of out.facts) written.facts.push(factOut(insertFact(db, course.id, { ...f, source: `lesson:${s.id}`, lessonId: s.lessonId, pointIds: pts }, now)))
        const existing = new Set(listOpenQuestions(db, course.id).filter((q) => q.status === 'open').map((q) => q.text))
        for (const text of out.questions) {
          if (existing.has(text)) continue
          written.questions.push(qOut(insertOpenQuestion(db, course.id, { text, lessonId: s.lessonId, pointIds: pts }, now)))
        }
        for (const ref of out.answered) {
          const q = refs.get(ref)
          if (!q) continue
          updateOpenQuestion(db, course.id, q.id, { status: 'answered', answer: `第 ${lesson?.no ?? '?'} 课「${lesson?.title ?? ''}」讲过` }, now)
          written.answered.push(qOut(q))
        }
      }
      if (taught.length) {
        syncMastery(db, course.id, now, lc.view)
        for (const pid of taught) {
          const st = getState(db, course.id, pid)
          if (!st) continue
          saveState(db, learner.onTaught(st, ctx.now()), now)
          written.taughtPointIds.push(pid)
        }
      }
      // 没上完（提前下课、有跳过的段）：留在 doing，课程表标「没上完」，下次接着讲
      if (hasTutor) setLessonStatus(db, course.id, s.lessonId, complete ? 'done' : 'doing', now)
      else if (s.state.statusBefore && lc.status(s.lessonId) === 'doing') setLessonStatus(db, course.id, s.lessonId, s.state.statusBefore, now)
      updateSession<SessionState>(db, s.id, {
        status: 'finished',
        finishedAt: now,
        state: { ...s.state, finishCostYuan: written.costYuan, finish: written },
      })
    })
    // 没上完也预取：下课卡片上有「下一节课」
    if (hasTutor) prefetchNextLesson(ctx, course.id, s.lessonId)
    return { written, payload: sessionPayload(ctx, s.id) }
  } finally {
    release()
  }
}

/**
 * 下课时算「讲过了」的考点：段落指针走到过的段（从第一段到当前段）对应的考点。
 * 走到了最后一段、或者老师已经说可以下课（end）时算整节课的考点（包括没落在任何一段里的）。
 */
export function taughtPointIds(plan: LessonPlan, segment: number, end: boolean, lessonPointIds: readonly string[]): string[] {
  const segs = plan.segments
  if (end || segs.length === 0 || segment >= segs.length - 1) return [...lessonPointIds]
  const reached = new Set(segs.slice(0, Math.max(0, segment) + 1).flatMap((x) => x.pointIds))
  return lessonPointIds.filter((id) => reached.has(id))
}

/* ============================== 预取下一节 ============================== */

/** 下一节该上的课：这节之后第一节没上完的（todo / doing）；后面都上完了，就从头找第一节没上完的 */
export function nextLesson(lc: LessonCtx, afterLessonId: string): SyllabusLesson | undefined {
  const open = (l: SyllabusLesson) => l.id !== afterLessonId && (lc.status(l.id) === 'todo' || lc.status(l.id) === 'doing')
  const no = lc.byId.get(afterLessonId)?.no ?? 0
  return lc.lessons.find((l) => l.no > no && open(l)) ?? lc.lessons.find(open)
}

/**
 * 下课后在后台预取下一节：还没有分段计划就生成一次（约 ¥0.003），再按计划找片段。
 * 不阻塞下课接口；没配 Key、超预算、模型出错时不生成计划、也不找片段（计划生成后段落会变，先找了也得重找）。
 */
export function prefetchNextLesson(ctx: AppContext, courseId: string, finishedLessonId: string): void {
  if (!ctx.config.clipPrefetch) return
  track(ctx, '预取下一节', async () => {
    const course = getCourse(ctx.db, courseId)
    if (!course) return
    const lc = loadLessonCtx(ctx, course)
    const next = nextLesson(lc, finishedLessonId)
    if (!next) return
    try {
      await ensurePlan(ctx, lc, next)
    } catch {
      return
    }
    queueLessonClips(ctx, courseId, next.id)
  })
}
