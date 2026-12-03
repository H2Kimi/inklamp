/**
 * 模拟冲刺（M2-E）的接口（后端 server/src/routes/mock.ts，形状见 server/README.md「模拟冲刺」）。
 * 一套卷三种状态：draft（出好了、还没开考，带报价）→ doing / paused（考场）→ submitted（成绩单和逐题复盘）。
 */
import { ApiError, request } from './client'
import { streamPost } from './stream'
import type { AnswerSpec, ResponseType, Tier } from './types'

const e = encodeURIComponent

export type MockLength = 'full' | 'half' | 'quick'
export type MockStatus = 'draft' | 'doing' | 'paused' | 'submitted'
export type ItemKind = 'choice' | 'blank' | 'calc' | 'text'

export type InputShape =
  | { type: 'choice'; count: number; multi: boolean }
  | { type: 'line'; placeholder: string; rule: string }
  | { type: 'matrix'; rows: number; cols: number; prefix?: string }
  | { type: 'lines'; placeholder: string; rule: string }
  | { type: 'essay' }

export interface MockAnswer {
  choice?: string[]
  text?: string
  cells?: string[][]
  /** 在纸上做（交卷后对照参考答案自己打分） */
  paper?: boolean
}

export interface MockHead {
  id: string
  courseId: string
  courseName: string
  length: MockLength
  status: MockStatus
  minutes: number
  totalScore: number
  questions: number
  sections: { title: string; response: ResponseType; count: number; total: number }[]
  from: { year: string | null; code: string | null; publicMock?: boolean } | null
  createdAt: string
  startedAt: string | null
  submittedAt: string | null
  submitReason: 'manual' | 'timeout' | null
  selfGrade: boolean
}

export interface MockClock {
  limitSec: number
  usedSec: number
  remainingSec: number
  running: boolean
  /** away：其中页面关着的（自动暂停，不计时） */
  pauses: { count: number; sec: number; awayCount: number; awaySec: number }
  serverNow: string
}

export interface PrepareProgress {
  done: number
  total: number
  label: string
}

export interface MockQuote {
  generate: number
  keys: number
  grade: number
  yuan: number
  needsModel: boolean
}

export interface MockDraftInfo {
  ready: boolean
  preparing: PrepareProgress | null
  quote: MockQuote
  aiReady: boolean
  points: string[]
}

export interface ExamItem {
  ord: number
  section: number
  no: number
  score: number
  kind: ItemKind
  response: ResponseType
  stem: string
  options?: string[]
  input: InputShape
  /** AI 出的题（没经程序核对） */
  ai: boolean
  answer: MockAnswer | null
  flagged: boolean
}

export interface RubricAward {
  text: string
  max: number
  got: number
  evidence: string | null
  note?: string
}

export interface ItemGrade {
  status: 'final' | 'pending_ai' | 'pending_self' | 'ai'
  score: number
  max: number
  correct: boolean
  answered: boolean
  by: 'program' | 'match' | 'ai' | 'self' | 'none'
  changed?: true
  reason?: string
  normalized?: string
  points?: RubricAward[]
  comment?: string
  aiScore?: number
}

export interface ReviewKey {
  gradeBy: 'program' | 'match' | 'rubric'
  keyFrom: 'program' | 'ai' | 'teacher'
  reference: string | null
  spec?: AnswerSpec
  choice?: string[]
  blank?: string[]
  rubric?: { text: string; score: number }[]
}

export interface ReviewItem extends ExamItem {
  pointId: string
  pointName: string
  source: 'variant' | 'past' | 'exercise' | 'ai' | 'generate'
  questionId: string | null
  origin: string | null
  verified: boolean
  family?: string
  seed?: number
  grade: ItemGrade | null
  key: ReviewKey | null
  brief: string | null
}

export interface MockReport {
  score: number
  total: number
  passLine: number | null
  questions: number
  answered: number
  pending: { ai: number; self: number; unconfirmed: number }
  sections: { title: string; score: number; total: number; count: number }[]
  points: { pointId: string; score: number; total: number; count: number; name: string; tier: Tier | null }[]
  usedSec: number
  limitSec: number
  pauses: { count: number; sec: number; awayCount: number; awaySec: number }
  weakest: { pointId: string; lost: number; total: number; name: string; live: boolean; lesson: { id: string; no: number; title: string } | null }[]
  examTotal: number | null
  previous: { id: string; score: number; total: number; submittedAt: string | null; length: MockLength } | null
  delta: number | null
  aiGrading: boolean
}

export type MockPayload =
  | { mock: MockHead & { status: 'draft' }; draft: MockDraftInfo }
  | { mock: MockHead & { status: 'doing' | 'paused' }; clock: MockClock; items: ExamItem[] }
  | { mock: MockHead & { status: 'submitted' }; clock: MockClock; report: MockReport; items: ReviewItem[]; graded?: { failed: number; error?: string } }

