/**
 * 错题本助教：一道题一个对话（换题再回来接着聊）。挂在错题上：题干、我的答案、错因、作答记录、
 * 换数题由代码算的答案、所属考点和对应的课、按这个考点取的记忆、课件片段。
 *
 * 入口：threadPayload / createThread / prepareMessage / runMessage
 */
import { math, tutor } from '@exam/core'
import { plotHistory } from '@exam/core/plot/stream.ts'
import { plotReply } from './plot.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { givenAnswer, questionSource } from '../analysis.ts'
import { tx } from '../db.ts'
import { trackedStream } from '../llm.ts'
import { type Course, getCourse, listCourseAttempts, listOverrides } from '../repo.ts'
import { matchVariants, mergedInto, parseVariantId, variantStem } from '../practice.ts'
import { readStoredSolution } from '../solutions.ts'
import { genQuestionRef, isGenId } from '../qgen/resolve.ts'
import { type Emit, type LessonCtx, Locks, lessonForPoint, lessonKeywords, loadLessonCtx, pickMemories, slideSnippets, streamLlm } from './common.ts'
import {
  type MessageRow,
  type ThreadRow,
  getLessonQuestion,
  getThread,
  getThreadFor,
  insertFact,
  insertMessage,
  insertOpenQuestion,
  insertThread,
  listMessages,
  listOpenQuestions,
  newId,
  updateThread,
} from './store.ts'

interface ThreadState {
  version: 1
  /** 稳定的上下文（第一条用户消息的前半段）；作答记录变了才重建 */
  context: string
  attemptsKey: string
  memories: tutor.SelectedMemory[]
  lessonId: string | null
}

interface StudentMsgData {
  prompt: string
  quick?: tutor.TutorQuick
}

interface TutorMsgData {
  meta: tutor.LessonMeta
  metaLine: string | null
  metaOk: boolean
  remembered?: { id: string; kind: tutor.MemoryFactKind; text: string }
  openQuestion?: { id: string; text: string }
  stats: { firstTokenMs: number | null; ms: number; cached: boolean }
}

type Thread = ThreadRow<ThreadState>

const locks = new WeakMap<AppContext, Locks>()
const locksOf = (ctx: AppContext) => {
  let l = locks.get(ctx)
  if (!l) locks.set(ctx, (l = new Locks()))
  return l
}

/* ============================== 题目 ============================== */

interface ResolvedQuestion {
  kind: 'past' | 'variant' | 'lesson'
  source: string
  stem: string
  options?: string[]
  /** 换数题、认得出的往年题：程序算的答案和中间结果；课堂题：模型给的参考讲解 */
  answerText?: string
  /** 往年题的答案是程序从题干算出来的 */
  computed?: boolean
  /** 题目自带的答案（课程包、示例课里人工写好或程序核过的） */
  given?: string
  pointId: string | null
  variant?: { family: math.VariantFamilyId; seed: number }
}

