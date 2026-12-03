/**
 * 课堂、课堂记忆、B 站片段的接口函数和类型（形状见 server/README.md「课堂」「课堂记忆」「B 站片段」）。
 * - 一轮（POST …/turns）是 SSE：streamLessonTurn 按事件回调；流里的 error 事件抛 ApiError（data 里有 needKey / budget）。
 * - 名字都带 Lesson / Memory / Clip 前缀，免得和其他接口文件 export * 时撞名。
 */
import { ApiError, request } from './client'
import type { ReplyFlag } from './flags'
import { streamPost } from './stream'
import { planQuery } from '../lib/planPrefs'
import type { CourseRoute } from './plan'
import type { Tier } from './types'

const e = encodeURIComponent
const C = (courseId: string) => `/api/courses/${e(courseId)}`

/* ============================== 课程表 ============================== */

export type LessonStatus = 'todo' | 'doing' | 'done' | 'skip'
export type LessonKind = 'basic' | 'exam'

export interface LessonView {
  anchor?: LessonOpeningQuestion
  id: string
  no: number
  title: string
  kind: LessonKind
  pointIds: string[]
  points: { id: string; name: string; tier: Tier }[]
  prereqs: string[]
  goal: string
  keywords: string[]
  status: LessonStatus
  skippable: boolean
  hasPlan: boolean
  /** 有问题的原因（后端以后可能直接给；没有时前端按记忆现算） */
  problem?: string
  /** 上这节课（没上完的是剩下的部分）大约几分钟；旧后端没有 */
  minutes?: number
  /** 没上完的课：一共几段、答过几段、跳过几段 */
  progress?: LessonProgress | null
}

export interface LessonProgress {
  total: number
  answered: number
  skipped: number
}

/** 当前段的检查：none 还没出；open 出了、等学生答；answered 答过；skipped 跳过了 */
export interface LessonGate {
  segmentKey: string
  status: 'none' | 'open' | 'answered' | 'skipped'
  kind?: 'card' | 'chat'
  checkId?: string
}

export interface LessonSyllabusPayload {
  route?: CourseRoute | null
  points?: Record<string, string>
  syllabus: {
    chapters: { title: string; lessons: LessonView[] }[]
    origin: string
    createdAt: string
    updatedAt: string
  } | null
  stale: boolean
  ready: boolean
  notReadyReason?: string
  generating: boolean
  current: { id: string; no: number; title: string } | null
  counts: { lessons: number; done: number; skip: number }
}

export const getLessonSyllabus = (courseId: string, signal?: AbortSignal) => request<LessonSyllabusPayload>(`${C(courseId)}/route`, { query: { ...planQuery() }, signal })

/** 排课（同步，约 6 秒）。已有且不 regenerate 时原样返回 */
export const generateLessonSyllabus = async (courseId: string, regenerate = false) => {
  await request(`${C(courseId)}/syllabus`, { method: 'POST', body: { regenerate } })
  return getLessonSyllabus(courseId)
}

export const setLessonWanted = async (courseId: string, lessonId: string, wanted: boolean) => {
  await request(`${C(courseId)}/route/${e(lessonId)}`, { method: 'PATCH', body: { wanted } })
  return getLessonSyllabus(courseId)
}

export const setLessonStatus = async (courseId: string, lessonId: string, status: LessonStatus) =>
  (await request<{ lesson: LessonView }>(`${C(courseId)}/lessons/${e(lessonId)}`, { method: 'PATCH', body: { status } })).lesson

/* ============================== 上课 ============================== */

export type LessonSegmentKind = 'concept' | 'steps' | 'memorize'

export interface LessonSegment {
  key: string
  title: string
  goal: string
  kind: LessonSegmentKind
  keywords: string[]
  pointIds: string[]
  family: string | null
}

export interface LessonRecapItem {
  lessonId: string
  no: number
  title: string
  state: 'ok' | 'problem' | 'todo' | 'skip'
  note?: string
  /** 有问题的课：那节课的首选片段（讲到出问题考点的那一段优先，「换一个」后跟着换；GET /api/clips/:id 取详情）。读会话时现算 */
  clipId?: string
}

export type LessonMemoryKind = 'lesson_log' | 'preference' | 'notation' | 'misconception' | 'note' | 'question' | 'mastery' | 'clip_view'

export interface LessonMemoryRef {
  ref: string
  id: string
  kind: LessonMemoryKind | string
  text: string
  lessonId?: string
  lessonNo?: number
}

export type MemFactKind = 'preference' | 'notation' | 'misconception' | 'note'

