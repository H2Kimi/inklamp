import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate as nextTick } from 'node:timers/promises'
import type { LlmContentPart } from '../types.ts'
import { createLlmClient, costYuan, LlmHttpError, modelPrice, PROVIDERS, type Protocol } from './index.ts'
import { configureModelKey } from '../../../../server/src/model-key.ts'
import { analyzedCourse, setup } from '../../../../server/src/test-helpers.ts'
import { savePlan, saveSyllabus } from '../../../../server/src/lessons/store.ts'
import { pointsHash } from '../tutor/syllabus.ts'

const ANTHROPIC_KEY = 'sk-ant-test-only-local-fake'
const OPENAI_KEY = 'sk-proj-test-only-local-fake'
const ANTHROPIC_MODEL = PROVIDERS.anthropic.model
const OPENAI_MODEL = PROVIDERS.openai.model
const IMAGE_DATA = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/m5sAAAAASUVORK5CYII='
const IMAGE: LlmContentPart[] = [{ type: 'text', text: '转写图片' }, { type: 'image', mime: 'image/png', base64: IMAGE_DATA }]
const OPENAI_USAGE = {
  prompt_tokens: 60, completion_tokens: 12, total_tokens: 72,
  prompt_tokens_details: { cached_tokens: 8 }, completion_tokens_details: { reasoning_tokens: 0 },
}
const ANTHROPIC_INPUT = {
  input_tokens: 50, cache_read_input_tokens: 6, cache_creation_input_tokens: 11,
  cache_creation: { ephemeral_5m_input_tokens: 8, ephemeral_1h_input_tokens: 3 },
}

const jsonReq = {
  step: 'test', promptVersion: 'test-v1', system: '只输出 JSON。', user: '试一下', maxTokens: 128,
  validate: (raw: unknown) => raw,
}
const streamReq = {
  ...jsonReq, step: 'lesson_turn', system: '课堂稳定前缀',
  messages: [{ role: 'user' as const, content: '开始上课' }],
}

function cacheDirectory(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'ecw-model-protocol-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function sendJson(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(data))
}

async function fakeProvider(t: TestContext, protocol: Protocol, handle: (res: ServerResponse, body: any) => void | Promise<void>) {
  const failures: unknown[] = []
  const server = createServer(async (req: IncomingMessage, res) => {
    try {
      assert.equal(req.method, 'POST')
      assert.equal(req.headers['content-type'], 'application/json')
      if (protocol === 'anthropic') {
        assert.equal(req.url, '/v1/messages')
        assert.equal(req.headers['anthropic-version'], '2023-06-01')
        assert.equal(req.headers['x-api-key'], ANTHROPIC_KEY)
        assert.equal(req.headers.authorization, undefined)
      } else {
        assert.equal(req.url, '/v1/chat/completions')
        assert.equal(req.headers.authorization, 'Bearer ' + OPENAI_KEY)
        assert.equal(req.headers['x-api-key'], undefined)
      }
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      await handle(res, body)
    } catch (error) {
      failures.push(error)
      if (res.headersSent) res.destroy()
      else sendJson(res, { error: '假服务器收到意外请求' }, 500)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    assert.deepEqual(failures, [])
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port + '/v1'
}

// 根据官方 Chat Completion 示例保留普通、分块和最后的独立用量块。
// 2026-12-02 查阅 https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
function openAiReply(res: ServerResponse, content: string) {
  sendJson(res, {
    id: 'chatcmpl-test', object: 'chat.completion', created: 1796140800, model: OPENAI_MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content, refusal: null }, finish_reason: 'stop', logprobs: null }],
    usage: OPENAI_USAGE,
  })
}

function openAiStream(res: ServerResponse, parts: string[]) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (choices: unknown[], usage: unknown = null) => {
    res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1796140800, model: OPENAI_MODEL, choices, usage,
    }) + '\r\n\r\n')
  }
  send([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }])
  for (const content of parts) send([{ index: 0, delta: { content }, finish_reason: null }])
  send([{ index: 0, delta: {}, finish_reason: 'stop' }])
  send([], OPENAI_USAGE)
  res.end('data: [DONE]\r\n\r\n')
}

// 根据官方 Messages 示例发送命名事件、开始用量、累积用量和结束标记。
// 2026-12-02 查阅 https://platform.claude.com/docs/en/build-with-claude/streaming
function anthropicMessage(content: unknown[], output: number, stop: string | null) {
  return {
    id: 'msg-test', type: 'message', role: 'assistant', model: ANTHROPIC_MODEL,
    content, stop_reason: stop, stop_sequence: null, usage: { ...ANTHROPIC_INPUT, output_tokens: output },
  }
}