export function resolveQuestion(ctx: AppContext, lc: LessonCtx, questionId: string): ResolvedQuestion {
  const attempts = listCourseAttempts(ctx.db, lc.course.id).filter((a) => a.questionId === questionId)
  const live = new Set(lc.points.keys())
  const ops = listOverrides(ctx.db, lc.course.id).map((o) => o.op)
  const resolve = (pid: string | undefined) => (pid ? (live.has(pid) ? pid : mergedInto(ops, pid, live)) : null)
  const v = parseVariantId(questionId)
  if (v) {
    const stem = variantStem(v.family, v.seed)
    if (stem === null) throw new ApiError(404, '这道题不存在')
    const ex = math.exampleSteps(v.family, v.seed)
    return {
      kind: 'variant',
      source: `换数题：${math.variantFamily(v.family)?.label ?? v.family}（程序出的题，答案由程序算）`,
      stem,
      answerText: math.exampleStepsText(ex),
      pointId: resolve(attempts.at(-1)?.pointId),
      variant: v,
    }
  }
  if (questionId.startsWith('lesson:')) {
    const lq = getLessonQuestion(ctx.db, lc.course.id, questionId)
    if (!lq) throw new ApiError(404, '这道题不存在')
    const l = lc.byId.get(lq.lessonId)
    return {
      kind: 'lesson',
      source: l ? `第 ${l.no} 课「${l.title}」课堂上老师问的题` : '课堂上老师问的题',
      stem: lq.stem,
      ...(lq.reference ? { answerText: lq.reference } : {}),
      pointId: resolve(lq.pointId),
    }
  }
  // 模拟冲刺里 AI 出的题（M2-E）：答案程序核对过的当作程序算的，其余读存下的「答案和思路」（标明可能有错）
  if (isGenId(questionId)) {
    const g = genQuestionRef(ctx.db, lc.course.id, questionId)
    if (!g) throw new ApiError(404, '这道题不存在')
    return {
      kind: 'past',
      source: g.source,
      stem: g.stem,
      ...(g.options ? { options: g.options } : {}),
      ...(g.answerText ? { answerText: g.answerText, computed: true } : {}),
      pointId: resolve(g.pointId),
    }
  }
  // 往年题：取年份最新的一套
  let found: { stem: string; options?: string[]; source: string; given?: string } | null = null
  for (const p of lc.view.papers) {
    const q = p.questions.find((x) => x.id === questionId)
    const given = q ? givenAnswer(q) : null
    if (q) found = { stem: q.stem, ...(q.options ? { options: q.options } : {}), source: questionSource(p, q), ...(given ? { given } : {}) }
  }
  if (!found) throw new ApiError(404, '这道题不存在（原题所在的资料可能被删掉了）')
  // 认得出的往年题（三个母题的写法）：程序从题干算出答案和中间结果
  const ex = math.stemSteps(found.stem)
  return {
    kind: 'past',
    ...found,
    ...(ex ? { answerText: math.exampleStepsText(ex), computed: true } : {}),
    pointId: resolve(lc.view.assignment[questionId] ?? attempts.at(-1)?.pointId),
  }
}

function attemptsOf(ctx: AppContext, courseId: string, questionId: string) {
  return listCourseAttempts(ctx.db, courseId)
    .filter((a) => a.questionId === questionId)
    .reverse()
}

/* ============================== 对话全貌 ============================== */

export interface ThreadView {
  id: string
  courseId: string
  questionId: string
  pointId: string | null
  pointName: string | null
  /** answerBy：讲解里的答案由程序算（换数题、认得出的往年题）还是来自模型（要标明「模型解答，可能有错」） */
  question: { kind: ResolvedQuestion['kind']; source: string; stem: string; options?: string[]; answerBy: 'program' | 'model' }
  lesson: { id: string; no: number; title: string } | null
  /** 能出「再来一道同类题」的母题（跳到练习页出换数题，不让模型出题） */
  variants: { family: string; label: string }[]
  memories: { ref: string; id: string; kind: string; text: string }[]
  costYuan: number
  createdAt: string
  updatedAt: string
}

export interface MessageView {
  seq: number
  role: 'student' | 'tutor'
  mode: string | null
  text: string
  quick?: tutor.TutorQuick
  meta?: tutor.LessonMeta
  remembered?: { id: string; kind: tutor.MemoryFactKind; text: string }
  openQuestion?: { id: string; text: string }
  costYuan: number
  createdAt: string
}

function messageView(m: MessageRow<StudentMsgData | TutorMsgData>): MessageView {
  const v: MessageView = { seq: m.seq, role: m.role, mode: m.mode, text: m.text, costYuan: Math.round(m.costYuan * 10000) / 10000, createdAt: m.createdAt }
  if (m.role === 'student') {
    const d = m.data as StudentMsgData
    if (d.quick) v.quick = d.quick
  } else {
    const d = m.data as TutorMsgData
    v.meta = d.meta
    if (d.remembered) v.remembered = d.remembered
    if (d.openQuestion) v.openQuestion = d.openQuestion
  }
  return v
}

