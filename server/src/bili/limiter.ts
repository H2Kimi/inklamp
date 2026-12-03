/**
 * 限速：全局一个队列，同一时间只发一个请求，上一个请求结束到下一个开始至少隔 intervalMs。
 * B 站接口非官方，请求太密会被风控（412），所以所有对 B 站的请求都走同一个 Limiter。
 */

export type Sleep = (ms: number) => Promise<void>

export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export class Limiter {
  intervalMs: number
  private sleep: Sleep
  private clock: () => number
  private tail: Promise<unknown> = Promise.resolve()
  private lastEnd = Number.NEGATIVE_INFINITY

  constructor(intervalMs: number, opts: { sleep?: Sleep; clock?: () => number } = {}) {
    this.intervalMs = intervalMs
    this.sleep = opts.sleep ?? realSleep
    this.clock = opts.clock ?? (() => Date.now())
  }

  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.tail.then(async () => {
      const wait = this.lastEnd + this.intervalMs - this.clock()
      if (wait > 0) await this.sleep(wait)
      try {
        return await fn()
      } finally {
        this.lastEnd = this.clock()
      }
    })
    this.tail = p.catch(() => undefined)
    return p
  }
}

/** BILI_INTERVAL_MS：请求间隔（毫秒），不低于 1000，默认 1100 */
export function intervalFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.BILI_INTERVAL_MS)
  return Number.isFinite(n) && n >= 1000 ? Math.min(n, 60_000) : 1100
}

/** 进程里共用的一个队列 */
export const sharedLimiter = new Limiter(intervalFromEnv())
