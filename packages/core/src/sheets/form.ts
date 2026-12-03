/**
 * 考试形式：卷头读到的写法 → 闭卷 / 半开卷 / 开卷。读不出来返回 null（让学生选一次）。
 */
import type { ExamForm } from './types.ts'

export const EXAM_FORM_TEXT: Record<ExamForm, string> = { closed: '闭卷', half: '半开卷', open: '开卷' }

export function parseExamForm(text: string | null | undefined): ExamForm | null {
  if (!text) return null
  const t = text.replace(/\s+/g, '')
  // 「半开卷」「半闭卷」都是可以带一张纸的那种
  if (/半开卷|半闭卷|开卷.{0,4}(?:一页|一张|A4)/i.test(t)) return 'half'
  if (/开卷/.test(t) && !/闭卷/.test(t)) return 'open'
  if (/闭卷/.test(t)) return 'closed'
  return null
}

export function isExamForm(x: unknown): x is ExamForm {
  return x === 'closed' || x === 'half' || x === 'open'
}
