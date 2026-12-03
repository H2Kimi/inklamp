/**
 * 本地时间工具。
 * 「当天」「次日」「就寝时间」都按运行进程的本地时区算（本地部署，和学生电脑的时区一致）。
 * 测试里用 process.env.TZ 固定时区。
 */

export const MINUTE_MS = 60_000
export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000

/** 只有日期的考试时间按这个钟点算（不知道几点考时的默认值） */
export const DEFAULT_EXAM_CLOCK = '09:00'

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/
const HHMM = /^(\d{1,2}):(\d{2})$/

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 本地日期键 YYYY-MM-DD */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 本地钟点 HH:MM */
export function clockOf(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function parseDayKey(key: string): { y: number; m: number; d: number } {
  const m = DATE_ONLY.exec(key)
  if (!m) throw new Error(`日期格式应为 YYYY-MM-DD：${key}`)
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }
}

function parseClock(hhmm: string): { h: number; min: number } {
  const m = HHMM.exec(hhmm.trim())
  if (!m) throw new Error(`时间格式应为 HH:MM：${hhmm}`)
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 24 || min > 59) throw new Error(`时间超出范围：${hhmm}`)
  return { h, min }
}

/** 本地日期 + 钟点 → Date */
export function atLocal(key: string, hhmm = '00:00'): Date {
  const { y, m, d } = parseDayKey(key)
  const { h, min } = parseClock(hhmm)
  return new Date(y, m - 1, d, h, min, 0, 0)
}

/** 钟点的小时数（用来判断就寝时间是否跨过零点） */
export function clockHour(hhmm: string): number {
  return parseClock(hhmm).h
}

/** 解析 ISO 时间；只有日期时按本地 DEFAULT_EXAM_CLOCK（JS 默认会当成 UTC 零点，这里避开） */
export function parseInstant(s: string): Date {
  if (DATE_ONLY.test(s)) return atLocal(s, DEFAULT_EXAM_CLOCK)
  const t = new Date(s)
  if (Number.isNaN(t.getTime())) throw new Error(`无法解析的时间：${s}`)
  return t
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0)
}

export function startOfNextDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0)
}

export function addMinutes(d: Date, min: number): Date {
  return new Date(d.getTime() + min * MINUTE_MS)
}

/** 两个本地日期相差的日历天数（b − a），不受夏令时影响 */
export function dayDiff(a: string, b: string): number {
  const pa = parseDayKey(a)
  const pb = parseDayKey(b)
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / DAY_MS)
}

export function daysBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / DAY_MS
}
