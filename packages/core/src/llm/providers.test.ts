import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'
import { configureModelKey, modelKeyStore } from '../../../../server/src/model-key.ts'
import { environmentCredential, modelSettings } from '../../../../server/src/llm.ts'
import { analyzedCourse, setup, tmpDataDir } from '../../../../server/src/test-helpers.ts'
import { FALLBACK_PRICE, hasKnownPrice, identifyModelKey, isLocalProvider, modelPreset, modelPrice, normalizeModelKey, PROVIDERS, USD_TO_CNY } from './index.ts'

const MODEL = '/api/llm/model'
const DEEPSEEK_KEY = 'sk-model-testfixture0123'
const CLAUDE_KEY = 'sk-ant-testfixture0123'
const GENERIC = ['deepseek', 'qwen', 'kimi', 'siliconflow']
const OPENAI_STREAM = [
  { model: 'gpt-4.1-mini', choices: [{ index: 0, delta: { content: '可以。' }, finish_reason: null }] },
  { model: 'gpt-4.1-mini', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 4 } },
].map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n'

test('按格式识别 Claude、OpenRouter、Gemini、OpenAI 和智谱，通用 sk 格式只提示候选', () => {
  for (const [key, provider] of [
    ['sk-ant-api03-testfixture0123', 'anthropic'],
    ['sk-or-v1-testfixture0123', 'openrouter'],
    ['AIzaTest_fixture-abcdefghi', 'gemini'],
    ['sk-proj-testfixture0123', 'openai'],
    ['sk-svcacct-testfixture0123', 'openai'],
    ['abcdef0123456.Abcdef1234', 'glm'],
  ]) {
    assert.deepEqual(identifyModelKey(normalizeModelKey(' ' + key + '\n')!), { provider, candidates: [] })
  }
  assert.deepEqual(identifyModelKey(DEEPSEEK_KEY), { provider: null, candidates: GENERIC })
  assert.deepEqual(identifyModelKey('12345678-1234-4abc-8def-123456789012'), { provider: null, candidates: ['doubao'] })
  assert.deepEqual(identifyModelKey('AQ.testfixture0123'), { provider: null, candidates: ['gemini'] })
  assert.deepEqual(identifyModelKey('relay_testfixture0123'), { provider: null, candidates: [] })
  for (const invalid of [undefined, 12345678, '', 'aB-23', 'sk-foo\nbar123', 'sk-假的格式']) assert.equal(normalizeModelKey(invalid), undefined)
})

test('全部预设有默认能力和定价，未知型号用保守价，美元和长输入分档统一换算', () => {
  assert.equal(Object.keys(PROVIDERS).length, 14)
  for (const [name, preset] of Object.entries(PROVIDERS)) {
    if (name === 'custom') continue
    if (isLocalProvider(name)) {
      assert.equal(new URL(preset.baseUrl).hostname, '127.0.0.1')
      assert.equal(modelPrice(name, '自选型号', 1000).output, 0)
      continue
    }
    const id = name as Exclude<keyof typeof PROVIDERS, 'custom'>
    assert.equal(new URL(preset.baseUrl).protocol, 'https:')
    assert.equal(new URL(('keyUrl' in preset && preset.keyUrl) || '').protocol, 'https:')
    assert.ok(modelPreset(id, preset.model))
    assert.ok(preset.visionModel)
    assert.equal(modelPreset(id, preset.visionModel)?.vision, true)
  }
  assert.equal(modelPrice('openai', 'gpt-4.1-mini', 400).output, 1.6 * USD_TO_CNY)
  assert.equal(modelPrice('anthropic', 'claude-haiku-5-5', 100_001).inputWrite1h, USD_TO_CNY)
  assert.equal(modelPrice('qwen', 'qwen3.5-flash', 256_001).output, 12)
  assert.equal(modelPrice('glm', 'glm-4.7-flash', 600).output, 0)
  // 中转站、OpenRouter 上的已知型号按官方价估；陌生型号按兜底价（预设里最贵的一档，不再高到一次读卷子就超过默认上限）
  assert.equal(modelPrice('custom', 'gpt-4.1-mini', 400), PROVIDERS.openai.models['gpt-4.1-mini'].price)
  assert.equal(modelPrice('custom', 'openai/gpt-4o-mini', 400), PROVIDERS.openrouter.models['openai/gpt-4o-mini'].price)
  assert.equal(modelPrice('openrouter', 'anthropic/claude-haiku-5-5', 400).output, 0.5 * USD_TO_CNY)
  assert.equal(modelPrice('custom', 'some-relay-model', 400), FALLBACK_PRICE)
  assert.equal(modelPrice('deepseek', 'deepseek-chat', 400), FALLBACK_PRICE)
  assert.equal(modelPrice('qwen', 'gpt-4.1-mini', 400), FALLBACK_PRICE, '官方服务商只认自己的预设')
  assert.equal(hasKnownPrice('custom', 'gpt-4o-mini'), true)
  assert.equal(hasKnownPrice('custom', 'some-relay-model'), false)
  assert.ok(FALLBACK_PRICE.output <= 100 && FALLBACK_PRICE.inputMiss <= 20)
})