export interface MockHistory {
  active: { id: string; length: MockLength; status: 'doing' | 'paused'; remainingSec: number; questions: number } | null
  draft: { id: string; length: MockLength } | null
  mocks: {
    id: string
    length: MockLength
    submittedAt: string | null
    submitReason: 'manual' | 'timeout' | null
    score: number
    total: number
    pending: number
    usedSec: number
    minutes: number
  }[]
  analyzed: boolean
  fromPaper: boolean
  fromPublicMock?: boolean
  lengths: { length: MockLength; minutes: number; questions: number; total: number }[]
}

export type MockNext =
  | { kind: 'resume'; courseId: string; courseName: string; mockId: string; length: MockLength; remainingSec: number }
  | { kind: 'new'; courseId: string; courseName: string; daysLeft: number }

const M = (id: string) => `/api/mocks/${e(id)}`

export const getMockHistory = (courseId: string, signal?: AbortSignal) => request<MockHistory>(`/api/courses/${e(courseId)}/mocks`, { signal })

/** 组一套新卷（草稿）。同一门课有做到一半的 409（ApiError.data.activeId） */
export const createMock = (courseId: string, length: MockLength) =>
  request<MockPayload>(`/api/courses/${e(courseId)}/mocks`, { method: 'POST', body: { length } })

export const getMock = (id: string, signal?: AbortSignal) => request<MockPayload>(M(id), { signal })

/** 准备草稿（AI 出题、配答案）：进度回调；完成返回新的草稿。出错抛 ApiError（data 里可能有 needKey / budget） */
export async function prepareMock(id: string, opts: { onProgress: (p: PrepareProgress) => void; signal?: AbortSignal }): Promise<MockPayload> {
  let result: MockPayload | null = null
  let failed: { error: string; needKey?: boolean; budget?: boolean } | null = null
  await streamPost(`${M(id)}/prepare`, {}, {
    signal: opts.signal,
    onEvent: (ev) => {
      if (ev.event === 'delta') opts.onProgress(ev.data as PrepareProgress)
      else if (ev.event === 'done') result = ev.data as MockPayload
      else if (ev.event === 'error') failed = ev.data as { error: string }
    },
  })
  if (failed) {
    const f = failed as { error: string }
    throw new ApiError(0, f.error, { data: f })
  }
  if (!result) throw new ApiError(0, '连接中断了，重试一下')
  return result
}

export const startMock = (id: string) => request<MockPayload>(`${M(id)}/start`, { method: 'POST' })

/** 自动保存（也是心跳）。交了卷 409（data.submitted）。keepalive：离开考场、关页面时最后存一次，页面没了也发得出去 */
export const saveMockAnswers = (id: string, body: { answers?: Record<string, MockAnswer | null>; flags?: Record<string, boolean> }, opts?: { keepalive?: boolean }) =>
  request<{ status: MockStatus; clock: MockClock | null }>(`${M(id)}/answers`, { method: 'PUT', body, keepalive: opts?.keepalive })

export const pauseMock = (id: string) => request<MockPayload>(`${M(id)}/pause`, { method: 'POST' })
export const resumeMock = (id: string) => request<MockPayload>(`${M(id)}/resume`, { method: 'POST' })

/**
 * timeUp：倒计时走完了自动交的。后端核对时间还没到（例如电脑睡着时页面的表多走了）时不交卷，回 409，
 * data 里带 { status, clock }（见 timeUpRefused），页面按它对表。
 */
export const submitMock = (id: string, body: { answers?: Record<string, MockAnswer | null>; flags?: Record<string, boolean>; selfGrade?: boolean; timeUp?: boolean }) =>
  request<MockPayload>(`${M(id)}/submit`, { method: 'POST', body })

/** 交卷被拒、因为时间其实还没到（timeUp 时后端回 409 + { status, clock }）：返回后端的状态和表；不是这种错误返回 null */
export function timeUpRefused(e: unknown): { status: MockStatus; clock: MockClock } | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null
  const d = e.data as { status?: MockStatus; clock?: MockClock; submitted?: boolean } | undefined
  if (!d || d.submitted || !d.clock || typeof d.clock.remainingSec !== 'number' || !d.status) return null
  return { status: d.status, clock: d.clock }
}

/** 让 AI 判还没判的大题（没接 AI 时 503 needKey） */
export const gradeMock = (id: string) => request<MockPayload>(`${M(id)}/grade`, { method: 'POST' })

/** 自评、改 AI 的分 */
export const scoreMockItem = (id: string, ord: number, score: number) => request<MockPayload>(`${M(id)}/items/${ord}`, { method: 'PATCH', body: { score } })

/** 确认全部 AI 判的分 */
export const confirmMock = (id: string) => request<MockPayload>(`${M(id)}/confirm`, { method: 'POST' })

/** 放弃没交卷的（草稿、做到一半的） */
export const deleteMock = async (id: string) => {
  await request<{ ok: true }>(M(id), { method: 'DELETE' })
}

/** 首页「下一步」：有做到一半的就接着做；离考试 7 天以内做一套 */
export const getMockNext = async (signal?: AbortSignal, regular = false) =>
  (await request<{ next: MockNext | null }>('/api/mock/next', { signal, query: regular ? { regular: '1' } : undefined })).next