function threadView(ctx: AppContext, lc: LessonCtx, t: Thread, q: ResolvedQuestion): ThreadView {
  const point = t.pointId ? lc.points.get(t.pointId) : undefined
  const lesson = t.state.lessonId ? lc.byId.get(t.state.lessonId) : undefined
  const stems = point ? lc.view.papers.flatMap((p) => p.questions).filter((x) => point.questionIds.includes(x.id)).map((x) => x.stem) : []
  const msgs = listMessages<StudentMsgData | TutorMsgData>(ctx.db, t.id)
  return {
    id: t.id,
    courseId: t.courseId,
    questionId: t.questionId,
    pointId: t.pointId,
    pointName: point?.name ?? null,
    question: { kind: q.kind, source: q.source, stem: q.stem, ...(q.options ? { options: q.options } : {}), answerBy: q.kind === 'variant' || q.computed ? 'program' : 'model' },
    lesson: lesson ? { id: lesson.id, no: lesson.no, title: lesson.title } : null,
    variants: point ? matchVariants(point, stems) : q.variant ? [{ family: q.variant.family, label: math.variantFamily(q.variant.family)?.label ?? q.variant.family }] : [],
    memories: t.state.memories.map((m) => ({ ref: m.ref, id: m.id, kind: m.kind, text: m.text })),
    costYuan: Math.round(msgs.reduce((n, m) => n + m.costYuan, 0) * 10000) / 10000,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  }
}

function courseOr404(ctx: AppContext, courseId: string): Course {
  const c = getCourse(ctx.db, courseId)
  if (!c) throw new ApiError(404, '课程不存在')
  return c
}

export function threadPayload(ctx: AppContext, courseId: string, questionId: string): { thread: ThreadView | null; messages: MessageView[] } {
  const course = courseOr404(ctx, courseId)
  const t = getThreadFor<ThreadState>(ctx.db, courseId, questionId)
  if (!t) return { thread: null, messages: [] }
  const lc = loadLessonCtx(ctx, course)
  const q = resolveQuestion(ctx, lc, questionId)
  return { thread: threadView(ctx, lc, t, q), messages: listMessages<StudentMsgData | TutorMsgData>(ctx.db, t.id).map(messageView) }
}

/** 拼上下文（和作答记录的指纹）；记忆按这个考点取（同课堂的取法） */
function buildState(ctx: AppContext, lc: LessonCtx, questionId: string, q: ResolvedQuestion): ThreadState {
  const attempts = attemptsOf(ctx, lc.course.id, questionId)
  const point = q.pointId ? lc.points.get(q.pointId) : undefined
  const lesson = q.pointId ? lessonForPoint(lc, q.pointId) : undefined
  const keywords = [...(lesson ? lessonKeywords(lc, lesson) : []), ...(point ? [point.name, ...point.aliases] : [])]
  const memories = pickMemories(ctx, lc, { ...(lesson ? { lesson } : {}), pointIds: q.pointId ? [q.pointId] : [], keywords })
  const excerpts = slideSnippets(ctx, lc.course.id, keywords, 2).map((x, i) => ({ ref: `S${i + 1}`, ...x }))
  // 练习页已经给这道往年题写过 AI 解答（学生看过）、或者题目自带答案：给助教当参考，两边不各说各的
  const reference = q.kind === 'past' && !q.computed ? readStoredSolution(ctx, lc.course.id, questionId) ?? (q.given ? `答案：${q.given}` : null) : null
  const context = tutor.buildTutorContext({
    courseName: lc.course.name,
    base: lc.course.base,
    question: {
      kind: q.kind, source: q.source, stem: q.stem,
      ...(q.options ? { options: q.options } : {}),
      ...(q.answerText ? { answerText: q.answerText } : {}),
      ...(q.computed ? { computed: true } : {}),
      ...(reference ? { reference } : {}),
    },
    ...(point ? { pointName: point.name } : {}),
    ...(lesson ? { lesson: { no: lesson.no, title: lesson.title } } : {}),
    attempts: attempts.map((a) => ({ at: a.at, correct: a.correct, ...(a.cause ? { cause: a.cause } : {}), ...(a.input ? { input: a.input } : {}) })),
    memories,
    lessonNo: (id) => lc.byId.get(id)?.no,
    excerpts,
  })
  return { version: 1, context, attemptsKey: attemptsKeyOf(attempts, reference), memories, lessonId: lesson?.id ?? null }
}