async function anthropicStream(res: ServerResponse, parts: string[]) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = async (type: string, data: unknown = {}) => {
    const frame = Buffer.from('event: ' + type + '\r\ndata: ' + JSON.stringify({ type, ...data as object }) + '\r\n\r\n')
    const middle = Math.floor(frame.length / 2)
    res.write(frame.subarray(0, middle))
    await nextTick()
    res.write(frame.subarray(middle))
  }
  await send('message_start', { message: anthropicMessage([], 1, null) })
  await send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  await send('ping')
  for (const text of parts) await send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
  await send('content_block_stop', { index: 0 })
  await send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 50, output_tokens: 12 } })
  await send('message_stop')
  res.end()
}

test('OpenAI 兼容假服务器验证普通、图片、流式和独立用量块', async (t) => {
  const baseUrl = await fakeProvider(t, 'openai', (res, body) => {
    assert.equal(body.model, OPENAI_MODEL)
    assert.equal(body.thinking, undefined)
    assert.equal(body.reasoning_effort, undefined)
    assert.equal(body.messages[0].role, 'system')
    if (body.stream) {
      assert.deepEqual(body.stream_options, { include_usage: true })
      assert.equal(body.response_format, undefined)
      openAiStream(res, ['第一段', '和第二段'])
    } else {
      assert.deepEqual(body.response_format, { type: 'json_object' })
      if (Array.isArray(body.messages[1].content)) {
        assert.deepEqual(body.messages[1].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,' + IMAGE_DATA } })
      }
      openAiReply(res, '{"text":"完成"}')
    }
  })
  const client = createLlmClient({ baseUrl, cacheDir: cacheDirectory(t), apiKey: OPENAI_KEY, provider: 'openai', maxHttpRetries: 0 })
  const regular = await client.chatJson({ ...jsonReq, thinking: 'max' })
  const image = await client.chatJson({ ...jsonReq, user: IMAGE })
  const pieces: string[] = []
  const stream = await client.chatStream({ ...streamReq, onDelta: (text) => pieces.push(text) })
  assert.deepEqual(regular.data, { text: '完成' })
  assert.deepEqual(image.usage, { promptTokens: 60, completionTokens: 12, cachedPromptTokens: 8, model: OPENAI_MODEL, provider: 'openai' })
  assert.deepEqual(stream.usage, image.usage)
  assert.equal(stream.costYuan, costYuan(image.usage, modelPrice('openai', OPENAI_MODEL, 60)))
  assert.deepEqual(pieces, ['第一段', '和第二段'])
})

test('Claude 假服务器验证普通校验重试、图片、稳定前缀和流式缓存用量', async (t) => {
  let attempts = 0
  const baseUrl = await fakeProvider(t, 'anthropic', async (res, body) => {
    assert.equal(body.model, ANTHROPIC_MODEL)
    assert.equal(body.response_format, undefined)
    assert.equal(body.stream_options, undefined)
    assert.equal(body.temperature, undefined)
    assert.deepEqual(body.thinking, { type: 'disabled' })
    assert.ok(body.messages.every((message: { role: string }) => message.role !== 'system'))
    if (body.stream) {
      assert.deepEqual(body.system, [{ type: 'text', text: streamReq.system, cache_control: { type: 'ephemeral' } }])
      assert.deepEqual(body.messages[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMAGE_DATA } })
      await anthropicStream(res, ['第一段', '和第二段'])
    } else {
      assert.equal(body.system, jsonReq.system)
      const content = body.messages[0].content
      if (Array.isArray(content)) {
        assert.deepEqual(content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMAGE_DATA } })
        sendJson(res, anthropicMessage([{ type: 'text', text: '{"text":"图片"}' }], 12, 'end_turn'))
        return
      }
      attempts++
      const good = attempts > 1
      if (good) assert.match(body.messages.at(-1).content, /缺文字/)
      sendJson(res, anthropicMessage([{ type: 'text', text: good ? '{"text":"完成"}' : '{}' }], 12, 'end_turn'))
    }
  })
  const client = createLlmClient({ baseUrl, cacheDir: cacheDirectory(t), apiKey: ANTHROPIC_KEY, provider: 'anthropic', promptCache: true, maxHttpRetries: 0 })
  const regular = await client.chatJson({ ...jsonReq, thinking: 'max', temperature: 0, validate(raw) {
    const text = raw && typeof raw === 'object' && 'text' in raw ? raw.text : null
    if (typeof text !== 'string') throw new Error('缺文字')
    return text
  } })
  const image = await client.chatJson({ ...jsonReq, user: IMAGE })
  const parts: string[] = []
  const stream = await client.chatStream({ ...streamReq, messages: [{ role: 'user', content: IMAGE }], onDelta: (part) => parts.push(part) })
  assert.equal(attempts, 2)
  assert.equal(regular.data, '完成')
  assert.deepEqual(image.data, { text: '图片' })
  assert.deepEqual(stream.usage, {
    model: ANTHROPIC_MODEL, provider: 'anthropic', promptTokens: 67, completionTokens: 12, cachedPromptTokens: 6,
    cacheWriteTokens: 11, cacheWrite1hTokens: 3,
  })
  assert.equal(stream.usage.completionTokens, 12)
  assert.equal(regular.usage.promptTokens, 134)
  assert.equal(regular.costYuan, stream.costYuan * 2)
  const rates = modelPrice('anthropic', ANTHROPIC_MODEL, 67)
  assert.equal(stream.costYuan, (50 * rates.inputMiss + 6 * rates.inputHit + 8 * rates.inputWrite! + 3 * rates.inputWrite1h! + 12 * rates.output) / 1e6)
  assert.deepEqual(parts, ['第一段', '和第二段'])
})

