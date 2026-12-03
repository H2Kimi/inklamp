import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLlmBudget, createLlmClient, BudgetExceededError, LlmHttpError, LlmValidationError, cacheScope, completionCacheKey, jsonCacheKey } from './client.ts'
import { costYuan, isDeepseekPeak, yuanText } from './pricing.ts'

type Reply = { status?: number; content?: string; finish?: string; usage?: object; headers?: Record<string, string>; throws?: boolean }

/** 假 fetch：按顺序返回预设回复，并记下每次请求体 */
function fakeFetch(replies: Reply[]) {
  const calls: any[] = []
  const impl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({ url: _url, body, headers: init.headers })
    const r = replies.shift()
    if (!r) throw new Error('假 fetch 没有更多回复')
    if (r.throws) throw new TypeError('fetch failed')
    const status = r.status ?? 200
    if (status !== 200) {
      return new Response(JSON.stringify({ error: { message: `err ${status}` } }), { status, headers: r.headers })
    }
    return new Response(
      JSON.stringify({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: r.content ?? '{}' }, finish_reason: r.finish ?? 'stop' }],
        usage: r.usage ?? { prompt_tokens: 1000, completion_tokens: 500, prompt_cache_hit_tokens: 200, completion_tokens_details: { reasoning_tokens: 100 } },
      }),
      { status: 200 },
    )
  }) as unknown as typeof fetch
  return { impl, calls }
}

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'llm-test-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const noSleep = async () => {}

const req = (over: object = {}) => ({
  step: 'test_step',
  promptVersion: 'v1',
  system: '只输出 JSON',
  user: '给我 {"n": 数字}',
  validate: (raw: unknown) => {
    const n = (raw as { n?: unknown }).n
    if (typeof n !== 'number') throw new Error('n 必须是数字')
    return n
  },
  ...over,
})

test('正常调用：请求体、取 JSON、用量与花费', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '```json\n{"n": 7}\n```' }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test/', cacheDir: dir, fetchImpl: f.impl, thinking: 'disabled' })
    const r = await llm.chatJson(req({ temperature: 0 }))
    assert.equal(r.data, 7)
    assert.equal(r.cached, false)
    assert.equal(f.calls[0].url, 'https://x.test/chat/completions')
    assert.equal(f.calls[0].body.model, 'deepseek-flash')
    assert.deepEqual(f.calls[0].body.response_format, { type: 'json_object' })
    assert.deepEqual(f.calls[0].body.thinking, { type: 'disabled' })
    assert.equal(f.calls[0].body.temperature, 0)
    assert.equal((f.calls[0].headers as Record<string, string>).Authorization, 'Bearer k')
    assert.deepEqual(r.usage, { promptTokens: 1000, completionTokens: 500, cachedPromptTokens: 200, model: 'deepseek-flash' })
    // 峰时价：200×0.04 + 800×2 + 500×8 = 5608 / 1e6
    assert.ok(Math.abs(r.costYuan - 0.005608) < 1e-12)
    assert.ok(Math.abs(llm.spentYuan() - 0.005608) < 1e-12)
    const u = llm.usage()
    assert.equal(u.length, 1)
    assert.equal(u[0].reasoningTokens, 100)
    assert.equal(u[0].requests, 1)
  })
})

test('缓存：同样输入第二次不发请求；换 step 或 promptVersion 就失效', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '{"n":1}' }, { content: '{"n":2}' }, { content: '{"n":3}' }])
    const mk = () => createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl })
    const a = mk()
    assert.equal((await a.chatJson(req())).data, 1)
    const b = mk() // 新进程也能命中文件缓存
    const r = await b.chatJson(req())
    assert.equal(r.data, 1)
    assert.equal(r.cached, true)
    assert.equal(r.costYuan, 0)
    assert.equal(b.spentYuan(), 0)
    assert.equal(f.calls.length, 1)
    assert.equal((await b.chatJson(req({ step: 'test_step:run2' }))).data, 2)
    assert.equal((await b.chatJson(req({ promptVersion: 'v2' }))).data, 3)
    assert.equal(f.calls.length, 3)
  })
})

test('思考模式进缓存键；effort 映射成 reasoning_effort', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '{"n":1}' }, { content: '{"n":2}' }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl })
    await llm.chatJson(req())
    const r = await llm.chatJson({ ...req(), thinking: 'low' })
    assert.equal(r.data, 2)
    assert.equal(f.calls[0].body.thinking, undefined)
    assert.deepEqual(f.calls[1].body.thinking, { type: 'enabled' })
    assert.equal(f.calls[1].body.reasoning_effort, 'low')
  })
})