export type LessonGradeSource = 'program' | 'tutor'
export interface LessonVerifiedSpan { start: number; end: number; reason: string }

export interface LessonMeta {
  source?: LessonGradeSource
  refs: string[]
  cites: string[]
  judge: 'correct' | 'wrong' | 'partial' | null
  advance: boolean
  end: boolean
  check: boolean
  options: string[]
  openQuestion: string | null
  remember: { kind: MemFactKind; text: string } | null
}

export interface LessonCheckResult {
  source?: LessonGradeSource
  checkId: string
  correct: boolean
  normalized: string
  /** 正确答案（Markdown + LaTeX） */
  expected: string
  reason?: string
}

export interface LessonCheckCard {
  anchor?: 'original' | 'variant'
  checkId: string
  family: string
  label: string
  seed: number
  /** 题干（代码生成，Markdown + LaTeX） */
  stem: string
  segmentKey: string
  pointId: string | null
  questionId: string
  answered: boolean
  correct?: boolean
}

/** skip：不会，先跳过（下次上这节课先补） */
export type LessonAction = 'start' | 'answer' | 'ask' | 'next' | 'rephrase' | 'hint' | 'check' | 'skip'

export interface LessonTurn {
  verified?: LessonVerifiedSpan[]
  flag?: ReplyFlag
  seq: number
  role: 'student' | 'tutor'
  action: LessonAction | null
  text: string
  createdAt: string
  costYuan: number
  check?: LessonCheckResult
  meta?: LessonMeta
  segment?: number
  checkCard?: LessonCheckCard
  remembered?: { id: string; kind: MemFactKind; text: string }
  openQuestion?: { id: string; text: string }
  /** 老师轮：这一轮在正文里出的是哪一段的检查题 */
  gateFor?: string
}

export interface LessonSessionInfo {
  id: string
  courseId: string
  lessonId: string
  status: 'open' | 'finished' | 'abandoned'
  segment: number
  segmentKey: string | null
  end: boolean
  costYuan: number
  startedAt: string
  finishedAt: string | null
  /** 当前段的检查（旧会话为 null：不要求检查） */
  gate?: LessonGate | null
  /** 整节课的进度（含以前没上完的那几次）；旧会话为 null */
  progress?: LessonProgress | null
  /** 接着上次没上完的课：上次答过几段、跳过了几段 */
  resumed?: { done: number; skipped: number }
}

export interface LessonFinishWritten {
  anchorSolved?: boolean
  log: { id: string; summary: string[]; performance: string | null } | null
  facts: { id: string; kind: MemFactKind; text: string }[]
  questions: { id: string; text: string }[]
  answered: { id: string; text: string }[]
  taughtPointIds: string[]
  costYuan: number
}

export interface LessonOpeningQuestion { stem: string; source: string }

export interface LessonSessionPayload {
  anchor?: LessonOpeningQuestion
  session: LessonSessionInfo
  lesson: LessonView
  plan: { version?: number; lessonId?: string; segments: LessonSegment[] }
  recap: { items: LessonRecapItem[]; goal: string }
  memories: LessonMemoryRef[]
  examples: { segmentKey: string; family: string; seed: number }[]
  /** 有审定稿的段（公共课讲解稿，事先由程序和更强的模型核对过）；旧后端没有这个字段 */
  scripted?: string[]
  /** 往年题摘要、课件片段的出处（后端给了才有；cites 的 S 编号对应它） */
  excerpts?: { ref: string; source: string }[]
  turns: LessonTurn[]
  finish?: LessonFinishWritten
}

/** 开课：有进行中的会话就返回它，否则新开（需要时先生成分段计划，约 3 秒） */
export const openLessonSession = (courseId: string, lessonId: string, restart = false) =>
  request<LessonSessionPayload>(`${C(courseId)}/lessons/${e(lessonId)}/sessions`, { method: 'POST', body: { restart } })

export const getLessonSession = (sessionId: string, signal?: AbortSignal) =>
  request<LessonSessionPayload>(`/api/lessons/sessions/${e(sessionId)}`, { signal })

export const finishLessonSession = (sessionId: string) =>
  request<LessonSessionPayload & { written: LessonFinishWritten }>(`/api/lessons/sessions/${e(sessionId)}/finish`, { method: 'POST' })

export interface LessonTurnBody {
  submissionId?: string
  action: LessonAction
  text?: string
  checkId?: string
  answer?: string
  confidence?: 'sure' | 'maybe' | 'guess'
  seconds?: number
}