/** 上下文的指纹：作答记录变了、练习页新写了 AI 解答，都要重建上下文 */
const attemptsKeyOf = (attempts: { at: string; correct: boolean }[], reference?: string | null) =>
  `${attempts.length}:${attempts[0]?.at ?? ''}${reference ? `:ref${reference.length}` : ''}`

/** 建对话（已有就返回已有的）；不需要 Key */
export function createThread(ctx: AppContext, courseId: string, questionId: string): { payload: { thread: ThreadView; messages: MessageView[] }; created: boolean } {
  const course = courseOr404(ctx, courseId)
  const existing = getThreadFor<ThreadState>(ctx.db, courseId, questionId)
  if (existing) {
    const p = threadPayload(ctx, courseId, questionId)
    return { payload: { thread: p.thread!, messages: p.messages }, created: false }
  }
  const lc = loadLessonCtx(ctx, course)
  const q = resolveQuestion(ctx, lc, questionId)
  const now = ctx.now().toISOString()
  const t: Thread = { id: newId('thr_'), courseId, questionId, pointId: q.pointId, state: buildState(ctx, lc, questionId, q), createdAt: now, updatedAt: now }
  insertThread(ctx.db, t)
  return { payload: { thread: threadView(ctx, lc, t, q), messages: [] }, created: true }
}

/* ============================== 一条消息 ============================== */

export interface MessageBody {
  mode: tutor.TutorMode
  text?: string
  quick?: tutor.TutorQuick
}

export interface MessagePrep {
  thread: Thread
  body: MessageBody
  release: () => void
}

export function prepareMessage(ctx: AppContext, tid: string, body: MessageBody): MessagePrep {
  const t = getThread<ThreadState>(ctx.db, tid)
  if (!t) throw new ApiError(404, '这个对话不存在')
  streamLlm(ctx)
  if (!body.text?.trim() && !body.quick && listMessages(ctx.db, tid).length > 0) throw new ApiError(400, '要写点内容，或者选一个快捷追问')
  const release = locksOf(ctx).acquire(t.id, '上一条还没回复完')
  return { thread: t, body, release }
}

