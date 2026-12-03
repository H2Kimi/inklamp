import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { llmFromEnv } from './llm.ts'
import { tmpDataDir } from './test-helpers.ts'

test('LLM_BUDGET_YUAN：没设或空着用默认 2；设成 0 就是 0（只走缓存），不会被当成没设；乱写用默认', () => {
  const dir = tmpDataDir()
  try {
    const budget = (v?: string) => llmFromEnv({ DEEPSEEK_API_KEY: 'test-key', ...(v === undefined ? {} : { LLM_BUDGET_YUAN: v }) }, dir).info.budgetYuan
    assert.equal(budget(), 2)
    assert.equal(budget(''), 2)
    assert.equal(budget('0'), 0)
    assert.equal(budget('0.3'), 0.3)
    assert.equal(budget('abc'), 2)
    assert.equal(budget('-1'), 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ============================== 流式：屏蔽 Key 那层不能把回复攒完再交出去 ============================== */

const KEY = 'sk-stream-test-key-1234'
const sseLine = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`
const piece = (text: string) => sseLine({ model: 'deepseek-flash', choices: [{ delta: { content: text } }] })
const ending = sseLine({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) + 'data: [DONE]\n\n'
const enc = new TextEncoder()
const streamReq = (onDelta: (t: string) => void) => ({
  step: 'lesson_turn', promptVersion: 't', system: 's', messages: [{ role: 'user' as const, content: `u${Math.random()}` }], onDelta, noCache: true,
})

test('流式：第一段回复在流结束之前就交给 onDelta（不先读完整个响应）', async () => {
  const dir = tmpDataDir()
  try {
    let firstDelta!: () => void
    const seen = new Promise<void>((r) => (firstDelta = r))
    let deltaBeforeSecondChunk = false
    const send: typeof fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(c) {
            c.enqueue(enc.encode(piece('第一段')))
            // 等 onDelta 收到第一段再发后面的；攒完再交的实现会一直等不到，2 秒后超时
            deltaBeforeSecondChunk = await Promise.race([seen.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 2000))])
            c.enqueue(enc.encode(piece('第二段')))
            c.enqueue(enc.encode(ending))
            c.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    const { client } = llmFromEnv({ DEEPSEEK_API_KEY: KEY }, dir, 0, { fetchImpl: send })
    const got: string[] = []
    const r = await client!.chatStream(streamReq((t) => {
      got.push(t)
      firstDelta()
    }))
    assert.equal(deltaBeforeSecondChunk, true, '第一段在流结束之前到达')
    assert.deepEqual(got, ['第一段', '第二段'])
    assert.equal(r.text, '第一段第二段')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('流式：成功的流边读边屏蔽 Key（Key 被切在两块之间也能换掉）；错误响应读全文屏蔽', async () => {
  const dir = tmpDataDir()
  try {
    let status = 200
    const send: typeof fetch = async () => {
      if (status !== 200) return Response.json({ error: { message: `bad key ${KEY}` } }, { status })
      const body = piece(`回显 ${KEY} 结束`)
      const cut = body.indexOf(KEY) + 7
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode(body.slice(0, cut)))
            c.enqueue(enc.encode(body.slice(cut)))
            c.enqueue(enc.encode(ending))
            c.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const { client } = llmFromEnv({ DEEPSEEK_API_KEY: KEY }, dir, 0, { fetchImpl: send })
    const got: string[] = []
    const r = await client!.chatStream(streamReq((t) => got.push(t)))
    assert.equal(r.text, '回显 [已隐藏] 结束')
    assert.ok(!got.join('').includes(KEY))
    status = 401
    await assert.rejects(client!.chatStream(streamReq(() => {})), (e: Error) => !e.message.includes(KEY) && e.message.includes('[已隐藏]'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('流式：回复到一半断开按「到一半断开」报错并记账，不当成没连上去重试', async () => {
  const dir = tmpDataDir()
  try {
    let requests = 0
    const send: typeof fetch = async () => {
      requests++
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(c) {
            c.enqueue(enc.encode(piece('讲到一半')))
            await new Promise((r) => setTimeout(r, 10))
            c.error(new Error('connection reset'))
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const { client } = llmFromEnv({ DEEPSEEK_API_KEY: KEY }, dir, 0, { fetchImpl: send })
    const got: string[] = []
    await assert.rejects(client!.chatStream(streamReq((t) => got.push(t))), (e: Error & { costYuan?: number; partialText?: string }) => {
      assert.equal(e.name, 'LlmStreamError')
      assert.equal(e.partialText, '讲到一半')
      assert.ok((e.costYuan ?? 0) > 0, '已经开始的流按估算记账')
      return true
    })
    assert.equal(requests, 1)
    assert.deepEqual(got, ['讲到一半'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