test('校验失败：带原因重试，第二次成功', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '{"n":"七"}' }, { content: '{"n":7}' }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl })
    const r = await llm.chatJson(req())
    assert.equal(r.data, 7)
    assert.equal(f.calls.length, 2)
    const msgs = f.calls[1].body.messages
    assert.equal(msgs.length, 4)
    assert.equal(msgs[2].role, 'assistant')
    assert.equal(msgs[2].content, '{"n":"七"}')
    assert.match(msgs[3].content, /n 必须是数字/)
    // 两次请求的用量都算上
    assert.equal(r.usage.promptTokens, 2000)
    assert.equal(llm.usage()[0].requests, 2)
  })
})

test('校验失败：最多重试 2 次，然后抛 LlmValidationError，不写缓存', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: 'xx' }, { content: '{"n":"a"}' }, { content: '{"m":1}' }, { content: '{"n":1}' }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl })
    await assert.rejects(llm.chatJson(req()), (e: unknown) => {
      assert.ok(e instanceof LlmValidationError)
      assert.equal(e.attempts, 3)
      return true
    })
    assert.equal(f.calls.length, 3)
    assert.equal(llm.usage()[0].ok, false)
    // 没缓存：再调一次会发新请求
    assert.equal((await llm.chatJson(req())).data, 1)
    assert.equal(f.calls.length, 4)
  })
})

test('输出被截断：放大 max_tokens 重试', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '{"n":', finish: 'length' }, { content: '{"n":5}' }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl, maxTokens: 1000 })
    assert.equal((await llm.chatJson(req())).data, 5)
    assert.equal(f.calls[0].body.max_tokens, 1000)
    assert.equal(f.calls[1].body.max_tokens, 2000)
    assert.match(f.calls[1].body.messages.at(-1).content, /截断/)
  })
})

test('429 / 5xx / 网络错误退避重试，遵守 Retry-After', async () => {
  await withDir(async (dir) => {
    const waits: number[] = []
    const f = fakeFetch([
      { status: 429, headers: { 'retry-after': '3' } },
      { status: 503 },
      { throws: true },
      { content: '{"n":9}' },
    ])
    const llm = createLlmClient({
      apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl,
      sleep: async (ms) => { waits.push(ms) },
    })
    assert.equal((await llm.chatJson(req())).data, 9)
    assert.equal(f.calls.length, 4)
    assert.equal(waits.length, 3)
    assert.ok(waits[0] >= 3000, 'Retry-After 3 秒')
    assert.equal(llm.usage()[0].requests, 4)
  })
})

test('重试次数用完就抛错', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ status: 500 }, { status: 500 }, { status: 500 }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl, sleep: noSleep, maxHttpRetries: 2 })
    await assert.rejects(llm.chatJson(req()), (e: unknown) => e instanceof LlmHttpError && e.status === 500)
    assert.equal(f.calls.length, 3)
  })
})

test('401 / 402 直接报错，不重试', async () => {
  for (const status of [401, 402]) {
    await withDir(async (dir) => {
      const f = fakeFetch([{ status }, { content: '{"n":1}' }])
      const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl, sleep: noSleep })
      await assert.rejects(llm.chatJson(req()), (e: unknown) => e instanceof LlmHttpError && e.status === status && !e.retryable)
      assert.equal(f.calls.length, 1)
    })
  }
})

test('花费上限：发请求前按预留检查（输出最多按 4096 预留），结算后累计超出就拦下；缓存命中不受影响', async () => {
  await withDir(async (dir) => {
    const usage = { prompt_tokens: 10_000, completion_tokens: 10_000 } // 0.02 + 0.08 = ¥0.1
    // 上限 ¥0.02：默认 max_tokens=16384 也只按 4096 预留（约 ¥0.033），仍然放不下
    const tight = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: fakeFetch([]).impl, budgetYuan: 0.02 })
    await assert.rejects(tight.chatJson(req({ step: 'big' })), (e: unknown) => {
      assert.ok(e instanceof BudgetExceededError)
      assert.equal(e.message, '这次要用的额度不够（已花 ¥0 / 上限 ¥0.02）')
      assert.ok(e.neededYuan > 0.03 && e.neededYuan < 0.04)
      return true
    })
    // 上限 ¥0.05：按 max_tokens 用满预留时要 ¥0.13，现在能发（读卷子不会被预留挡住）
    const f = fakeFetch([{ content: '{"n":1}', usage }, { content: '{"n":2}', usage }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl, budgetYuan: 0.05 })
    assert.equal((await llm.chatJson(req())).data, 1)
    // 实际花了 ¥0.1（多退少补，超出预留的照记）
    assert.ok(Math.abs(llm.spentYuan() - 0.1) < 1e-9)
    await assert.rejects(llm.chatJson(req({ step: 'other', maxTokens: 1000 })), /这次要用的额度不够（已花 ¥0\.1 \/ 上限 ¥0\.05）/)
    assert.equal(f.calls.length, 1)
    // 已缓存的照样能取
    assert.equal((await llm.chatJson(req())).data, 1)
  })
})

