/**
 * 首页「下一步」的一个候选（M2-G）：离考试 3 天以内、今天还没做完自测单的课 → 「做一遍自测单」。
 * 只读 GET /sheet/status（不调模型）；离考试远的课不请求。离考试最近的课优先。
 */
import { type Course, getSelfTestStatus } from '../../api'
import { useApi } from '../../api/hooks'
import { daysUntil } from '../../lib/date'
import { link } from '../../lib/router'
import { sheetStepMeta } from './text'

/** 离考试几天以内给这个候选 */
export const SHEET_STEP_DAYS = 3

export interface SheetStep {
  course: string
  title: string
  meta: string
  verb: string
  href: string
}

export function useSheetStep(courses: Course[] | undefined): SheetStep | null {
  const soon = (courses ?? [])
    .filter((c) => c.counts.points > 0 && c.examAt)
    .map((c) => ({ c, d: daysUntil(c.examAt) }))
    .filter((x): x is { c: Course; d: number } => x.d !== null && x.d >= 0 && x.d <= SHEET_STEP_DAYS)
    .sort((a, b) => a.d - b.d)
  const key = soon.map((x) => x.c.id).join(',')
  const st = useApi((s) => Promise.all(soon.map((x) => getSelfTestStatus(x.c.id, s))), [key], { enabled: !!key })
  if (!st.data || st.data.length !== soon.length) return null
  for (const [i, x] of soon.entries()) {
    const s = st.data[i]
    if (s.groups !== null && s.markedToday >= s.groups) continue
    return { course: x.c.name, title: '做一遍自测单', meta: sheetStepMeta(x.d, s.groups), verb: '开始自测', href: link.sheet(x.c.id) }
  }
  return null
}
