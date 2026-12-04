// 六个独立后端共用计费账本。预留在事务内完成，重启后仍保留没有拿到用量的请求。
import { DatabaseSync } from 'node:sqlite'
import { statfsSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { llm } from '@exam/core'
import { readCompletion, readCompletionEvent } from '@exam/core/llm/protocol.ts'
import { livePrice, liveRelay, worstCharge, type Selection } from '../live.ts'

export function diskCheck(dir: string) {
  const s = statfsSync(dir)
  if (s.bavail * s.bsize < 400 * 1024 ** 2) throw new Error('剩余磁盘不足 400 MB，走查暂停')
}

function readLimit(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) throw new Error('走查额度须为有限正数')
  return n
}

export class Meter {
  db: DatabaseSync
  round: string
  run: string
  course: string
  dir: string
  limit: number
  openaiLimit: number
  blocked = ''
  pending = new Set<Promise<void>>()
  constructor(file: string, round: string, run: string, course: string, budget = process.env.WALK_ROUND_BUDGET_YUAN,
    openaiBudget = process.env.WALK_OPENAI_BUDGET_YUAN) {
    this.limit = readLimit(budget, round === 'deepseek' ? 5 : Infinity)
    this.openaiLimit = readLimit(openaiBudget, Infinity)
    this.db = new DatabaseSync(file)
    this.dir = dirname(file)
    this.db.exec(`PRAGMA busy_timeout=10000;
      CREATE TABLE IF NOT EXISTS charges(id INTEGER PRIMARY KEY, round TEXT, run TEXT, course TEXT, role TEXT, model TEXT,
      at INTEGER, status INTEGER, reserve REAL, yuan REAL, input INTEGER, output INTEGER, hit INTEGER, writes INTEGER);
      CREATE TABLE IF NOT EXISTS sending(id INTEGER PRIMARY KEY, until INTEGER)`)
    this.round = round
    this.run = run
    this.course = course
  }

  private reserve(role: string, selection: Selection, amount: number): number | bigint | 'wait' | 'limit' {
    const db = this.db, now = Date.now()
    db.exec('BEGIN IMMEDIATE')
    try {
      const caps = [{ limit: this.limit, where: 'round=?', value: this.round, name: '本轮' }]
      // 现场计价只接受 OpenAI 和 deepseek-* 型号。两个任课轮次中的 GPT 学生、裁判也占同一额度。
      if (selection.provider === 'openai') caps.push({ limit: this.openaiLimit, where: 'model NOT LIKE ?', value: 'deepseek-%', name: 'GPT' })
      for (const cap of caps) {
        if (!Number.isFinite(cap.limit)) continue
        const row = db.prepare(`SELECT COALESCE(SUM(COALESCE(yuan,reserve)),0) AS total,
          COALESCE(SUM(CASE WHEN yuan IS NULL AND until>? THEN reserve ELSE 0 END),0) AS sending
          FROM charges LEFT JOIN sending USING(id) WHERE ${cap.where}`).get(now, cap.value)!
        if (Number(row.total) + amount > cap.limit) {
          db.exec('COMMIT')
          if (Number(row.total) - Number(row.sending) + amount <= cap.limit) return 'wait'
          this.blocked = `${cap.name}合计预留将超过 ${cap.limit} 元`
          return 'limit'
        }
      }
      const id = db.prepare('INSERT INTO charges(round,run,course,role,model,at,reserve) VALUES(?,?,?,?,?,?,?)')
        .run(this.round, this.run, this.course, role, selection.model, now, amount).lastInsertRowid
      db.prepare('INSERT INTO sending VALUES(?,?)').run(id, now + 75_000)
      db.exec('COMMIT')
      return id
    } catch (e) { db.exec('ROLLBACK'); throw e }
  }