export interface LessonTurnDone {
  turn: LessonTurn
  student: LessonTurn
  session: { segment: number; segmentKey: string | null; end: boolean; costYuan: number; gate?: LessonGate | null; progress?: LessonProgress | null }
  metaOk: boolean
  firstTokenMs: number | null
  cached: boolean
}

export interface LessonTurnHandlers {
  signal?: AbortSignal
  onStudent?: (t: LessonTurn) => void
  onDelta?: (text: string) => void
  onCheck?: (card: LessonCheckCard) => void
  onDone?: (d: LessonTurnDone) => void
}

/** 流里的 error 事件（这一轮没保存，可以原样重试） */
export interface LessonStreamErrorData {
  error: string
  needKey?: boolean
  budget?: boolean
}

/**
 * 上一轮课（SSE）。开始写流之前的错误（404 / 409 / 400 / 503）照常抛 ApiError；
 * 流里的 error 事件抛 ApiError(0, error, { data })；流没收到 done 就断了也抛。
 */
export async function streamLessonTurn(sessionId: string, body: LessonTurnBody, h: LessonTurnHandlers): Promise<LessonTurnDone> {
  let done: LessonTurnDone | null = null
  let failed: LessonStreamErrorData | null = null
  const { submissionId, ...turn } = body
  await streamPost(`/api/lessons/sessions/${e(sessionId)}/turns`, turn, {
    headers: { Prefer: 'return=minimal', ...(submissionId ? { 'Idempotency-Key': submissionId } : {}) },
    signal: h.signal,
    onEvent: (ev) => {
      const d = ev.data as Record<string, unknown>
      if (ev.event === 'student') h.onStudent?.(d as unknown as LessonTurn)
      else if (ev.event === 'delta' && typeof d?.text === 'string') h.onDelta?.(d.text)
      else if (ev.event === 'check') h.onCheck?.(d as unknown as LessonCheckCard)
      else if (ev.event === 'done') {
        done = d as unknown as LessonTurnDone
        h.onDone?.(done)
      } else if (ev.event === 'error') failed = { error: typeof d?.error === 'string' ? d.error : '这一轮没有完成', needKey: !!d?.needKey, budget: !!d?.budget }
    },
  })
  if (failed) {
    const f = failed as LessonStreamErrorData
    throw new ApiError(0, f.error, { data: f })
  }
  if (!done) throw new ApiError(0, '连接中断了，重试一下')
  return done
}

/** 错误里带不带 needKey（503 或流里的 error 事件） */
export function isLessonNeedKey(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false
  const d = err.data as { needKey?: unknown } | undefined
  return !!d && d.needKey === true
}

/* ============================== 课堂记忆 ============================== */

export interface MemLessonLog {
  id: string
  lessonId: string
  lessonNo?: number
  lessonTitle?: string
  sessionId: string
  summary: string[]
  performance: string | null
  createdAt: string
  updatedAt: string
}

export interface MemFact {
  id: string
  kind: MemFactKind
  text: string
  source: string
  sourceKind: 'lesson' | 'tutor' | 'student'
  lessonId: string | null
  lessonNo?: number
  lessonTitle?: string
  pointIds: string[]
  createdAt: string
  updatedAt: string
}

export interface MemQuestion {
  id: string
  text: string
  status: 'open' | 'answered'
  answer: string | null
  lessonId: string | null
  lessonNo?: number
  pointIds: string[]
  createdAt: string
  answeredAt: string | null
}

export interface MemMastery {
  id: string
  pointId: string
  pointName: string
  total: number
  wrong: number
  lastAt: string
  lastCorrect: boolean
  phase: string
  text: string
}

/** 看过的片段效果（观看记录 + 之后 2 小时内的复测现算，只读：PATCH / DELETE 回 400） */
export interface MemClipView {
  /** clip_view:<观看 id> */
  id: string
  clipId: string
  lessonId: string
  lessonNo?: number
  lessonTitle?: string
  segmentKey: string
  upName: string
  pointIds: string[]
  correct: number
  wrong: number
  at: string
  /** 「看了 X 讲的『…』后，复测做对 2 次」 */
  text: string
}

export interface MemPayload {
  lessonLogs: MemLessonLog[]
  facts: MemFact[]
  questions: MemQuestion[]
  mastery: MemMastery[]
  /** 新的在前；同一片段只留最近一次观看；还没复测的不列（老后端没有这个字段） */
  clipViews?: MemClipView[]
}

export const getCourseMemory = (courseId: string, signal?: AbortSignal) => request<MemPayload>(`${C(courseId)}/memory`, { signal })

export type MemPatch =
  | { summary?: string[]; performance?: string | null }
  | { kind?: MemFactKind; text?: string }
  | { text?: string; status?: 'open' | 'answered'; answer?: string | null }

