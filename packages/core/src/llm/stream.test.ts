import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLlmClient, BudgetExceededError, LlmHttpError, LlmStreamError, type UsageRecord } from './client.ts'
import { readSse } from './sse.ts'

/**
 * 假的流式回复。parts：正文分块；usage：最后一块带的用量（DeepSeek 实测把 usage 放在带 finish_reason 的那一块里）；
 * breakAfter：发完前几块后让流出错（模拟中途断开）；status：非 200；throws：fetch 直接失败。
 */
type StreamReply = {
  status?: number
  throws?: boolean
  parts?: string[]
  usage?: object | null
  finish?: string
  breakAfter?: number
  /** usage 单独放在 choices 为空的一块里（OpenAI 的写法） */
  usageSeparate?: boolean
  /** 每块之间插一条 keep-alive 注释，并把 data 行拆开发 */
  ragged?: boolean
}

const enc = new TextEncoder()

function sseBody(r: StreamReply): ReadableStream<Uint8Array> {
  const parts = r.parts ?? []
  const events: string[] = []
  events.push(JSON.stringify({ model: 'deepseek-flash', choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }], usage: null }))
  parts.forEach((p) => events.push(JSON.stringify({ model: 'deepseek-flash', choices: [{ index: 0, delta: { content: p }, finish_reason: null }], usage: null })))
  const usage = r.usage === undefined ? { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 600, prompt_tokens_details: { cached_tokens: 600 } } : r.usage
  if (r.usageSeparate) {
    events.push(JSON.stringify({ model: 'deepseek-flash', choices: [{ index: 0, delta: { content: '' }, finish_reason: r.finish ?? 'stop' }] }))
    events.push(JSON.stringify({ model: 'deepseek-flash', choices: [], usage }))
  } else {
    events.push(JSON.stringify({ model: 'deepseek-flash', choices: [{ index: 0, delta: { content: '' }, finish_reason: r.finish ?? 'stop' }], usage }))
  }
  const chunks: string[] = events.map((e) => `data: ${e}\n\n`)
  chunks.push('data: [DONE]\n\n')
  let i = 0
  // breakAfter = n：发完开头那块和 n 块正文后出错
  const limit = r.breakAfter !== undefined ? r.breakAfter + 1 : Infinity
  return new ReadableStream<Uint8Array>({
    pull(ctl) {
      if (i >= limit) {
        ctl.error(new TypeError('terminated'))
        return
      }
      if (i >= chunks.length) {
        ctl.close()
        return
      }
      const c = chunks[i++]
      if (r.ragged) {
        // 把一个事件拆成两半发，中间夹一条注释
        const mid = Math.floor(c.length / 2)
        ctl.enqueue(enc.encode(': keep-alive\n\n'))
        ctl.enqueue(enc.encode(c.slice(0, mid)))
        ctl.enqueue(enc.encode(c.slice(mid)))
      } else ctl.enqueue(enc.encode(c))
    },
  })
}

function fakeStreamFetch(replies: StreamReply[]) {
  const calls: any[] = []
  const impl = (async (_url: string, init: RequestInit) => {
    calls.push({ url: _url, body: JSON.parse(String(init.body)) })
    const r = replies.shift()
    if (!r) throw new Error('假 fetch 没有更多回复')
    if (r.throws) throw new TypeError('fetch failed')
    if ((r.status ?? 200) !== 200) return new Response(JSON.stringify({ error: { message: `err ${r.status}` } }), { status: r.status })
    return new Response(sseBody(r), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  return { impl, calls }
}

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'llm-stream-test-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const noSleep = async () => {}

const sreq = (over: object = {}) => ({
  step: 'lesson_turn',
  promptVersion: 'v1',
  system: '你是老师',
  messages: [
    { role: 'user' as const, content: '课程：线性代数' },
    { role: 'assistant' as const, content: '我们开始。' },
    { role: 'user' as const, content: '学生回答：-2' },
  ],
  ...over,
})

function mk(dir: string, impl: typeof fetch, extra: object = {}) {
  const recs: UsageRecord[] = []
  const llm = createLlmClient({
    apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: impl, sleep: noSleep,
    replayDelayMs: 0, replayChunkChars: 4, onUsage: (r) => recs.push(r), thinking: 'disabled', ...extra,
  })
  return { llm, recs }
}

test('readSse：拆开的行、注释、多行 data、[DONE] 之后不再读', async () => {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc.encode(': ping\n\ndata: {"a"'))
      c.enqueue(enc.encode(':1}\r\n\r\ndata: x\ndata: y\n\ndata: [DONE]\n\ndata: never\n\n'))
      c.close()
    },
  })
  const got: string[] = []
  await readSse(body, (d) => {
    got.push(d)
    return d === '[DONE]' ? 'stop' : undefined
  })
  assert.deepEqual(got, ['{"a":1}', 'x\ny', '[DONE]'])
})