/** student → delta… → done（或 error）。中途失败不落库 */
export async function runMessage(ctx: AppContext, prep: MessagePrep, emit: Emit, signal: AbortSignal): Promise<void> {
  const { db } = ctx
  const course = courseOr404(ctx, prep.thread.courseId)
  const lc = loadLessonCtx(ctx, course)
  const t = getThread<ThreadState>(db, prep.thread.id)!
  const q = resolveQuestion(ctx, lc, t.questionId)
  // 作答记录变了（例如又复测了一次）、练习页新写了 AI 解答：重建上下文
  let state = t.state
  const reference = q.kind === 'past' && !q.computed ? readStoredSolution(ctx, course.id, t.questionId) ?? (q.given ? `答案：${q.given}` : null) : null
  const key = attemptsKeyOf(attemptsOf(ctx, course.id, t.questionId), reference)
  if (state.attemptsKey !== key) state = buildState(ctx, lc, t.questionId, q)

  const msgs = listMessages<StudentMsgData | TutorMsgData>(db, t.id)
  const seq = msgs.length ? msgs[msgs.length - 1].seq + 1 : 1
  const { body } = prep
  const prompt = tutor.renderTutorMessage({ mode: body.mode, ...(body.text ? { text: body.text } : {}), ...(body.quick ? { quick: body.quick } : {}), turnNo: msgs.filter((m) => m.role === 'student').length + 1 })
  const createdAt = ctx.now().toISOString()
  const display = body.text?.trim() || (body.quick ? tutor.TUTOR_QUICK_TEXT[body.quick] : body.mode === 'guide' ? '引导我想' : '直接讲')
  const studentMsg: MessageRow<StudentMsgData> = {
    seq, role: 'student', mode: body.mode, text: display, costYuan: 0, createdAt, data: { prompt, ...(body.quick ? { quick: body.quick } : {}) },
  }
  await emit('student', messageView(studentMsg))

  const history: tutor.HistoryTurn[] = msgs.map((m) =>
    m.role === 'student'
      ? { role: 'student', content: (m.data as StudentMsgData).prompt ?? m.text }
      : { role: 'tutor', content: plotHistory(m.text), metaLine: tutor.historyMetaLine((m.data as TutorMsgData).metaLine, (m.data as TutorMsgData).meta) },
  )
  const messages = tutor.buildTurnMessages(state.context, history, prompt)
  const splitter = plotReply((x) => {
    void emit('delta', { text: x })
  })
  const r = await trackedStream(streamLlm(ctx), db, { courseId: course.id, now: ctx.now }, {
    ...(ctx.llmInfo.provider === 'openai' && { model: tutor.TEACHER_MODEL }),
    step: tutor.TUTOR_STEP,
    promptVersion: tutor.TUTOR_VERSION,
    system: tutor.TUTOR_SYSTEM,
    messages,
    temperature: 0.4,
    maxTokens: body.mode === 'explain' ? 2500 : 1200,
    onDelta: (x) => splitter.push(x),
    signal,
  }).catch((error: unknown) => { splitter.end(); throw error })
  const split = splitter.end()
  const parsed = tutor.parseMeta(split.metaRaw, { refs: state.memories.map((m) => m.ref) })
  const reviewed = splitter.review(parsed.meta)
  const meta = { ...reviewed, advance: false, end: false, check: false, cites: [] }
  const now = ctx.now().toISOString()
  const data: TutorMsgData = {
    meta,
    metaLine: reviewed !== parsed.meta ? '@@META ' + JSON.stringify(meta) : split.metaRaw ? split.metaRaw.split('\n').join(' ').trim() : null,
    metaOk: parsed.ok,
    stats: { firstTokenMs: r.firstTokenMs, ms: r.ms, cached: r.cached },
  }
  const pointIds = t.pointId ? [t.pointId] : []
  // 学生这一轮只点了按钮（「直接讲」「我错在哪」、练习页自动发的第一句），自己没写字：助教说的错因只是推测，不记进记忆
  const grounded = !!body.text?.trim()
  tx(db, () => {
    insertMessage(db, t.id, studentMsg)
    if (meta.remember && grounded) {
      const f = insertFact(db, course.id, { kind: meta.remember.kind, text: meta.remember.text, source: `tutor:${t.id}`, lessonId: state.lessonId, pointIds }, now)
      data.remembered = { id: f.id, kind: f.kind, text: f.text }
    }
    if (meta.openQuestion) {
      const dup = listOpenQuestions(db, course.id).find((x) => x.status === 'open' && x.text === meta.openQuestion)
      const oq = dup ?? insertOpenQuestion(db, course.id, { text: meta.openQuestion, lessonId: state.lessonId, pointIds }, now)
      data.openQuestion = { id: oq.id, text: oq.text }
    }
    insertMessage<TutorMsgData>(db, t.id, { seq: seq + 1, role: 'tutor', mode: body.mode, text: split.text, data, costYuan: r.costYuan, createdAt: now })
    updateThread(db, t.id, state, now)
  })
  const saved = listMessages<StudentMsgData | TutorMsgData>(db, t.id)
  const cost = saved.reduce((n, m) => n + m.costYuan, 0)
  await emit('done', {
    message: messageView(saved.find((m) => m.seq === seq + 1)!),
    student: messageView(studentMsg),
    thread: { id: t.id, costYuan: Math.round(cost * 10000) / 10000 },
    metaOk: parsed.ok,
    firstTokenMs: r.firstTokenMs,
    cached: r.cached,
  })
}
