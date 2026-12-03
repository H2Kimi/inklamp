/**
 * 错题本助教、B 站登录设置、课程表的只读摘要（接口形状见 server/README.md「错题本助教」「课堂」「B 站片段」）。
 * 课堂、记忆、片段的完整接口在 api/lesson.ts（课堂页用）；这里只放助教和打通入口要用的那一小部分，名字都带前缀，免得和它撞名。
 */
import { ApiError, offlineMessage, request, toError } from './client'
import type { ReplyFlag } from './flags'
import { streamPost } from './stream'
import type { MistakeItem, Tier } from './types'

const e = encodeURIComponent
const C = (courseId: string) => `/api/courses/${e(courseId)}`

/* ============================== 错题本助教 ============================== */

export type TutorMode = 'guide' | 'explain'
export type TutorQuick = 'where_wrong' | 'why_step' | 'explain_point'

export const TUTOR_QUICK_LABEL: Record<TutorQuick, string> = {
  where_wrong: '我错在哪',
  why_step: '为什么这一步',
  explain_point: '讲讲这个考点',
}

/** 往年题没有标准答案时，模型给的解答第一行写这句（core 的 tutor.MODEL_ANSWER_NOTE） */
export const TUTOR_MODEL_NOTE = '模型解答，可能有错'

export type TutorMemoryKind = 'preference' | 'notation' | 'misconception' | 'note'

/** 模型最后一行 @@META 的解析结果（助教只用到其中几项） */
export interface TutorMeta {
  refs: string[]
  judge: 'correct' | 'wrong' | 'partial' | null
  options: string[]
  openQuestion: string | null
  remember: { kind: TutorMemoryKind; text: string } | null
}

export interface TutorThread {
  id: string
  courseId: string
  questionId: string
  pointId: string | null
  pointName: string | null
  /** answerBy = model：讲解里的答案来自模型，界面要标明 */
  question: { kind: 'past' | 'variant' | 'lesson'; source: string; stem: string; options?: string[]; answerBy: 'program' | 'model' }
  /** 这个考点对应的课 */
  lesson: { id: string; no: number; title: string } | null
  /** 「再来一道同类题」的母题（跳到练习页出换数题） */
  variants: { family: string; label: string }[]
  memories: { ref: string; id: string; kind: string; text: string }[]
  costYuan: number
  createdAt: string
  updatedAt: string
}

export interface TutorMessage {
  flag?: ReplyFlag
  seq: number
  role: 'student' | 'tutor'
  mode: TutorMode | null
  text: string
  quick?: TutorQuick
  meta?: TutorMeta
  remembered?: { id: string; kind: TutorMemoryKind; text: string }
  openQuestion?: { id: string; text: string }
  costYuan: number
  createdAt: string
}

export interface TutorThreadPayload {
  thread: TutorThread | null
  messages: TutorMessage[]
}

export interface TutorSendBody {
  mode: TutorMode
  text?: string
  quick?: TutorQuick
}

export interface TutorDone {
  message: TutorMessage
  student: TutorMessage
  thread: { id: string; costYuan: number }
  metaOk: boolean
  firstTokenMs: number | null
  cached: boolean
}

export interface TutorStreamError {
  error: string
  needKey?: boolean
  budget?: boolean
}

export type TutorStreamEvent =
  | { event: 'student'; data: TutorMessage }
  | { event: 'delta'; data: { text: string } }
  | { event: 'done'; data: TutorDone }
  | { event: 'error'; data: TutorStreamError }

/** 某道题的对话（还没建过时 thread 为 null） */
export const getTutorThread = (courseId: string, questionId: string, signal?: AbortSignal) =>
  request<TutorThreadPayload>('/api/tutor/thread', { query: { courseId, questionId }, signal })

/** 建对话（已有就返回已有的）；不需要模型 Key */
export const createTutorThread = (courseId: string, questionId: string) =>
  request<{ thread: TutorThread; messages: TutorMessage[] }>('/api/tutor/threads', { method: 'POST', body: { courseId, questionId } })

/**
 * 发一条消息（SSE）。开始写流之前的错误（404 / 409 / 400 / 503 needKey）按 ApiError 抛出；
 * 流里的 error 事件通过 onEvent 交给调用方（这一条没保存，可以原样重试）。
 */
export const streamTutorMessage = (threadId: string, body: TutorSendBody, opts: { signal?: AbortSignal; onEvent: (ev: TutorStreamEvent) => void }) =>
  streamPost(`/api/tutor/threads/${e(threadId)}/messages`, body, {
    signal: opts.signal,
    onEvent: (ev) => {
      if (ev.event === 'student' || ev.event === 'delta' || ev.event === 'done' || ev.event === 'error') opts.onEvent(ev as TutorStreamEvent)
    },
  })

/** 「已记下：… 撤销」：删掉这条记忆 */
export const undoTutorRemember = async (courseId: string, factId: string) => {
  await request<{ ok: true }>(`${C(courseId)}/memory/${e(factId)}`, { method: 'DELETE' })
}

