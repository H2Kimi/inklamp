/**
 * 这台浏览器记住的「今天能学几小时 / 几点开始 / 几点睡」（计划页设置，首页和练习页请求计划时带上同样的值）。
 * 只是方便：存在 localStorage，读写失败（隐私模式等）就用默认值。
 */
import type { PlanQuery } from '../api'

export const DEFAULT_BUDGET_MIN = 180
/** 没设过几点睡时按 23:00（睡前 1 小时不排新课） */
export const DEFAULT_BEDTIME = '23:00'
/** 后端没给开始时间时从 08:00 排（已经过了就从现在排）；界面上显示它 */
export const DEFAULT_START = '08:00'

const LS_BUDGET = 'ecw.plan.budgetMin'
const LS_BEDTIME = 'ecw.plan.bedtime'
const LS_START = 'ecw.plan.startTime'

function readLs(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeLs(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* 隐私模式等：不记 */
  }
}

/** 今天可学分钟数（0–720），没设过就是 180 */
export function readBudgetMin(): number {
  const raw = readLs(LS_BUDGET)
  const n = Number(raw)
  return raw !== null && Number.isFinite(n) && n >= 0 && n <= 720 ? n : DEFAULT_BUDGET_MIN
}

/** 睡觉时间 'HH:MM'，没设过按 23:00 */
export function readBedtime(): string {
  const s = readLs(LS_BEDTIME)
  return s && /^\d{2}:\d{2}$/.test(s) ? s : DEFAULT_BEDTIME
}

/** 几点开始学 'HH:MM'，没设过是 null（后端按 08:00；已经过了就从现在排） */
export function readStartTime(): string | null {
  const s = readLs(LS_START)
  return s && /^\d{2}:\d{2}$/.test(s) ? s : null
}

export function writeStartTime(s: string | null) {
  writeLs(LS_START, s)
}

export function writeBudgetMin(min: number) {
  writeLs(LS_BUDGET, String(min))
}

export function writeBedtime(s: string | null) {
  writeLs(LS_BEDTIME, s)
}

/** 请求今天计划时用的参数：getPlan(planQuery(), signal) */
export function planQuery(): PlanQuery {
  const bedtime = readBedtime()
  const startTime = readStartTime()
  return { budgetMin: readBudgetMin(), ...(bedtime ? { bedtime } : {}), ...(startTime ? { startTime } : {}) }
}
