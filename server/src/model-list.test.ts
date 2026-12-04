import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import { configureModelKey, modelKeyStore } from './model-key.ts'
import { setup } from './test-helpers.ts'

const path = '/api/llm/models'
const key = 'inklamp-list-example'
const draft = { provider: 'custom', protocol: 'openai', key }

async function relay(t: TestContext, handler: RequestListener) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

async function app(t: TestContext) {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  configureModelKey(s.handle.ctx, {})
  return s
}

test('中转站目录用 Bearer，只填域名补 /v1，筛掉不能保存的名称并按用途排序', async t => {
  const s = await app(t)
  const chat = ['deepseek-chat', 'doubao-lite', 'gemini-flash', 'glm-4', 'gpt-4o', 'kimi-k2', 'moonshot-v1', 'qwen-vl', 'vendor/claude']
  const other = ['a-custom', 'model-2', 'model-10']
  const nonChat = ['dall-e-3', 'deepseek-reranker', 'gemini-flash-image', 'gpt-image-1', 'moderation', 'qwen-embedding', 'tts-1', 'whisper-1']
  const models = [...chat, ...other, ...nonChat]
  let requests = 0
  const baseUrl = await relay(t, (req, res) => {
    requests++
    assert.equal(req.method, 'GET')
    assert.equal(req.url, '/v1/models')
    assert.ok(req.headers.authorization === 'Bearer ' + key)
    assert.equal(req.headers['x-api-key'], undefined)
    assert.equal(req.headers.accept, 'application/json')
    const data = [...models].reverse().map(id => ({ id }))
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
      data: [...data, { id: ' gpt-4o ' }, null, { id: '' }, { id: 2 }, { name: 'display' },
        { id: 'a'.repeat(201) }, { id: '多行\n名称' }, { id: 'model-' + key }],
    }))
  })
  const r = await s.client.post(path, { ...draft, baseUrl })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await r.json(), { models })
  assert.equal(requests, 1)
  assert.deepEqual(await s.client.json('GET', '/api/llm/model', 200), { source: 'none' })
  assert.equal(s.handle.ctx.db.prepare('SELECT COUNT(*) AS n FROM llm_calls').get()?.n, 0)
})

test('Anthropic 目录用专用请求头，按同一地址翻页，完整消息地址沿用原路径', async t => {
  const { client } = await app(t)
  const paths: string[] = []
  const baseUrl = await relay(t, (req, res) => {
    assert.equal(req.method, 'GET')
    assert.ok(req.headers['x-api-key'] === key)
    assert.equal(req.headers['anthropic-version'], '2023-06-01')
    assert.equal(req.headers.authorization, undefined)
    paths.push(req.url!)
    const more = !req.url!.includes('?')
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      data: more ? [{ id: 'claude-b' }] : [{ id: 'claude-a' }, { id: 'claude-b' }],
      has_more: more, last_id: more ? 'claude-b' : 'claude-a',
    }))
  })
  for (const [address, prefix] of [[baseUrl + '/', '/v1'], [baseUrl + '/gateway/messages/', '/gateway']]) {
    const result = await client.post(path, { ...draft, protocol: 'anthropic', baseUrl: address })
    assert.deepEqual(await result.json(), { models: ['claude-a', 'claude-b'] })
    assert.deepEqual(paths.splice(0), [prefix + '/models', prefix + '/models?after_id=claude-b'])
  }
})

test('上游状态转成短提示，忽略回显 Key 的错误正文', async t => {
  const { client } = await app(t)
  let status = 0
  const baseUrl = await relay(t, (_, res) => res.writeHead(status).end(key))
  for (const [upstream, local, hint] of [
    [401, 400, /Key 不对/], [403, 400, /Key 不对/], [400, 400, /地址不对/],
    [404, 400, /请手填/], [405, 400, /请手填/], [429, 429, /稍后再试/], [503, 502, /连不上/],
  ] as const) {
    status = upstream
    const result = await client.post(path, { ...draft, baseUrl })
    assert.equal(result.status, local)
    const { error } = await result.json()
    assert.ok(!error.includes(key))
    assert.match(error, hint)
  }
})

test('网页、损坏的 JSON、空目录和错误的数据结构都能退回手填', async t => {
  const { client } = await app(t)
  let mime = '', body = ''
  const baseUrl = await relay(t, (_, res) => res.writeHead(200, { 'Content-Type': mime }).end(body))
  for ([mime, body] of [
    ['text/html', JSON.stringify({ data: [{ id: 'gpt-4o' }] })], ['application/jsonp', '{}'],
    ['application/json', '{' + key], ['application/json', '{"data":[]}'], ['application/json', 'null'],
    ['application/json', JSON.stringify({ error: key })],
  ]) {
    const result = await client.post(path, { ...draft, baseUrl })
    assert.equal(result.status, 400)
    const { error } = await result.json()
    assert.ok(!error.includes(key))
    assert.match(error, /请手填/)
  }
})