test('花费上限可以改：setLimit 立即对之后的请求生效', async () => {
  await withDir(async (dir) => {
    const budget = createLlmBudget(0.01, 0.009)
    const f = fakeFetch([{ content: '{"n":1}', usage: { prompt_tokens: 100, completion_tokens: 100 } }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl, budget })
    await assert.rejects(llm.chatJson(req({ maxTokens: 200 })), BudgetExceededError)
    assert.equal(budget.limitYuan?.(), 0.01)
    budget.setLimit?.(5)
    assert.equal((await llm.chatJson(req({ maxTokens: 200 }))).data, 1)
    assert.equal(f.calls.length, 1)
  })
})

test('花费上限跨进程：initialSpentYuan 计入累计；失败的调用在错误上带已花的钱', async () => {
  await withDir(async (dir) => {
    const usage = { prompt_tokens: 1000, completion_tokens: 1000 } // 0.002 + 0.008 = ¥0.01
    const f = fakeFetch([{ content: '{"n":"x"}', usage }, { content: '{"n":"y"}', usage }, { content: '{"n":"z"}', usage }])
    const llm = createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl, budgetYuan: 1, initialSpentYuan: 0.97, sleep: noSleep })
    assert.equal(llm.spentYuan(), 0.97)
    // 之前已花 0.97：默认 max_tokens 的预留（输出按 4096 算，约 ¥0.033）放不下
    await assert.rejects(llm.chatJson(req()), BudgetExceededError)
    assert.equal(f.calls.length, 0)
    // 小请求能发；三次都没过校验 → 错误上带三次的花费
    await assert.rejects(llm.chatJson(req({ maxTokens: 500 })), (e: unknown) => {
      assert.ok(e instanceof LlmValidationError)
      assert.ok(Math.abs((e as { costYuan?: number }).costYuan! - 0.03) < 1e-9)
      return true
    })
    assert.equal(f.calls.length, 3)
  })
})

test('自定义单价与图片输入', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '{"n":3}', usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } }])
    const llm = createLlmClient({
      apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl,
      defaultModel: 'my-model', prices: { 'my-model': { inputHit: 0, inputMiss: 1.5, output: 3 } },
    })
    const r = await llm.chatJson(req({ user: [{ type: 'text', text: '看图' }, { type: 'image', mime: 'image/png', base64: 'AAAA' }] }))
    assert.equal(r.costYuan, 1.5)
    const content = f.calls[0].body.messages[1].content
    assert.deepEqual(content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } })
  })
})

test('缓存内容不再通过校验时重新请求', async () => {
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '{"n":1}' }, { content: '{"n":2}' }])
    const mk = () => createLlmClient({ apiKey: 'k', baseUrl: 'https://x.test', cacheDir: dir, fetchImpl: f.impl })
    await mk().chatJson(req())
    const strict = (raw: unknown) => {
      const n = (raw as { n: number }).n
      if (n < 2) throw new Error('太小')
      return n
    }
    assert.equal((await mk().chatJson(req({ validate: strict }))).data, 2)
    assert.equal(f.calls.length, 2)
  })
})

test('估价与峰谷', () => {
  const p = { inputHit: 0.04, inputMiss: 2, output: 8 }
  assert.equal(costYuan({ promptTokens: 1e6, completionTokens: 1e6, cachedPromptTokens: 1e6 }, p), 8.04)
  // 2026-12-01 是周二；北京时间 10:00 峰时、13:00 闲时、周六闲时
  assert.equal(isDeepseekPeak(new Date('2026-12-01T02:00:00Z')), true)
  assert.equal(isDeepseekPeak(new Date('2026-12-01T05:00:00Z')), false)
  assert.equal(isDeepseekPeak(new Date('2026-12-05T02:00:00Z')), false)
})

