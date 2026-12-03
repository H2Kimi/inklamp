/**
 * 自测单与一页纸（M2-G，接口见 server/README.md「自测单与一页纸」）：
 * - 自测单：必考、重点每个考点一组（一句提问、答案要点、一道典型题），屏幕上标「会 / 不会」
 * - 一页纸：整门课压成一张 A4（公式、定义、方法、易错点，必考在前），每条带删减名次；开卷时多一块索引
 * 内容由 AI 写一次、存下复用，考点变了才重写（GET 不调模型，POST 才写）。
 */
import { request } from './client'

const e = encodeURIComponent
const C = (courseId: string) => `/api/courses/${e(courseId)}`

export type SheetStatus = 'missing' | 'stale' | 'ready'
export type SelfMark = 'know' | 'dontknow'

export interface SheetExample {
  kind: 'past' | 'variant'
  questionId: string
  stem: string
  options?: string[]
  /** 出处：「2024-2025 卷 · 三、计算题 · 10 分」；换数题「换数字 · 矩阵方程」 */
  source: string
  /** program：程序算的；model：存下的 AI 解答里的答案行；没有答案为 null */
  answer: { text: string; by: 'program' | 'answer' | 'model' } | null
}

export interface SheetMark {
  mark: SelfMark
  at: string
  /** 今天这一轮标的 */
  today: boolean
}

export interface SelfTestGroup {
  id: string
  pointId: string
  pointName: string
  tier: 'must' | 'key'
  avgScore: number
  q: string
  a: string
  example: SheetExample | null
  mark: SheetMark | null
}

export interface SelfTestCounts {
  groups: number
  markedToday: number
  dontKnowToday: number
}

export interface SelfTestPayload {
  ready: boolean
  notReadyReason?: string
  status: SheetStatus
  generating: boolean
  needKey: boolean
  sheet: { createdAt: string; groups: SelfTestGroup[] } | null
  counts: SelfTestCounts
  today: string
}

export type OnePageKind = 'formula' | 'define' | 'method' | 'pitfall'
export type ExamForm = 'closed' | 'half' | 'open'

export interface OnePageItem {
  id: string
  kind: OnePageKind
  text: string
  /** 删减名次：0 最重要，越大越先删 */
  rank: number
}

export interface OnePagePoint {
  pointId: string
  name: string
  tier: 'must' | 'key' | 'low'
  items: OnePageItem[]
}

export interface OnePageSection {
  tier: 'must' | 'key' | 'low'
  label: string
  points: OnePagePoint[]
}

export interface ExamFormInfo {
  value: ExamForm | null
  source: 'chosen' | 'paper' | null
  paperText?: string
}

export interface BookIndexEntry {
  pointId: string
  name: string
  refs: { sourceId: string; name: string; pages: number[] }[]
}

export interface OnePagePayload {
  ready: boolean
  notReadyReason?: string
  status: SheetStatus
  generating: boolean
  needKey: boolean
  form: ExamFormInfo
  onepage: { createdAt: string; sections: OnePageSection[]; total: number } | null
  index: BookIndexEntry[] | null
}

export interface SelfTestStatus {
  /** 还没写过为 null */
  groups: number | null
  markedToday: number
  dontKnowToday: number
  today: string
}

export const getSelfTest = (courseId: string, signal?: AbortSignal) => request<SelfTestPayload>(`${C(courseId)}/sheet`, { signal })

/** 写自测单（同步，大约半分钟）：已有且考点没变时直接返回 */
export const generateSelfTest = (courseId: string, signal?: AbortSignal) =>
  request<SelfTestPayload>(`${C(courseId)}/sheet`, { method: 'POST', body: {}, signal })

export const getSelfTestStatus = (courseId: string, signal?: AbortSignal) => request<SelfTestStatus>(`${C(courseId)}/sheet/status`, { signal })

export const markSelfTest = (courseId: string, body: { pointId: string; mark: SelfMark; seconds?: number }) =>
  request<{ mark: SheetMark; recorded: boolean; counts: SelfTestCounts }>(`${C(courseId)}/sheet/marks`, { method: 'POST', body })

export const getOnePage = (courseId: string, signal?: AbortSignal) => request<OnePagePayload>(`${C(courseId)}/onepage`, { signal })

export const generateOnePage = (courseId: string, signal?: AbortSignal) =>
  request<OnePagePayload>(`${C(courseId)}/onepage`, { method: 'POST', body: {}, signal })

export const setExamForm = async (courseId: string, form: ExamForm) =>
  (await request<{ form: ExamFormInfo }>(`${C(courseId)}/onepage/form`, { method: 'PUT', body: { form } })).form
