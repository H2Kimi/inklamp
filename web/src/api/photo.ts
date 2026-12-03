/**
 * 拍照作答判分（M2-L）：纸上做大题，拍 1–3 张照片，AI 看图按步骤给分。接口见 server/README.md「拍照作答判分」。
 * 照片由浏览器先处理成 JPEG（lib/vision-images 的 photoToJpeg），只传给本机的后端。
 */
import { attemptsChanged } from './attempts'
import { request } from './client'
import type { MockPayload } from './mock'
import type { AttemptResult } from './types'

const e = encodeURIComponent
const G = (courseId: string) => `/api/courses/${e(courseId)}/photo-grades`

export interface PhotoQuote {
  /** 判分时带回去 */
  quote: string
  /** 合计大约多少钱（元） */
  expectedYuan: number
  readYuan: number
  rubricYuan: number
  gradeYuan: number
  photos: number
  cachedPhotos: number
  /** 这道题还没有评分要点，要先配一份（同一道题只配一次） */
  needRubric: boolean
  spentYuan: number
  budgetYuan: number
}

export interface PhotoRubricAward {
  text: string
  max: number
  got: number
  /** 学生原文里的证据；没给分为 null */
  evidence: string | null
  note?: string
}

export interface PhotoProgramCheck {
  /** 程序读懂了学生的最终答案：true 对 / false 不对；没写、读不懂为 null */
  ok: boolean | null
  final: string | null
  normalized?: string
  reason?: string
  /** 程序和 AI 的结论不一样，按程序改了分 */
  overrode: boolean
  /** 改之前 AI 给最终答案那一条的分 */
  aiGot?: number
}

export interface PhotoGradeResult {
  score: number
  max: number
  correct: boolean
  points: PhotoRubricAward[]
  comment: string
  firstError: { quote: string | null; why: string } | null
  program?: PhotoProgramCheck
  /** 第几条是最终答案（从 0 开始，不知道为 -1） */
  finalIndex: number
  /** 评分要点从哪来：程序按标准解法列的 / AI 配的 */
  rubricFrom: 'program' | 'ai'
}

export interface PhotoGrade {
  id: string
  questionId: string
  pointId: string | null
  mock: { mockId: string; ord: number } | null
  /** draft 选好照片还没判 / graded AI 判了、等确认 / confirmed 确认过分 */
  status: 'draft' | 'graded' | 'confirmed'
  /** 还在的照片 */
  photos: { n: number; width: number; height: number }[]
  photosDeleted: boolean
  max: number
  quote: PhotoQuote | null
  recognized: string | null
  transcript: string | null
  edited: boolean
  result: PhotoGradeResult | null
  /** 确认的分 */
  score: number | null
  /** 改完字再判大约多少钱 */
  regradeYuan: number | null
  costYuan: number
  createdAt: string
  gradedAt: string | null
  confirmedAt: string | null
}

export type PhotoTarget = { questionId: string; pointId?: string; seconds?: number } | { mockId: string; ord: number }

export const photoImageUrl = (courseId: string, id: string, n: number) => `${G(courseId)}/${e(id)}/images/${n}`

/** 选好照片：存在本机，返回带报价的草稿（模拟卷里同一道题再选就换掉原来的） */
export async function createPhotoGrade(courseId: string, images: Blob[], target: PhotoTarget): Promise<PhotoGrade> {
  const fd = new FormData()
  images.forEach((im, i) => fd.append('image', im, `photo-${i + 1}.jpg`))
  for (const [k, v] of Object.entries(target)) if (v !== undefined) fd.set(k, String(v))
  return (await request<{ grade: PhotoGrade }>(G(courseId), { method: 'POST', body: fd })).grade
}

export const getPhotoGrade = async (courseId: string, id: string, signal?: AbortSignal) =>
  (await request<{ grade: PhotoGrade }>(`${G(courseId)}/${e(id)}`, { signal })).grade

/** 一道题的（新的在前）；模拟卷里某道题的 */
export const listPhotoGrades = async (courseId: string, q: { questionId: string } | { mockId: string; ord?: number }, signal?: AbortSignal) =>
  (await request<{ grades: PhotoGrade[] }>(G(courseId), { query: q, signal })).grades

/** 按报价判（识别照片 → 按要点判），大约半分钟 */
export async function gradePhoto(courseId: string, id: string, quote: string) {
  const r = await request<{ grade: PhotoGrade; mock?: MockPayload }>(`${G(courseId)}/${e(id)}/grade`, { method: 'POST', body: { quote } })
  attemptsChanged()
  return r
}

/** 识别错了，改完字再判 */
export async function regradePhoto(courseId: string, id: string, text: string) {
  const r = await request<{ grade: PhotoGrade; mock?: MockPayload }>(`${G(courseId)}/${e(id)}/regrade`, { method: 'POST', body: { text } })
  attemptsChanged()
  return r
}

/** 确认 AI 的分或改分；第一次确认时 result 同 POST /attempts 的返回 */
export async function confirmPhoto(courseId: string, id: string, score: number) {
  const r = await request<{ grade: PhotoGrade; result?: AttemptResult; mock?: MockPayload }>(`${G(courseId)}/${e(id)}/confirm`, { method: 'POST', body: { score } })
  attemptsChanged()
  return r
}

/** 删照片（判分结果和识别出的字留着） */
export const deletePhotoImages = async (courseId: string, id: string) =>
  (await request<{ grade: PhotoGrade }>(`${G(courseId)}/${e(id)}/images`, { method: 'DELETE' })).grade

/** 不判了：草稿整个删掉 */
export const discardPhotoGrade = async (courseId: string, id: string) => {
  await request<{ ok: true }>(`${G(courseId)}/${e(id)}`, { method: 'DELETE' })
}
