import { DAY_MS, HOUR_MS, MINUTE_MS, atLocal, dayKey, startOfNextDay } from './clock.ts'

/** 只有日期时保留考试当天整天。有时刻时，进入窗口按实际经过的 24 小时计算。 */
export function examWindow(examAt: string | null) {
  if (!examAt) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(examAt)) {
    const day = atLocal(examAt)
    if (dayKey(day) !== examAt) return null
    const eve = new Date(day)
    eve.setDate(day.getDate() - 1)
    return { start: eve.getTime(), end: startOfNextDay(day).getTime(), dateOnly: true }
  }
  const end = new Date(examAt).getTime()
  return Number.isFinite(end) ? { start: end - DAY_MS, end, dateOnly: false } : null
}

export interface ExamStage {
  phase: 'regular' | 'eve' | 'over'
  label: string
  /** 下次需要改标题或切换入口的本地时刻。 */
  nextAt?: number
}

export function examStage(examAt: string | null, now: Date): ExamStage {
  const window = examWindow(examAt)
  const time = now.getTime()
  if (!window) return { phase: 'regular', label: '' }
  if (time < window.start) return { phase: 'regular', label: '', nextAt: window.start }
  if (time >= window.end) return { phase: 'over', label: '已考完' }
  const midnight = startOfNextDay(now).getTime()
  if (window.dateOnly) return { phase: 'eve', label: midnight === window.end ? '今天考' : '明天考', nextAt: midnight }
  if (dayKey(new Date(window.end)) === dayKey(new Date(midnight))) {
    return { phase: 'eve', label: '明天考', nextAt: midnight }
  }
  const remaining = window.end - time
  const unit = remaining > HOUR_MS ? HOUR_MS : MINUTE_MS
  const amount = Math.ceil(remaining / unit)
  return { phase: 'eve', label: `还有 ${amount} ${unit === HOUR_MS ? '小时' : '分钟'}`, nextAt: window.end - (amount - 1) * unit }
}

/** 一轮按题排好，已纠正的不再复测；同一档里最近错过的在前。 */
export function examRetests<T extends { courseId: string; questionId: string; status: 'pending' | 'stuck' | 'fixed'; lastAt: string }>(items: T[], courseId: string): T[] {
  return items.filter(item => item.courseId === courseId && item.status !== 'fixed').sort((a, b) =>
    Number(b.status === 'stuck') - Number(a.status === 'stuck') || b.lastAt.localeCompare(a.lastAt) || a.questionId.localeCompare(b.questionId))
}

/** 速览时每个必考点按一分钟估算。 */
export const firstStepsMinutes = (count: number) => count