test('chatStream 正常：边收边回调、请求体、用量与花费、首字延迟', async () => {
  await withDir(async (dir) => {
    const f = fakeStreamFetch([{ parts: ['行列', '式 ', '$\\det A$', '\n@@META {}'], ragged: true }])
    const { llm, recs } = mk(dir, f.impl)
    const deltas: string[] = []
    const r = await llm.chatStream({ ...sreq(), onDelta: (t) => deltas.push(t), temperature: 0.3, maxTokens: 800 })
    assert.equal(r.text, '行列式 $\\det A$\n@@META {}')
    assert.deepEqual(deltas, ['行列', '式 ', '$\\det A$', '\n@@META {}'])
    assert.equal(r.cached, false)
    assert.equal(r.finishReason, 'stop')
    assert.ok(r.firstTokenMs !== null && r.firstTokenMs >= 0)
    const body = f.calls[0].body
    assert.equal(body.stream, true)
    assert.deepEqual(body.stream_options, { include_usage: true })
    assert.deepEqual(body.thinking, { type: 'disabled' })
    assert.equal(body.max_tokens, 800)
    assert.equal(body.temperature, 0.3)
    assert.equal(body.response_format, undefined, '流式文字不发 json_object')
    assert.deepEqual(body.messages.map((m: any) => m.role), ['system', 'user', 'assistant', 'user'])
    // 1000 输入里 600 命中：600×0.04 + 400×2 + 100×8 = 1624 / 1e6
    assert.deepEqual(r.usage, { promptTokens: 1000, completionTokens: 100, cachedPromptTokens: 600, model: 'deepseek-flash' })
    assert.ok(Math.abs(r.costYuan - 0.001624) < 1e-12)
    assert.ok(Math.abs(llm.spentYuan() - 0.001624) < 1e-12)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].ok, true)
    assert.equal(recs[0].requests, 1)
    assert.equal(typeof recs[0].firstTokenMs, 'number')
  })
})

test('chatStream：usage 单独一块（choices 为空）也能取到', async () => {
  await withDir(async (dir) => {
    const f = fakeStreamFetch([{ parts: ['好'], usageSeparate: true, usage: { prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 5 } } }])
    const { llm } = mk(dir, f.impl)
    const r = await llm.chatStream(sreq())
    assert.deepEqual(r.usage, { promptTokens: 10, completionTokens: 1, cachedPromptTokens: 5, model: 'deepseek-flash' })
  })
})

test('chatStream 缓存：第二次按小块回放、不发请求、不花钱；换消息就失效', async () => {
  await withDir(async (dir) => {
    const f = fakeStreamFetch([{ parts: ['第一段讲解', '内容'] }, { parts: ['另一段'] }])
    const a = mk(dir, f.impl)
    await a.llm.chatStream(sreq())
    const b = mk(dir, f.impl) // 新进程也能命中文件缓存
    const deltas: string[] = []
    const r = await b.llm.chatStream({ ...sreq(), onDelta: (t) => deltas.push(t) })
    assert.equal(r.cached, true)
    assert.equal(r.costYuan, 0)
    assert.equal(r.text, '第一段讲解内容')
    assert.deepEqual(deltas, ['第一段讲', '解内容'], '按 4 字一块回放')
    assert.equal(b.llm.spentYuan(), 0)
    assert.equal(b.recs[0].cached, true)
    assert.equal(f.calls.length, 1)
    const msgs = sreq().messages.slice()
    msgs[2] = { role: 'user', content: '学生回答：-3' }
    const r2 = await b.llm.chatStream({ ...sreq(), messages: msgs })
    assert.equal(r2.text, '另一段')
    assert.equal(f.calls.length, 2)
  })
})

test('chatStream：首字之前失败会重试（HTTP 503、网络错误、流开头就断）', async () => {
  await withDir(async (dir) => {
    const waits: number[] = []
    const f = fakeStreamFetch([{ status: 503 }, { throws: true }, { parts: ['不会到这'], breakAfter: 0 }, { parts: ['终于', '好了'] }])
    const { llm, recs } = mk(dir, f.impl, { sleep: async (ms: number) => { waits.push(ms) } })
    const deltas: string[] = []
    const r = await llm.chatStream({ ...sreq(), onDelta: (t) => deltas.push(t) })
    assert.equal(r.text, '终于好了')
    assert.deepEqual(deltas, ['终于', '好了'])
    assert.equal(f.calls.length, 4)
    assert.equal(waits.length, 3)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].requests, 4)
    // 流开头就断的那次服务端可能已按输入计费：花费里多一笔估算
    assert.ok(r.costYuan > 0.001624)
  })
})

