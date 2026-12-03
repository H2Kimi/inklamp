/**
 * 日期小工具（一律按本地时区）。
 * 考试时间 examAt 是 'YYYY-MM-DD' 或 'YYYY-MM-DDTHH:MM'（不带时区 = 本地时间），null = 还不知道。
 */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const pad = (n: number) => String(n).padStart(2, '0')

/** 解析后端给的日期 / 时间。只有日期时取本地当天 0 点（不要用 new Date('YYYY-MM-DD')，那是 UTC） */
export function parseLocal(s: string): Date | null {
  const m = DATE_ONLY.exec(s)
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** 今天（本地）YYYY-MM-DD */
export function todayStr(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 距离某天还有几个自然日（今天 = 0，过去为负）；解析不了返回 null */
export function daysUntil(s: string | null | undefined, now = new Date()): number | null {
  if (!s) return null
  const d = parseLocal(s)
  if (!d) return null
  return Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000)
}

/** 「1月7日」；离今天超过半年且不在今年时带年份；带时间时加「 14:00」 */
export function formatDay(s: string, now = new Date()): string {
  const d = parseLocal(s)
  if (!d) return s
  const far = Math.abs(startOfDay(d) - startOfDay(now)) > 183 * 86_400_000
  const year = far && d.getFullYear() !== now.getFullYear() ? `${d.getFullYear()}年` : ''
  const time = DATE_ONLY.test(s) ? '' : ` ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${year}${d.getMonth() + 1}月${d.getDate()}日${time}`
}

/** 「12月1日 周二」 */
export function formatDayWithWeek(d = new Date()): string {
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`
}

/** 作答时间等：今天显示「14:05」，今年显示「12月1日 14:05」，否则带年份 */
export function formatDateTime(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (startOfDay(d) === startOfDay(now)) return hm
  const y = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}年`
  return `${y}${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

/** 侧栏 / 页头用的考试倒计时文字；没定考试时间返回 null */
export function examCountdown(examAt: string | null, now = new Date()): string | null {
  const n = daysUntil(examAt, now)
  if (n === null) return null
  if (n > 0) return `还有 ${n} 天`
  if (n === 0) return '今天考试'
  return '已考完'
}
