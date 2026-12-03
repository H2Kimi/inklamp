import { request, requestBlob, withQuery } from './client'
import type { Job, Source, SourcePageView, SourceRole, UploadResult } from './types'

const sourcesPath = (courseId: string) => `/api/courses/${encodeURIComponent(courseId)}/sources`
const visionPath = (courseId: string, sourceId: string) => `${sourcesPath(courseId)}/${encodeURIComponent(sourceId)}/vision`
export const canRecognize = (source: Source) => !source.visionTextOnly && (source.kind === 'pdf' || source.kind === 'image')

/** pages：只认这几页（核对时「这页重新识别」），不传就是全部该认的页 */
export type VisionOptions = { double: boolean; again: boolean; pages?: number[] }
export interface VisionQuote extends VisionOptions {
  quote: string
  pages: number[]
  expectedYuan: number
  cachedCalls: number
  estimatedCalls: number
  spentYuan: number
  budgetYuan: number
}

export function uploadPhotoSource(courseId: string, files: File[], images: Blob[], role: SourceRole, name?: string) {
  const form = new FormData()
  files.forEach((f) => form.append('file', f, f.name))
  images.forEach((image, i) => form.append('image', image, `page-${i + 1}.jpg`))
  form.append('role', role)
  if (name) form.append('name', name)
  return request<UploadResult>(`${sourcesPath(courseId)}/photos`, { method: 'POST', body: form })
}

export const visionOriginalUrl = (courseId: string, sourceId: string, page?: number) =>
  withQuery(`${visionPath(courseId, sourceId)}/original`, { page })

export const getVisionOriginal = async (courseId: string, sourceId: string) =>
  (await requestBlob(visionOriginalUrl(courseId, sourceId))).blob

export const visionImageUrl = (courseId: string, sourceId: string, page: number) =>
  `${visionPath(courseId, sourceId)}/images/${page}`

export function attachVisionImage(courseId: string, sourceId: string, page: number, image: Blob) {
  const form = new FormData()
  form.append('image', image, `page-${page}.jpg`)
  return request<{ ok: boolean }>(visionImageUrl(courseId, sourceId, page), { method: 'POST', body: form })
}

export const getVisionQuote = (courseId: string, sourceId: string, opts: VisionOptions, signal?: AbortSignal) =>
  request<VisionQuote>(`${visionPath(courseId, sourceId)}/quote`, {
    query: { double: Number(opts.double), again: Number(opts.again), pages: opts.pages?.length ? opts.pages.join(',') : undefined },
    signal,
  })

export const startVision = async (courseId: string, sourceId: string, { quote, double, again }: VisionQuote, pages?: number[]) =>
  (await request<{ job: Job }>(`${visionPath(courseId, sourceId)}/start`, { method: 'POST', body: { quote, double, again, ...(pages?.length ? { pages } : {}) } })).job

export const reviewVision = async (courseId: string, sourceId: string, page: number, body: { revision: number; confirmed: boolean; text?: string }) =>
  (await request<{ page: SourcePageView }>(`${visionPath(courseId, sourceId)}/review/${page}`, { method: 'PATCH', body })).page