/** 按 id 前缀改：log_ → { lessonLog }，fact_ → { fact }，q_ → { question } */
export const patchCourseMemory = (courseId: string, memoryId: string, patch: MemPatch) =>
  request<{ lessonLog?: MemLessonLog; fact?: MemFact; question?: MemQuestion }>(`${C(courseId)}/memory/${e(memoryId)}`, {
    method: 'PATCH',
    body: patch,
  })

/** 删一条（「已记下」后面的撤销也用它） */
export const deleteCourseMemory = async (courseId: string, memoryId: string) => {
  await request<{ ok: true }>(`${C(courseId)}/memory/${e(memoryId)}`, { method: 'DELETE' })
}

/** 清空这门课的记忆（不动作答和掌握度） */
export const clearCourseMemory = (courseId: string) =>
  request<{ ok: true; deleted: { lessonLogs: number; facts: number; questions: number } }>(`${C(courseId)}/memory`, { method: 'DELETE' })

export const addCourseMemory = async (courseId: string, body: { kind: MemFactKind; text: string; lessonId?: string; pointIds?: string[] }) =>
  (await request<{ fact: MemFact }>(`${C(courseId)}/memory`, { method: 'POST', body })).fact

/* ============================== B 站片段 ============================== */

export type LessonClipPrecision = 'subtitle' | 'chapter' | 'page'
export type LessonClipsStatus = 'none' | 'running' | 'done' | 'failed' | 'stale'

export interface LessonClip {
  id: string
  courseId: string
  lessonId: string
  segmentKey: string
  segmentTitle: string
  rank: number
  bvid: string
  page: number
  cid: number | null
  startSec: number | null
  endSec: number | null
  precision: LessonClipPrecision
  /** 视频标题 */
  title: string
  upName: string
  upMid: number | null
  /** 分 P 标题（多 P 才有） */
  partTitle: string | null
  pageCount: number
  /** 这一集的时长 */
  durationSec: number | null
  playCount: number | null
  series: boolean
  seasonTitle: string | null
  chapterTitle: string | null
  hits: string[]
  reason: string
  reasonBy: 'template' | 'model'
  excerpt: string | null
  pointIds: string[]
  origin: 'search' | 'pack'
  hidden: boolean
  views: number
  lastViewedAt: string | null
  playerUrl: string
  webUrl: string
  createdAt: string
}

export interface LessonClipsPayload {
  status: LessonClipsStatus
  error: string | null
  updatedAt: string | null
  segments: Record<string, LessonClip[]>
  searchUrl: string
  searchUrls: Record<string, string>
}

/** 一个片段（开场回顾的「回看片段」按 id 取；隐藏了的也返回，hidden: true） */
export const getLessonClip = async (clipId: string, signal?: AbortSignal) =>
  (await request<{ clip: LessonClip }>(`/api/clips/${e(clipId)}`, { signal })).clip

export const getLessonClips = (courseId: string, lessonId: string, signal?: AbortSignal) =>
  request<LessonClipsPayload>(`${C(courseId)}/clips`, { query: { lessonId }, signal })

/** 后台找片段：新开了返回 running；找过且计划没变返回 done；force 才重找 */
export const searchLessonClips = (courseId: string, lessonId: string, force = false) =>
  request<{ status: LessonClipsStatus }>(`${C(courseId)}/clips/search`, { method: 'POST', body: { lessonId, ...(force ? { force } : {}) } })

/** 换一个：隐藏这个片段（hidden: false 取消隐藏） */
export const hideLessonClip = (clipId: string, hidden = true) =>
  request<{ ok: true; hidden: boolean }>(`/api/clips/${e(clipId)}/hide`, { method: 'POST', body: { hidden } })

/** 记一次观看（seconds：点了播放后的计时） */
export const recordClipView = (clipId: string, seconds?: number) =>
  request<{ ok: true; viewId: number }>(`/api/clips/${e(clipId)}/view`, {
    method: 'POST',
    body: seconds === undefined ? {} : { seconds: Math.max(0, Math.min(86400, Math.round(seconds))) },
  })

/* ============================== 外链白名单 ============================== */

/** iframe 只放 B 站官方播放器 */
export const isBiliPlayerUrl = (u: string) => typeof u === 'string' && u.startsWith('https://player.bilibili.com/')
/** 「在 B 站打开」「去 B 站搜」只放这两个域名 */
export const isBiliWebUrl = (u: string) =>
  typeof u === 'string' && (u.startsWith('https://www.bilibili.com/') || u.startsWith('https://search.bilibili.com/'))