test('缓存键：DeepSeek 不带连接范围（和 M1 的键一样），其他服务商带；jsonCacheKey 和客户端实际用的键一致', async () => {
  await withDir(async (dir) => {
    const r = req()
    // M1 的键：step、promptVersion、model、system、user，再加思考设置
    const m1 = completionCacheKey(r, 'deepseek-flash', r.user, 'disabled')
    assert.equal(cacheScope('deepseek', 'openai', 'https://api.deepseek.com'), undefined)
    assert.equal(jsonCacheKey({ provider: 'deepseek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', thinking: 'disabled' }, r, 'deepseek-flash'), m1)
    // 用 M1 的键写进缓存：新版 DeepSeek 客户端直接命中，不发请求
    const ds = createLlmClient({
      apiKey: 'k', baseUrl: 'https://api.deepseek.com', provider: 'deepseek', cacheDir: dir, thinking: 'disabled', fetchImpl: fakeFetch([{ content: '{"n":7}' }]).impl,
    })
    assert.equal((await ds.chatJson(r)).cached, false)
    const again = createLlmClient({ apiKey: 'k', baseUrl: 'https://api.deepseek.com', cacheDir: dir, thinking: 'disabled', fetchImpl: fakeFetch([]).impl })
    assert.equal((await again.chatJson(r)).cached, true, '旧的无服务商客户端（M1）和新的 DeepSeek 客户端共用缓存')
    // 其他服务商：键里带服务商、协议和地址；思考设置不发也不进键
    const conn = { provider: 'qwen' as const, protocol: 'openai' as const, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/', thinking: 'disabled' as const }
    const qk = jsonCacheKey(conn, r, 'qwen3.5-flash')
    assert.notEqual(qk, completionCacheKey(r, 'qwen3.5-flash', r.user))
    const f = fakeFetch([{ content: '{"n":8}' }])
    const qw = createLlmClient({ apiKey: 'k', baseUrl: conn.baseUrl, provider: 'qwen', cacheDir: dir, thinking: 'disabled', fetchImpl: f.impl })
    await qw.chatJson({ ...r, model: 'qwen3.5-flash' })
    assert.equal(f.calls[0].body.thinking, undefined)
    const { FileCache } = await import('./cache.ts')
    assert.ok(await new FileCache(dir).get(qk), '报价算出的键能查到客户端写下的缓存')
  })
})

test('给学生看的金额', () => {
  assert.equal(yuanText(2), '¥2')
  assert.equal(yuanText(0.5), '¥0.5')
  assert.equal(yuanText(0.1226), '¥0.12')
  assert.equal(yuanText(0.001), '不到 ¥0.01')
  assert.equal(yuanText(0), '¥0')
})

test('OpenAI 新一代模型：用 max_completion_tokens、不传温度；老模型和其他服务商照旧', async () => {
  const { isModernOpenAiModel } = await import('./client.ts')
  assert.equal(isModernOpenAiModel('gpt-6.2-sol'), true)
  assert.equal(isModernOpenAiModel('gpt-5-mini'), true)
  assert.equal(isModernOpenAiModel('o3'), true)
  assert.equal(isModernOpenAiModel('gpt-4.1-mini'), false)
  await withDir(async (dir) => {
    const f = fakeFetch([{ content: '{"n":7}' }, { content: '{"n":7}' }])
    const mk = (model: string) => createLlmClient({ apiKey: 'k', baseUrl: 'https://api.openai.com/v1', provider: 'openai', defaultModel: model, cacheDir: dir, fetchImpl: f.impl, fallbackPrice: { input: 1, output: 1, cachedInput: 1 } as never })
    await mk('gpt-6.2-sol').chatJson(req({ temperature: 0.4, maxTokens: 900 }))
    assert.equal(f.calls[0].body.max_completion_tokens, 900)
    assert.equal(f.calls[0].body.max_tokens, undefined)
    assert.equal(f.calls[0].body.temperature, undefined)
    await mk('gpt-4.1-mini').chatJson(req({ temperature: 0.4, maxTokens: 900, step: 'other' }))
    assert.equal(f.calls[1].body.max_tokens, 900)
    assert.equal(f.calls[1].body.temperature, 0.4)
  })
})
