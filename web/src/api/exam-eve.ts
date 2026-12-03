import { request } from './client'

interface Estimate { count: number; minutes: number }
export interface ExamEveSummary {
  retest: Estimate & { stuck: number }
  sheet: Estimate & { kind: 'sheet' | 'onepage' }
  firstSteps: Estimate
}

export interface FirstStepPoint {
  id: string
  name: string
  example: {
    source: 'program' | 'checked'
    origin: string
    stem: string
    options?: string[]
    steps: string[]
    answer: string
  } | null
}

export const getExamEve = (id: string, signal: AbortSignal) =>
  request<ExamEveSummary>(`/api/courses/${encodeURIComponent(id)}/exam-eve`, { signal })

export const getFirstSteps = (id: string, signal: AbortSignal) =>
  request<{ points: FirstStepPoint[] }>(`/api/courses/${encodeURIComponent(id)}/first-steps`, { signal })