/** 这门课现在还在的记忆 id（判断对话里「已记下」的那条是不是已经删掉了） */
export const tutorLiveFactIds = async (courseId: string, signal?: AbortSignal) => {
  const r = await request<{ facts: { id: string }[] }>(`${C(courseId)}/memory`, { signal })
  return new Set(r.facts.map((f) => f.id))
}

/* ============================== 错题本里的课堂题 ============================== */

/** 课堂题（id 为 lesson:…）在错题本条目上多出来的字段；reference 是老师当时的讲解，来自模型 */
export interface MistakeLessonInfo {
  lessonId: string
  lessonNo?: number
  lessonTitle?: string
  reference?: string
  referenceFrom: 'model'
}

export type MistakeItemWithLesson = MistakeItem & { lesson?: MistakeLessonInfo }

export const mistakeLesson = (m: MistakeItem): MistakeLessonInfo | undefined => (m as MistakeItemWithLesson).lesson

/* ============================== 课程表（只读摘要） ============================== */

export interface SyllabusLessonBrief {
  id: string
  no: number
  title: string
  kind: 'basic' | 'exam'
  pointIds: string[]
  points: { id: string; name: string; tier: Tier }[]
  status: 'todo' | 'doing' | 'done' | 'skip'
}

export interface SyllabusBrief {
  /** 排过课程表 */
  exists: boolean
  /** 考点有变化，界面可以提示重新排课 */
  stale: boolean
  /** 能排课（分析完了） */
  ready: boolean
  /** 该上的课：进行中的第一节，否则第一节 todo；都上完了是 null */
  current: { id: string; no: number; title: string } | null
  counts: { lessons: number; done: number; skip: number }
  /** 按课号排好 */
  lessons: SyllabusLessonBrief[]
  /** 每节课有没有生成分段计划（课程包页用） */
  plans: number
}

interface SyllabusResponse {
  syllabus: { chapters: { title: string; lessons: (SyllabusLessonBrief & { hasPlan?: boolean })[] }[] } | null
  stale: boolean
  ready: boolean
  current: { id: string; no: number; title: string } | null
  counts: { lessons: number; done: number; skip: number }
}

/** 课程列表每门课带的「该上的课」（同 GET /syllabus 的 current）；没有课程表或全上完了为 null，旧后端没有这个字段 */
export interface CourseLessonFields {
  currentLesson?: { id: string; no: number; title: string } | null
}

/** 计划项上后端（整合后）可能带的课：teach 动作点进这节课 */
export interface PlanItemLessonFields {
  lessonId?: string | null
  lessonNo?: number | null
  lessonTitle?: string | null
}

/** 课程表摘要（GET /api/courses/:id/syllabus 的只读部分） */
export async function getSyllabusBrief(courseId: string, signal?: AbortSignal): Promise<SyllabusBrief> {
  const r = await request<SyllabusResponse>(`${C(courseId)}/syllabus`, { signal })
  const all = r.syllabus?.chapters.flatMap((c) => c.lessons) ?? []
  const lessons = all
    .map((l) => ({ id: l.id, no: l.no, title: l.title, kind: l.kind, pointIds: l.pointIds ?? [], points: l.points ?? [], status: l.status }))
    .sort((a, b) => a.no - b.no)
  return {
    exists: !!r.syllabus,
    stale: !!r.stale,
    ready: !!r.ready,
    current: r.current ?? null,
    counts: r.counts ?? { lessons: lessons.length, done: 0, skip: 0 },
    lessons,
    plans: all.filter((l) => l.hasPlan).length,
  }
}

/** 讲这个考点的课：优先考点课，其次任何包含它的课 */
export function lessonForPoint(s: SyllabusBrief | undefined, pointId: string): SyllabusLessonBrief | undefined {
  if (!s) return undefined
  return s.lessons.find((l) => l.kind === 'exam' && l.pointIds.includes(pointId)) ?? s.lessons.find((l) => l.pointIds.includes(pointId))
}

/** 几门课的课程表摘要（首页、计划页用）；单门出错不影响别的，出错的那门是 null */
export async function getSyllabusBriefs(courseIds: string[], signal?: AbortSignal): Promise<Record<string, SyllabusBrief | null>> {
  const out: Record<string, SyllabusBrief | null> = {}
  await Promise.all(
    courseIds.map(async (id) => {
      try {
        out[id] = await getSyllabusBrief(id, signal)
      } catch (err) {
        if (signal?.aborted) throw err
        out[id] = null
      }
    }),
  )
  return out
}

/* ============================== B 站登录（可选） ============================== */

/** 只回有没有设置，不回 cookie 本身 */
export const getBiliSettings = (signal?: AbortSignal) => request<{ configured: boolean }>('/api/settings/bili', { signal })

/** 整段 cookie 或只有 SESSDATA 的值；取不到 SESSDATA 时 400（报错不带输入内容） */
export async function saveBiliCookie(cookie: string): Promise<{ configured: boolean }> {
  // client.request 不带 PUT，这里直接发
  let res: Response
  try {
    res = await fetch('/api/settings/bili', {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookie }),
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(0, offlineMessage())
  }
  if (!res.ok) throw await toError(res)
  return (await res.json()) as { configured: boolean }
}

export const clearBiliCookie = () => request<{ configured: boolean }>('/api/settings/bili', { method: 'DELETE' })