  transport(role: string, selection: Selection, network: typeof fetch = fetch): typeof fetch {
    return async (url, init) => {
      const target = new URL(String(url))
      // 配了中转站时，DeepSeek 型号只放行中转站的地址（见 live.ts 的 liveRelay）
      const relay = selection.provider === 'deepseek' ? liveRelay() : undefined
      const allowed = relay ? relay.base.origin : new URL(llm.PROVIDERS[selection.provider].baseUrl).origin
      if (target.origin !== allowed || target.username || target.password ||
          !target.pathname.endsWith('/chat/completions')) throw new Error('模型请求离开了选定的连接')
      try { diskCheck(this.dir) } catch (e) {
        this.blocked = e instanceof Error ? e.message : '无法检查剩余磁盘'
        return Response.json({ error: { message: this.blocked } }, { status: 402 })
      }
      const body = String(init?.body)
      const max = worstCharge(body, selection, 16_384)
      const db = this.db, start = Date.now()
      let reservation = this.reserve(role, selection, max)
      while (reservation === 'wait') {
        // 其他课还在生成，等实际扣费释放预留，再判断这一题能不能出。
        await delay(250, undefined, { signal: init?.signal ?? undefined })
        reservation = this.reserve(role, selection, max)
      }
      if (reservation === 'limit') {
        return Response.json({ error: { message: this.blocked } }, { status: 402 })
      }
      const id = reservation, release = () => db.prepare('DELETE FROM sending WHERE id=?').run(id)
      let response: Response
      try { response = await network(url, { ...init, redirect: 'error' }) }
      catch (e) { release(); throw e }
      db.prepare('UPDATE charges SET status=? WHERE id=?').run(response.status, id)
      if (!response.ok) {
        // 明确拒收的请求没有生成。服务端故障的扣费未知，保留预留。
        if (response.status >= 400 && response.status < 500) db.prepare('UPDATE charges SET yuan=0 WHERE id=?').run(id)
        if (response.status === 401 || response.status === 402 || response.status === 403) {
          const error = response.status === 403
            ? await response.clone().json().catch(() => null) as { error?: { code?: unknown } } | null : null
          const reason = { 401: '拒绝本次凭证', 402: '账户余额不足',
            403: error?.error?.code === 'insufficient_user_quota' ? '可用额度不足以预留本次生成' : '拒绝当前模型请求' }[response.status]
          this.blocked = `${selection.provider} ${reason}（${response.status}）`
        }
        release()
        return response
      }
      const record = async () => {
        const copy = response.clone()
        let counts: llm.TokenCounts | undefined
        const accept = (c?: Partial<llm.TokenCounts>) => {
          if (c?.promptTokens !== undefined && c.completionTokens !== undefined) counts = { ...c, promptTokens: c.promptTokens, completionTokens: c.completionTokens }
        }
        if (copy.headers.get('content-type')?.includes('text/event-stream') && copy.body) {
          await llm.readSse(copy.body, line => {
            if (line === '[DONE]') return 'stop'
            accept(readCompletionEvent('openai', JSON.parse(line))?.counts)
          })
        } else accept(readCompletion('openai', await copy.json())?.counts)
        if (!counts) return
        const price = livePrice(selection)
        const offPeak = selection.provider === 'deepseek' && !llm.isDeepseekPeak(new Date(start)) && !llm.isDeepseekPeak(new Date())
        const yuan = llm.costYuan(counts, price) * (offPeak ? 0.5 : 1)
        db.prepare('UPDATE charges SET yuan=?,input=?,output=?,hit=?,writes=? WHERE id=?').run(yuan,
          counts.promptTokens, counts.completionTokens, counts.cachedPromptTokens ?? 0, counts.cacheWriteTokens ?? 0, id)
      }
      // 旁读用量，产品收到的流保持原来的到达顺序与首字时间。
      const work = record().catch(() => { /* 流中断或用量缺失时保留整笔预留 */ }).finally(release)
      this.pending.add(work)
      void work.finally(() => this.pending.delete(work))
      return response
    }
  }
  async close() { await Promise.all(this.pending); this.db.close() }
}