test('chatStream：401 不重试', async () => {
  await withDir(async (dir) => {
    const f = fakeStreamFetch([{ status: 401 }, { parts: ['x'] }])
    const { llm, recs } = mk(dir, f.impl)
    await assert.rejects(llm.chatStream(sreq()), (e: unknown) => e instanceof LlmHttpError && e.status === 401)
    assert.equal(f.calls.length, 1)
    assert.equal(recs[0].ok, false)
  })
})

test('chatStream：中途断开不重试，抛 LlmStreamError（带已收到的文字和估算花费），不写缓存', async () => {
  await withDir(async (dir) => {
    const f = fakeStreamFetch([{ parts: ['先讲', '定义', '然后'], breakAfter: 2 }, { parts: ['完整回复'] }])
    const { llm, recs } = mk(dir, f.impl)
    const deltas: string[] = []
    await assert.rejects(llm.chatStream({ ...sreq(), onDelta: (t) => deltas.push(t) }), (e: unknown) => {
      assert.ok(e instanceof LlmStreamError)
      assert.equal(e.partialText, '先讲定义')
      const cost = (e as { costYuan?: number }).costYuan!
      assert.ok(cost > 0, '中途断开也记一笔估算花费')
      return true
    })
    assert.deepEqual(deltas, ['先讲', '定义'])
    assert.equal(f.calls.length, 1, '收到字之后不重试')
    assert.equal(recs.length, 1)
    assert.equal(recs[0].ok, false)
    assert.ok(llm.spentYuan() > 0)
    // 没写缓存：再调一次会发新请求
    const r = await llm.chatStream(sreq())
    assert.equal(r.text, '完整回复')
    assert.equal(f.calls.length, 2)
  })
})

test('chatStream：没有结束标记就断了（流正常关闭但没有 finish_reason）算首字前失败并重试', async () => {
  await withDir(async (dir) => {
    const empty = new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 })
    let n = 0
    const impl = (async () => (n++ === 0 ? empty : new Response(sseBody({ parts: ['好'] }), { status: 200 }))) as unknown as typeof fetch
    const { llm } = mk(dir, impl)
    const r = await llm.chatStream(sreq())
    assert.equal(r.text, '好')
    assert.equal(n, 2)
  })
})

test('chatStream：输出被截断（length）照常返回，但不写缓存', async () => {
  await withDir(async (dir) => {
    const f = fakeStreamFetch([{ parts: ['半截'], finish: 'length' }, { parts: ['完整'] }])
    const { llm } = mk(dir, f.impl)
    const r = await llm.chatStream(sreq())
    assert.equal(r.finishReason, 'length')
    assert.equal(r.text, '半截')
    assert.equal((await llm.chatStream(sreq())).text, '完整')
  })
})

test('chatStream：超预算时一个请求都不发；缓存命中不受影响', async () => {
  await withDir(async (dir) => {
    const f = fakeStreamFetch([{ parts: ['讲解'] }])
    // 先用宽裕的上限写进缓存
    const a = mk(dir, f.impl)
    await a.llm.chatStream({ ...sreq(), maxTokens: 500 })
    // 之前已花 0.999：max_tokens 预留放不下
    const b = mk(dir, f.impl, { budgetYuan: 1, initialSpentYuan: 0.999 })
    await assert.rejects(b.llm.chatStream({ ...sreq(), step: 'other', maxTokens: 500 }), BudgetExceededError)
    assert.equal(f.calls.length, 1)
    assert.equal(b.recs.at(-1)!.ok, false)
    const r = await b.llm.chatStream({ ...sreq(), maxTokens: 500 })
    assert.equal(r.cached, true)
    assert.equal(r.text, '讲解')
  })
})

test('chatStream：调用方取消（signal）不重试，抛 AbortError', async () => {
  await withDir(async (dir) => {
    const ctl = new AbortController()
    const impl = (async (_u: string, init: RequestInit) => {
      ctl.abort()
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    }) as unknown as typeof fetch
    const { llm } = mk(dir, impl)
    await assert.rejects(llm.chatStream({ ...sreq(), signal: ctl.signal }), (e: unknown) => (e as Error).name === 'AbortError')
  })
})
