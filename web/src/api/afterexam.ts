/**
 * 考后回忆与转补考（M2-H）的接口（server/README.md「考后回忆与转补考」）。
 * - useAfterExamBriefs()：每门课的摘要（「考完了？」提示、补考标记），首页、课程页头、提示条共用一份；
 *   课程列表变了（改了考试日期等）自动重取，回忆和转补考之后调 reloadAfterExam()。
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { HitRate, RecallKind, RecallMark } from '../../../packages/core/src/afterexam/recall.ts'
import { request } from './client'
import { useCourses } from './store'
import type { Tier } from './types'

export type { HitRate, RecallKind, RecallMark }

const C = (courseId: string) => `/api/courses/${encodeURIComponent(courseId)}/afterexam`

export interface AfterExamBrief {
  courseId: string
  /** 「考完了？花 2 分钟记一下考了什么」 */
  due: boolean
  recall: { status: RecallStatus } | null
  /** 补考复习中：known = 学生定了补考日期（false 时先按 4 周后排） */
  makeup: { examAt: string | null; known: boolean; finalExamAt: string | null } | null
}

export type RecallStatus = 'draft' | 'done' | 'skipped'

export interface RecallItem {
  text: string
  pointId: string | null
  name?: string
  status: 'matched' | 'new' | 'added' | 'ignored'
}

export interface RecallView {
  id: string
  kind: RecallKind
  examAt: string | null
  term: string
  title: string
  status: RecallStatus
  marks: Record<string, RecallMark>
  fromText: string[]
  notes: string
  items: RecallItem[]
  /** 回忆时新加进考点的（不在考点列表里标、不算预测） */
  added: string[]
  score: number | null
  rate: HitRate
  rateText: string
  updatedAt: string
}

export interface RecallSummary {
  id: string
  origin: 'local' | 'pack'
  kind: RecallKind
  term: string
  month: string | null
  title: string
  status: RecallStatus
  rate: HitRate
  rateText: string
}

export interface MakeupView {
  /** 课程上现在的考试日期（补考日期；known = false 时是先估的） */
  examAt: string | null
  known: boolean
  finalExamAt: string | null
  assumedDays: number
  since: string
}

export interface AfterExamView {
  target: { examAt: string | null; kind: RecallKind; over: boolean; term: string; title: string }
  due: boolean
  totalScore: number
  passLine: number
  points: { id: string; name: string; tier: Tier }[]
  recall: RecallView | null
  history: RecallSummary[]
  makeup: MakeupView | null
}

export interface RecallPatch {
  marks?: Record<string, RecallMark | null>
  notes?: string
  score?: number | null
  status?: RecallStatus
}

export interface PhotoQuote {
  quote: string
  expectedYuan: number
  cached: boolean
  spentYuan: number
  budgetYuan: number
}

export const getAfterExam = (courseId: string, signal?: AbortSignal) => request<AfterExamView>(C(courseId), { signal })

/** 自动保存：标记只传改了的（null = 清掉） */
export const saveRecall = (courseId: string, patch: RecallPatch) => request<AfterExamView>(`${C(courseId)}/recall`, { method: 'PUT', body: patch })

/** 补充的文字对到考点上（调一次便宜模型）；没接上 AI 时 503 needKey */
export const matchRecall = (courseId: string, notes: string) =>
  request<AfterExamView & { costYuan: number }>(`${C(courseId)}/recall/match`, { method: 'POST', body: { notes } })

/** 对不上的一条：加进考点 / 不用 / 恢复 */
export const recallItem = (courseId: string, index: number, action: { do: 'add'; name?: string } | { do: 'ignore' } | { do: 'restore' }) =>
  request<AfterExamView>(`${C(courseId)}/recall/items/${index}`, { method: 'POST', body: action })

function photoForm(image: Blob, quote?: string) {
  const fd = new FormData()
  fd.append('image', image, 'photo.jpg')
  if (quote) fd.set('quote', quote)
  return fd
}

/** 拍一张记下的题：先报价（image 是 photoToJpeg 处理过的 JPEG） */
export const quoteRecallPhoto = (courseId: string, image: Blob) =>
  request<PhotoQuote>(`${C(courseId)}/photo/quote`, { method: 'POST', body: photoForm(image) })

/** 按报价识别，返回识别出的文字 */
export const readRecallPhoto = (courseId: string, image: Blob, quote: string) =>
  request<{ text: string; costYuan: number; cached: boolean }>(`${C(courseId)}/photo/read`, { method: 'POST', body: photoForm(image, quote) })

/** 转成补考复习 / 改补考日期（null = 还不知道，先按 4 周后排） */
export const startMakeup = (courseId: string, examAt: string | null) =>
  request<AfterExamView>(`${C(courseId)}/makeup`, { method: 'POST', body: { examAt } })

/** 不转了：考试日期和只求及格恢复成转之前的 */
export const stopMakeup = (courseId: string) => request<AfterExamView>(`${C(courseId)}/makeup`, { method: 'DELETE' })

/* ============================== 摘要（全站一份） ============================== */

let briefs: Record<string, AfterExamBrief> | undefined
let fetchedFor: string | null = null
let inflight: Promise<void> | null = null
const subs = new Set<() => void>()

function emit() {
  for (const f of subs) f()
}

/** 重新取摘要（回忆、转补考之后调） */
export function reloadAfterExam(): Promise<void> {
  if (inflight) return inflight.then(() => reloadAfterExam())
  inflight = request<{ courses: AfterExamBrief[] }>('/api/afterexam')
    .then((r) => {
      briefs = Object.fromEntries(r.courses.map((b) => [b.courseId, b]))
      emit()
    })
    .catch(() => {
      /* 摘要取不到不影响页面：提示条和补考标记先不显示 */
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => subs.delete(cb)
}
const snap = () => briefs

/** 每门课的摘要；课程列表（考试日期、只求及格等）变了就重取 */
export function useAfterExamBriefs(): Record<string, AfterExamBrief> | undefined {
  const { courses } = useCourses()
  const key = courses ? courses.map((c) => `${c.id}|${c.examAt}|${c.passOnly}|${c.counts.points}|${c.updatedAt}`).join(',') : null
  useEffect(() => {
    if (key === null || key === fetchedFor) return
    fetchedFor = key
    void reloadAfterExam()
  }, [key])
  return useSyncExternalStore(subscribe, snap, snap)
}

export function useAfterExamBrief(courseId: string): AfterExamBrief | undefined {
  return useAfterExamBriefs()?.[courseId]
}
