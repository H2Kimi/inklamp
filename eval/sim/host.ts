// 在系统分配的端口上挂载与正式入口相同的 Hono 应用。登录、导入和上课都经过网络栈。
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import { getRequestListener } from '@hono/node-server'
import { math, type llm, type LlmClient } from '@exam/core'
import { createApp } from '../../server/src/app.ts'
import { resolveConfig } from '../../server/src/config.ts'
import { getSession } from '../../server/src/lessons/store.ts'
import type { SessionState } from '../../server/src/lessons/session.ts'
import { startupLoginLink } from '../../server/src/login.ts'
import { configureModelKey } from '../../server/src/model-key.ts'
import { backgroundIdle } from '../../server/src/lessons/prefetch.ts'
import { questionTrials, type QuestionMode } from '../../server/src/lessons/question-mode.ts'

export type TeacherSample = Pick<llm.ChatStreamResult, 'text' | 'firstTokenMs' | 'cached'> & { step?: string; finishReason?: string }
interface BackendModel {
  env: NodeJS.ProcessEnv
  send: typeof fetch
  questionMode?: QuestionMode
  observe?: (reply: TeacherSample) => void
}
export async function openClassroom(dataDir: string, model: LlmClient | BackendModel, transport: typeof fetch) {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const origin = `http://127.0.0.1:${port}`
  let handle: ReturnType<typeof createApp> | undefined
  const close = async () => {
    if (handle) await backgroundIdle(handle.ctx)
    const stopped = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await stopped
    handle?.close()
  }
  try {
    const config = resolveConfig({}, { dataDir, port, webDist: null, clipPrefetch: false, autoSyllabus: false })
    const now = () => new Date('2026-12-02T04:00:00Z')
    handle = createApp({ config, llm: 'env' in model ? null : model, now })
    if ('env' in model) {
      configureModelKey(handle.ctx, model.env, model.send)
      if (model.questionMode) questionTrials.set(handle.ctx, model.questionMode)
      const client = handle.ctx.llm() as LlmClient & llm.LlmStreamClient
      if (!client) throw new Error('老师模型未接通')
      const observe = model.observe
      if (observe) handle.ctx.setLlm({ ...client, async chatStream(req: llm.ChatStreamRequest) {
        const start = performance.now()
        let first: number | null = null
        try {
          const result = await client.chatStream({ ...req, onDelta(text) {
            if (first === null && text) first = Math.round(performance.now() - start)
            req.onDelta?.(text)
          } })
          observe({ ...result, step: req.step })
          return result
        } catch (e) {
          if (e instanceof Error && 'partialText' in e && typeof e.partialText === 'string') observe({ text: e.partialText, step: req.step, firstTokenMs: first, cached: false })
          throw e
        }
      } } as LlmClient & llm.LlmStreamClient)
    }
    server.on('request', getRequestListener(handle.app.fetch))
    const { link } = startupLoginLink(handle.ctx.db, config, now())
    if (new URL(link).origin !== origin) throw new Error('登录地址不属于临时课堂')
    const login = await transport(link, { redirect: 'manual' })
    const cookie = login.headers.get('set-cookie')?.split(';')[0]
    if (login.status !== 302 || !cookie) throw new Error('未能登录临时课堂')
    const request = (path: string, body?: unknown, submissionId?: string) => {
      const url = new URL(path, origin)
      if (url.origin !== origin) throw new Error('课堂请求离开了本次临时服务')
      return transport(url, { method: body === undefined ? 'GET' : 'POST', headers: {
        ...(submissionId ? { 'Idempotency-Key': submissionId, Prefer: 'return=minimal' } : {}),
        origin, cookie, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(100_000) })
    }
    // 裁判按服务器保存的题号独立核算。模型学生只能看到 studentPage 选出的正文和题干。
    const db = handle.ctx.db
    function reference(sid: string, checkId: string) {
      const state = getSession<SessionState>(db, sid)?.state
      const check = state?.checks.find(c => c.id === checkId)
      if (!check) throw new Error('题号缺少程序核算依据')
      const original = check.anchor === 'original' ? state?.anchor : undefined
      const variant = !original && check.family ? math.variantFamily(check.family)!.make(check.seed) : undefined
      const reference = original?.reference ?? variant?.params.answerContent ?? ''
      const path = state?.gates?.[check.segmentKey]?.path
      const answer = check.step === undefined ? original?.answer ?? variant?.answer : path?.items[check.step]?.answer
      if (!answer) throw new Error('当前单步缺少核算依据')
      const input = answer.type === 'scalar' || answer.type === 'text' ? String(answer.value)
        : answer.type === 'matrix' ? answer.rows.map(r => r.join(',')).join(';')
        : answer.type === 'choice' ? answer.keys.join('') : reference
      return { reference: check.step === undefined ? reference : JSON.stringify(answer), input,
        ...(answer.type === 'scalar' ? { scalar: String(answer.value) } : {}) }
    }
    function excerpts(sid: string) {
      const session = getSession<SessionState>(db, sid)
      if (!session) throw new Error('未取得本课资料摘录')
      return session.state.excerpts
    }
    return { request, reference, excerpts, close }
  } catch (e) {
    await close()
    throw e
  }
}
export type Classroom = Awaited<ReturnType<typeof openClassroom>>

// 导入和开课各固定一次随机值，让公开样本的例题和私有检查题可回放。登录凭据始终随机。
export async function fixedFixtureId<T>(id: string, operation: () => Promise<T>): Promise<T> {
  const fixtureId = crypto.createHash('sha256').update(id).digest('hex').slice(0, 12)
  const original = crypto.randomUUID
  let first = true
  const next = mock.method(crypto, 'randomUUID', () => {
    if (!first) return original()
    first = false
    return `00000000-0000-4000-8000-${fixtureId}`
  })
  syncBuiltinESMExports()
  try { return await operation() }
  finally { next.mock.restore(); syncBuiltinESMExports() }
}