for (const protocol of ['openai', 'anthropic'] as const) {
  test(protocol + ' 假服务器区分 401、429 和余额不足，流式和普通请求不泄露 Key', async (t) => {
    const key = protocol === 'openai' ? OPENAI_KEY : ANTHROPIC_KEY
    let failure: 'auth' | 'limit' | 'balance' = 'auth'
    let calls = 0
    const baseUrl = await fakeProvider(t, protocol, (res) => {
      calls++
      if (protocol === 'anthropic') {
        const type = { auth: 'authentication_error', limit: 'rate_limit_error', balance: 'invalid_request_error' }[failure]
        const message = failure === 'balance' ? 'Your credit balance is too low to access the Anthropic API.' : '拒绝当前请求'
        sendJson(res, { type: 'error', error: { type, message: message + ' ' + key }, request_id: 'req-test' }, { auth: 401, limit: 429, balance: 400 }[failure])
      } else {
        const code = { auth: 'invalid_api_key', limit: 'rate_limit_exceeded', balance: 'insufficient_quota' }[failure]
        sendJson(res, { error: { code, message: '拒绝当前请求 ' + key, type: failure === 'balance' ? 'insufficient_quota' : 'invalid_request_error', param: null } }, failure === 'auth' ? 401 : 429)
      }
    })
    const logs: string[] = []
    const client = createLlmClient({ provider: protocol, baseUrl, apiKey: key, cacheDir: cacheDirectory(t), maxHttpRetries: 1, sleep: async () => {}, log: (line) => logs.push(line) })
    for (const streaming of [false, true]) {
      for (const [kind, expected, retries] of [['auth', 401, 0], ['limit', 429, 1], ['balance', 402, 0]] as const) {
        failure = kind
        const before = calls
        await assert.rejects(streaming ? client.chatStream(streamReq) : client.chatJson(jsonReq), (error: unknown) => {
          assert.ok(error instanceof LlmHttpError)
          assert.equal(error.status, expected)
          assert.ok(!error.message.includes(key))
          assert.match(error.message, /\[已隐藏\]/)
          return true
        })
        assert.equal(calls - before, retries + 1)
      }
    }
    assert.equal(logs.length, 2)
    assert.ok(!JSON.stringify({ logs, records: client.usage() }).includes(key))
  })
}