test('识别接口只在本机工作，歧义、错选、非法地址和跨站均无法发出请求', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const requests: string[] = []
  configureModelKey(s.handle.ctx, {}, async (input, init) => {
    requests.push(String(input))
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.method, 'GET')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + DEEPSEEK_KEY)
    return Response.json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '1.23' }], ignored: DEEPSEEK_KEY })
  })
  const { client } = s
  await client.json('GET', MODEL + '/providers', 401, { noCookie: true })
  await client.json('POST', MODEL + '/identify', 403, { origin: 'https://unrelated.test', json: { key: DEEPSEEK_KEY } })
  assert.deepEqual(await client.json('POST', MODEL + '/identify', 200, { json: { key: DEEPSEEK_KEY } }), { provider: null, candidates: GENERIC })
  await client.json('POST', MODEL + '/test', 400, { json: { key: DEEPSEEK_KEY } })
  await client.json('POST', MODEL + '/test', 400, { json: { key: CLAUDE_KEY, provider: 'deepseek' } })
  await client.json('POST', MODEL + '/test', 400, { json: { key: DEEPSEEK_KEY, provider: 'deepseek', baseUrl: 'https://api.deepseek.com.unrelated.test' } })
  await client.json('POST', MODEL + '/test', 400, { json: { key: CLAUDE_KEY, provider: 'anthropic', protocol: 'openai' } })
  await client.json('POST', MODEL + '/test', 400, { json: { key: DEEPSEEK_KEY, provider: 'custom', model: 'example' } })
  await client.json('POST', MODEL + '/test', 400, { json: { key: DEEPSEEK_KEY, provider: 'custom', model: 'example', protocol: 'openai', baseUrl: 'http://nonlocal.test/v1' } })
  await client.json('POST', MODEL + '/test', 400, { json: { key: DEEPSEEK_KEY, provider: 'custom', model: 'example', protocol: 'openai', baseUrl: 'https://example.test/v1?k=' + DEEPSEEK_KEY } })
  assert.deepEqual(requests, [])
  const draft = { key: DEEPSEEK_KEY, provider: 'deepseek' }
  const response = await client.post(MODEL + '/test', draft)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const body = await response.text()
  assert.ok(!body.includes(DEEPSEEK_KEY))
  const result = JSON.parse(body)
  assert.deepEqual(result.balances, [{ currency: 'CNY', total: '1.23' }])
  assert.deepEqual(requests, ['https://api.deepseek.com/user/balance'])
  assert.deepEqual(await client.json('GET', MODEL, 200), { source: 'none' })
  await client.json('POST', MODEL, 409, { json: { ...draft, verification: '旧的测试结果' } })
  await client.json('POST', MODEL, 409, { json: { ...draft, model: 'deepseek-v4-pro', verification: result.verification } })
  const saved = await client.json('POST', MODEL, 200, { json: { ...draft, verification: result.verification } })
  assert.equal(saved.source, 'saved')
  assert.equal(saved.masked, 'sk-…0123')
  assert.ok(!JSON.stringify(saved).includes(DEEPSEEK_KEY))
  assert.equal((await client.get(MODEL)).headers.get('cache-control'), 'no-store')
  // 不带新 Key 的修改可以改模型，不可以改发送目标。
  await client.json('POST', MODEL + '/test', 400, { json: { provider: 'custom', baseUrl: 'https://relay.example.test/v1' } })
  assert.equal(requests.length, 1)
  assert.deepEqual(await client.json('DELETE', MODEL, 200), { source: 'none' })
})

test('自选中转站只使用选定的地址和协议，拒绝把 Key 填进网址或模型名', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const base = 'https://relay.example.test/v1'
  const key = 'relay-testfixture0123'
  const calls: string[] = []
  configureModelKey(s.handle.ctx, {}, async (input, init) => {
    calls.push(String(input))
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('authorization'), 'Bearer ' + key)
    assert.equal(headers.get('x-api-key'), null)
    assert.equal(init?.redirect, 'error')
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, 'gpt-4.1-mini')
    assert.equal(body.stream_options, undefined)
    return new Response(OPENAI_STREAM, { headers: { 'content-type': 'text/event-stream' } })
  })
  const draft = { key, provider: 'custom', protocol: 'openai', baseUrl: base + '/chat/completions/', model: 'gpt-4.1-mini', visionModel: null }
  await s.client.json('POST', MODEL + '/test', 400, { json: { ...draft, baseUrl: base + '/%72elay-testfixture0123' } })
  await s.client.json('POST', MODEL + '/test', 400, { json: { ...draft, model: key } })
  assert.deepEqual(calls, [])
  const result = await s.client.json('POST', MODEL + '/test', 200, { json: draft })
  const saved = await s.client.json('POST', MODEL, 200, { json: { ...draft, verification: result.verification } })
  assert.equal(saved.baseUrl, base)
  assert.equal(saved.provider, 'custom')
  assert.equal(saved.visionModel, null)
  assert.deepEqual(calls, [base + '/chat/completions'])
  assert.ok(!JSON.stringify({ result, saved }).includes(key))
})