test('模型目录按声明长度和实际收到的分块限制大小', async t => {
  const { client } = await app(t)
  let declare = true
  const baseUrl = await relay(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', ...(declare && { 'Content-Length': 5 * 1024 * 1024 }) })
    res.write('{"data":[{"id":"gpt-4o"}],"padding":"')
    if (!declare) {
      const chunk = Buffer.alloc(64 * 1024, 97)
      for (let i = 0; i < 65; i++) res.write(chunk)
      res.end('"}')
    }
  })
  for (declare of [true, false]) {
    const result = await client.post(path, { ...draft, baseUrl })
    assert.equal(result.status, 502)
    assert.match((await result.json()).error, /太大.*手填/)
  }
})

test('模型目录读到一半停住，也会在十秒超时', async t => {
  const { client } = await app(t)
  const baseUrl = await relay(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' }).write('{"data":[')
  })
  const result = await client.post(path, { ...draft, baseUrl })
  assert.equal(result.status, 502)
  assert.match((await result.json()).error, /超时/)
})

test('模型目录拒绝跨站跳转，两种协议都不会把 Key 发给跳转目标', async t => {
  const { client } = await app(t)
  let hits = 0
  const target = await relay(t, (_, res) => { hits++; res.end() })
  const baseUrl = await relay(t, (_, res) => res.writeHead(307, { location: target + '/' + key }).end())
  for (const protocol of ['openai', 'anthropic']) {
    const result = await client.post(path, { ...draft, baseUrl, protocol })
    assert.equal(result.status, 400)
    const { error } = await result.json()
    assert.ok(!error.includes(key))
    assert.match(error, /地址不对/)
  }
  assert.equal(hits, 0)
})

test('省略 Key 可换型号，旧地址逐字沿用，改服务商、地址或协议须重贴 Key', async t => {
  const s = await app(t)
  const paths: string[] = []
  const origin = await relay(t, (req, res) => {
    assert.ok(req.headers.authorization === 'Bearer ' + key)
    paths.push(req.url!)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[{"id":"gpt-4o"}]}')
  })
  for (const suffix of ['/v1', '']) {
    const baseUrl = origin + suffix
    modelKeyStore(s.dataDir, {}).saveCredential({ provider: 'custom', protocol: 'openai', baseUrl,
      model: 'old', visionModel: null, promptCache: false, key })
    configureModelKey(s.handle.ctx, {})
    assert.deepEqual(await s.client.json('POST', path, 200, { json: {} }), { models: ['gpt-4o'] })
    await s.client.json('POST', path, 200, { json: { provider: 'custom', protocol: 'openai', baseUrl } })
    for (const changed of [{ protocol: 'anthropic' }, { baseUrl: origin + '/other' },
      { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' }]) {
      const { error } = await s.client.json('POST', path, 400, { json: changed })
      assert.match(error, /重新粘贴 Key/)
    }
    assert.deepEqual(paths.splice(0), [suffix + '/models', suffix + '/models'])
    assert.equal((await s.client.json('GET', '/api/llm/model', 200)).model, 'old')
  }
})

test('模型列表沿用本机登录、来源和服务商地址校验', async t => {
  const { client } = await app(t)
  let hits = 0
  const baseUrl = await relay(t, (_, res) => { hits++; res.end() })
  const json = { ...draft, baseUrl }
  await client.json('POST', path, 401, { json, noCookie: true })
  await client.json('POST', path, 403, { json, origin: 'https://example.test' })
  await client.json('POST', path, 403, { json, host: 'example.test' })
  for (const body of [{}, { ...json, provider: 'openrouter' }, { ...json, baseUrl: baseUrl + '/' + key },
    { ...json, baseUrl: 'http://example.test' }, { ...json, protocol: 'unknown' }, { ...json, key: '' }]) {
    const { error } = await client.json('POST', path, 400, { json: body })
    assert.ok(!error.includes(key))
  }
  assert.equal(hits, 0)
})

test('OpenRouter 使用预设的目录地址，兼容带 JSON 后缀的媒体类型', async t => {
  const s = await app(t)
  const origin = await relay(t, (req, res) => {
    assert.equal(req.url, '/api/v1/models')
    assert.ok(req.headers.authorization === 'Bearer ' + key)
    res.writeHead(200, { 'Content-Type': 'application/vnd.catalog+json' }).end('{"data":[{"id":"openai/gpt-4.1-mini"}]}')
  })
  configureModelKey(s.handle.ctx, {}, (url, init) => {
    const target = new URL(String(url))
    assert.equal(target.origin, 'https://openrouter.ai')
    return fetch(origin + target.pathname, init)
  })
  const result = await s.client.post(path, { provider: 'openrouter', key })
  assert.deepEqual(await result.json(), { models: ['openai/gpt-4.1-mini'] })
})

test('断开连接或返回循环翻页时结束请求，学生仍可手填', async t => {
  const { client } = await app(t)
  let requests = 0
  const baseUrl = await relay(t, (req, res) => {
    requests++
    if (req.url === '/disconnected/models') return req.socket.destroy()
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[{"id":"claude-a"}],"has_more":true,"last_id":"claude-a"}')
  })
  const broken = await client.json('POST', path, 502, { json: { ...draft, baseUrl: baseUrl + '/disconnected' } })
  assert.match(broken.error, /连不上/)
  const loop = await client.json('POST', path, 400, { json: { ...draft, baseUrl, protocol: 'anthropic' } })
  assert.match(loop.error, /请手填/)
  assert.equal(requests, 3)
})
