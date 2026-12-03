/** 分析前的报价（GET /api/courses/:id/analyze/quote，M2-B 加的；建课页、资料页的「开始分析」旁边用） */
import { request } from './client'

export interface AnalyzeQuote {
  /** 这次要读的往年卷份数 */
  papers: number
  /** 预计花费（元，偏高估算） */
  expectedYuan: number
  /** 预计用时（秒） */
  seconds: number
  /** 要不要调模型 */
  needsModel: boolean
}

export const getAnalyzeQuote = (courseId: string, signal?: AbortSignal) =>
  request<AnalyzeQuote>(`/api/courses/${encodeURIComponent(courseId)}/analyze/quote`, { signal })