test('新版读取旧 DeepSeek 文件并在保存时升级，通用环境变量优先且保留原文件', (t) => {
  const directory = tmpDataDir()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'secrets.json')
  writeFileSync(file, JSON.stringify({ deepseekApiKey: DEEPSEEK_KEY, localPreference: true }))
  const legacy = modelKeyStore(directory, {})
  assert.equal(legacy.credential()?.provider, 'deepseek')
  assert.equal(legacy.credential()?.visionModel, 'deepseek-flash')
  assert.equal(legacy.credential()?.key, DEEPSEEK_KEY)
  legacy.save(DEEPSEEK_KEY)
  const after = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(after).version, 2)
  assert.equal(JSON.parse(after).deepseekApiKey, undefined)
  assert.equal(JSON.parse(after).localPreference, true)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(modelKeyStore(directory, {}).key(), DEEPSEEK_KEY)
  const env = { LLM_API_KEY: CLAUDE_KEY, DEEPSEEK_API_KEY: DEEPSEEK_KEY, LLM_PROVIDER: 'anthropic', LLM_VISION_MODEL: '' }
  const environment = modelKeyStore(directory, env)
  assert.equal(environment.status().source, 'environment')
  assert.equal(environment.credential()?.provider, 'anthropic')
  assert.equal(environment.credential()?.visionModel, null)
  assert.throws(() => environment.clear(), /启动设置/)
  assert.equal(readFileSync(file, 'utf8'), after)
  assert.equal(environmentCredential({ DEEPSEEK_API_KEY: DEEPSEEK_KEY, DEEPSEEK_BASE_URL: 'https://legacy.example.test/v1' })?.baseUrl, 'https://legacy.example.test/v1')
  assert.throws(() => environmentCredential({ LLM_API_KEY: DEEPSEEK_KEY }), /先选择/)
  assert.throws(() => modelSettings({ provider: 'glm', visionModel: 'glm-4.7-flash' }, 'abcdefg.abcdefg'), /不支持图片/)
  legacy.clear()
  assert.ok(existsSync(file))
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { localPreference: true })
})

test('文字和图片分别使用配置的模型，显式停用看图时只给设置提示', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const key = 'glmtest0123.testfixture456'
  const calls: string[] = []
  const send: typeof fetch = async (_, init) => {
    const body = JSON.parse(String(init?.body))
    calls.push(body.model)
    assert.equal(body.response_format, undefined)
    assert.deepEqual(body.thinking, { type: 'disabled' })
    return Response.json({ model: body.model, choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] })
  }
  const env = { LLM_PROVIDER: 'glm', LLM_API_KEY: key }
  configureModelKey(s.handle.ctx, env, send)
  const text = { step: 'test', promptVersion: 'v1', system: '只输出对象', user: '回一句话', validate: (raw: unknown) => raw }
  const picture = { ...text, model: 'deepseek-flash', user: [{ type: 'image' as const, mime: 'image/jpeg' as const, base64: 'AAAA' }] }
  await s.handle.ctx.llm()!.chatJson(text)
  await s.handle.ctx.llm()!.chatJson(picture)
  configureModelKey(s.handle.ctx, { ...env, LLM_VISION_MODEL: '' }, send)
  await assert.rejects(s.handle.ctx.llm()!.chatJson(picture), /当前模型不能识别图片.*glm-4.6v-flash/)
  assert.deepEqual(calls, ['glm-4.7-flash', 'glm-4.6v-flash'])
})

test('连接错误、调用记录和课程包中没有原始 Key', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const { course } = await analyzedCourse(s.client)
  const service = configureModelKey(s.handle.ctx, { LLM_API_KEY: CLAUDE_KEY }, async () => Response.json({
    type: 'error', error: { type: 'authentication_error', message: CLAUDE_KEY },
  }, { status: 401 }))
  const response = await s.client.post(MODEL + '/test', {})
  assert.equal(response.status, 400)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const message = await response.text()
  assert.match(message, /Key 无效/)
  assert.ok(!message.includes(CLAUDE_KEY))
  assert.ok(!JSON.stringify(service.details()).includes(CLAUDE_KEY))
  const call = s.handle.ctx.db.prepare("SELECT model, error FROM llm_calls WHERE step = '连接测试'").get()
  assert.equal(call?.model, 'anthropic:claude-haiku-5-5')
  assert.ok(call?.error && !String(call.error).includes(CLAUDE_KEY))
  const packageResponse = await s.client.get('/api/courses/' + course.id + '/pack')
  assert.equal(packageResponse.status, 200)
  const zip = await JSZip.loadAsync(await packageResponse.arrayBuffer())
  for (const entry of Object.values(zip.files)) {
    assert.ok(!entry.name.includes('secrets'))
    if (!entry.dir) assert.ok(!(await entry.async('string')).includes(CLAUDE_KEY))
  }
})
