/**
 * 考场计时（纯函数，时间都用 ISO 字符串，方便存库和测试注入时钟）。
 * - 开考后一直走，暂停时停；暂停次数和时长记进成绩单
 * - 浏览器每隔一会儿保存一次（心跳）。很久没收到（页面关了、电脑睡了）就当作从最后一次保存起暂停了（自动暂停），
 *   关着的时间不算，回来接着做
 * - 用完了（含关着的时候本来就该到点的）就是时间到，自动交卷
 */
import type { ExamClock } from './types.ts'

/** 多久没收到保存就算页面关了（浏览器每 15 秒存一次；后台标签页的定时器最慢一分钟一次） */
export const AUTO_PAUSE_SEC = 120

const ms = (iso: string) => new Date(iso).getTime()
const secBetween = (a: string, b: string) => Math.max(0, (ms(b) - ms(a)) / 1000)

export function newClock(limitSec: number): ExamClock {
  return { limitSec, usedSec: 0, runningSince: null, lastSeenAt: null, pauses: [] }
}

export function startClock(c: ExamClock, now: string): ExamClock {
  if (c.runningSince) return c
  return { ...c, runningSince: now, lastSeenAt: now }
}

/** 到现在一共用了多少秒（不超过限时） */
export function usedAt(c: ExamClock, now: string): number {
  const run = c.runningSince ? secBetween(c.runningSince, now) : 0
  return Math.min(c.limitSec, c.usedSec + run)
}

export const remainingAt = (c: ExamClock, now: string) => Math.max(0, c.limitSec - usedAt(c, now))

export function touchClock(c: ExamClock, now: string): ExamClock {
  return { ...c, lastSeenAt: now }
}

export function pauseClock(c: ExamClock, now: string, auto = false): ExamClock {
  if (!c.runningSince) return c
  return {
    ...c,
    usedSec: usedAt(c, now),
    runningSince: null,
    pauses: [...c.pauses, { from: now, ...(auto ? { auto: true as const } : {}) }],
  }
}

export function resumeClock(c: ExamClock, now: string): ExamClock {
  if (c.runningSince) return c
  const pauses = c.pauses.map((p, i) => (i === c.pauses.length - 1 && !p.to ? { ...p, to: now } : p))
  return { ...c, pauses, runningSince: now, lastSeenAt: now }
}

/** 交卷：停表，没结束的暂停记到现在 */
export function stopClock(c: ExamClock, now: string): ExamClock {
  const used = usedAt(c, now)
  const pauses = c.pauses.map((p, i) => (i === c.pauses.length - 1 && !p.to ? { ...p, to: now } : p))
  return { ...c, usedSec: used, runningSince: null, pauses }
}

/**
 * 每次读写这套卷之前先结算：
 * - 很久没收到保存：只算到最后一次保存，之后算自动暂停（auto_pause）
 * - 用完了：timeout（用时记成限时，调用方接着自动交卷）
 */
export function settleClock(c: ExamClock, now: string, autoPauseSec = AUTO_PAUSE_SEC): { clock: ExamClock; event: 'none' | 'auto_pause' | 'timeout' } {
  if (!c.runningSince) return { clock: c, event: 'none' }
  const seen = c.lastSeenAt && ms(c.lastSeenAt) > ms(c.runningSince) ? c.lastSeenAt : c.runningSince
  const gone = secBetween(seen, now) > autoPauseSec
  const cutoff = gone ? seen : now
  const used = c.usedSec + secBetween(c.runningSince, cutoff)
  if (used >= c.limitSec) {
    // 到点的那一刻
    const at = new Date(ms(c.runningSince) + (c.limitSec - c.usedSec) * 1000).toISOString()
    return { clock: stopClock({ ...c }, at < now ? at : now), event: 'timeout' }
  }
  if (gone) return { clock: pauseClock(c, cutoff, true), event: 'auto_pause' }
  return { clock: c, event: 'none' }
}

/**
 * 已经过了截止时间多少秒（还没到点、没在走表时为 0）。时间到自动交卷前，浏览器最后几秒的作答在一个宽限内照收。
 * 截止时间同 settleClock：开始走表的时刻加上剩下的限时（页面关着、自动暂停算在内也一样）。
 */
export function overdueSec(c: ExamClock, now: string): number {
  if (!c.runningSince) return 0
  const deadline = ms(c.runningSince) + (c.limitSec - c.usedSec) * 1000
  return Math.max(0, (ms(now) - deadline) / 1000)
}

/**
 * 暂停次数和总时长（还没结束的暂停算到 now）。count / sec 含全部暂停；awayCount / awaySec 是其中页面关着的（自动暂停）
 */
export function pauseStats(c: ExamClock, now: string): { count: number; sec: number; awayCount: number; awaySec: number } {
  let sec = 0
  let awaySec = 0
  for (const p of c.pauses) {
    const d = secBetween(p.from, p.to ?? now)
    sec += d
    if (p.auto) awaySec += d
  }
  return { count: c.pauses.length, sec: Math.round(sec), awayCount: c.pauses.filter((p) => p.auto).length, awaySec: Math.round(awaySec) }
}