test('本地模型缓存按服务商区分，跨事件回显的 Key 在输出和缓存里已遮住', async (t) => {
  let requests = 0
  const baseUrl = await fakeProvider(t, 'openai', (res, body) => {
    requests++
    if (body.stream) openAiStream(res, ['答案是 ', OPENAI_KEY.slice(0, 11), OPENAI_KEY.slice(11), '。'])
    else openAiReply(res, JSON.stringify({ text: OPENAI_KEY }))
  })
  const cacheDir = cacheDirectory(t)
  const options = { apiKey: OPENAI_KEY, baseUrl, cacheDir, defaultModel: OPENAI_MODEL, replayDelayMs: 0, maxHttpRetries: 0 }
  for (const provider of ['openai', 'custom'] as const) {
    const client = createLlmClient({ ...options, provider })
    const normal = await client.chatJson(jsonReq)
    assert.equal(normal.cached, false)
    assert.deepEqual(normal.data, { text: '[已隐藏]' })
    const first = await client.chatStream(streamReq)
    assert.equal(first.cached, false)
    assert.equal(first.text, '答案是 [已隐藏]。')
    const repeat = await client.chatStream(streamReq)
    assert.equal(repeat.cached, true)
    assert.equal(repeat.text, first.text)
  }
  assert.equal(requests, 4)
  const entries = readdirSync(cacheDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  assert.equal(entries.length, 4)
  assert.ok(entries.every((entry) => !readFileSync(join(entry.parentPath, entry.name), 'utf8').includes(OPENAI_KEY)))
})

test('上游重定向不能把 Claude 的 Key 带到另一个地址', async (t) => {
  let followed = 0
  const target = createServer((request, response) => {
    followed++
    response.writeHead(204)
    response.end()
  })
  target.listen(0, '127.0.0.1')
  await once(target, 'listening')
  t.after(() => new Promise<void>((resolve) => target.close(() => resolve())))
  const address = target.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = await fakeProvider(t, 'anthropic', (res) => {
    res.writeHead(307, { Location: 'http://127.0.0.1:' + address.port + '/v1/messages' })
    res.end()
  })
  const client = createLlmClient({ provider: 'anthropic', baseUrl, apiKey: ANTHROPIC_KEY, cacheDir: cacheDirectory(t), maxHttpRetries: 0 })
  await assert.rejects(client.chatJson(jsonReq), /无法连接/)
  await assert.rejects(client.chatStream(streamReq), /无法连接/)
  assert.equal(followed, 0)
})

test('课堂通过实际配置入口和 Claude 假服务器流式完成一轮并记录服务商', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const { course } = await analyzedCourse(s.client)
  const path = '/api/courses/' + course.id
  const { points } = await s.client.json('GET', path + '/points', 200)
  const active = points.filter((point: { tier: string }) => point.tier !== 'none')
  const id = 'l_fake_protocol'
  const now = new Date().toISOString()
  const pointIds = active.map((point: { id: string }) => point.id)
  const db = s.handle.ctx.db
  saveSyllabus(db, course.id, { version: 1, chapters: [{ title: '第一章', lessons: [
    { id, no: 1, title: '第一课', kind: 'exam', pointIds, prereqs: [], goal: '会算', keywords: ['线性代数'] },
  ] }] }, pointsHash(active), 'pack', now)
  savePlan(db, course.id, id, { version: 1, lessonId: id, segments: [
    { key: 's1', kind: 'concept', title: '看例子', goal: '会算', keywords: ['线性代数'], pointIds, family: null },
  ] }, 'pack', now)
  const baseUrl = await fakeProvider(t, 'anthropic', async (res, body) => {
    assert.equal(body.stream, true)
    assert.equal(typeof body.system, 'string')
    assert.ok(body.messages.length > 0)
    await anthropicStream(res, ['先代入 $x=1$。', '再看一次代入。', '\n@@META {"quiz":{"stem":"把三加六，和是多少？","answers":["9"]},"options":["1","2"]}'])
  })
  configureModelKey(s.handle.ctx, { LLM_API_KEY: ANTHROPIC_KEY, LLM_PROVIDER: 'anthropic' }, (input, init) => {
    assert.equal(String(input), 'https://api.anthropic.com/v1/messages')
    return fetch(baseUrl + '/messages', init)
  })
  const opened = await s.client.json('POST', path + '/lessons/' + id + '/sessions', 201, { json: {} })
  const response = await s.client.post('/api/lessons/sessions/' + opened.session.id + '/turns', { action: 'start' })
  assert.equal(response.status, 200)
  const stream = await response.text()
  assert.ok((stream.match(/^event: delta$/gm) ?? []).length >= 2)
  const done = /^event: done\ndata: (.*)$/m.exec(stream)
  assert.ok(done)
  assert.equal(JSON.parse(done[1]).turn.text, '先代入 $x=1$。再看一次代入。\n\n把三加六，和是多少？')
  assert.deepEqual(JSON.parse(done[1]).turn.meta.options, [])
  assert.doesNotMatch(stream, /@@META|\u0022answers\u0022/)
  assert.ok(!stream.includes(ANTHROPIC_KEY))
  const call = db.prepare("SELECT model, cost_yuan FROM llm_calls WHERE step = 'lesson_turn'").get()
  assert.equal(call?.model, 'anthropic:' + ANTHROPIC_MODEL)
  assert.ok(Number(call?.cost_yuan) > 0)
})
