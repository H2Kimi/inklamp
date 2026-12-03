import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { PACKAGE_VERSION } from '../../../packaging/product.ts'
import { configureModelKey } from '../model-key.ts'
import { setup } from '../test-helpers.ts'
import { configureUpdates, manifestAddress } from './service.ts'
import { compareVersions } from './version.ts'

test('版本按数字和预发布顺序比较，支持 v 前缀与构建号，丢弃非版本文字', () => {
  for (const [a, b, expected] of [
    ['v0.10.0', '0.9.9', 1], ['1.0.0', '1.0.0-beta.8', 1], ['1.0.0-rc.10', '1.0.0-rc.2', 1],
    ['2.0.0+win', 'v2.0.0+mac', 0], ['3.9.1-alpha', '3.9.1-alpha.1', -1],
    ['1.0.0-9', '1.0.0-beta', -1], ['9007199254740993.0.0', '9007199254740992.0.0', 1],
  ] as const) {
    assert.equal(compareVersions(a, b), expected)
    assert.equal(compareVersions(b, a), expected === 0 ? 0 : -expected)
  }
  for (const bad of ['1.2', '01.2.3', '1.2.3.4', '1.2.3-01', '2.0.0<script>', 'v', '1.0.0+']) {
    assert.equal(compareVersions(bad, '1.2.3'), null)
  }
})

test('配置仓库即使用项目发布清单，显式空地址覆盖发布配置，拒绝明文外站和带凭据的地址', () => {
  const repo = { INKLAMP_RELEASE_REPOSITORY: 'example/inklamp' }
  assert.equal(manifestAddress(repo), 'https://api.github.com/repos/example/inklamp/releases/latest')
  assert.equal(manifestAddress({ ...repo, INKLAMP_UPDATE_URL: ' ' }), null)
  assert.equal(manifestAddress({ INKLAMP_RELEASE_REPOSITORY: '' }), null)
  for (const url of ['http://example.test/v', 'https://user@example.test/v', 'file:///release', 'javascript:alert(1)']) {
    assert.equal(manifestAddress({ INKLAMP_UPDATE_URL: url }), null)
  }
})

test('启动和手动检查共用真实匿名请求，两个界面读取不重复联网，关闭和重启均为零请求', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  let count = 0
  let tag = 'v9.10.0'
  const seen: { method?: string; path?: string; headers: Record<string, unknown>; body: string }[] = []
  const server = createServer(async (req, res) => {
    count++
    let body = ''
    for await (const bytes of req) body += bytes
    seen.push({ method: req.method, path: req.url, headers: req.headers, body })
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ tag_name: tag, html_url: 'https://example.test/releases/new' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const env = { INKLAMP_UPDATE_URL: `http://127.0.0.1:${address.port}/releases/latest` }
  configureModelKey(s.handle.ctx, env)
  const url = '/api/update'
  const [a, b, c] = await Promise.all([
    s.client.json('GET', url, 200), s.client.json('GET', url, 200), s.client.json('POST', url + '/check', 200),
  ])
  assert.deepEqual(a, { currentVersion: PACKAGE_VERSION, configured: true, enabled: true, result: 'available',
    latest: { version: '9.10.0', url: 'https://example.test/releases/new' } })
  assert.deepEqual(a, b)
  assert.deepEqual(b, c)
  assert.equal(count, 1)
  tag = 'v' + PACKAGE_VERSION
  assert.equal((await s.client.json('POST', url + '/check', 200)).result, 'current')
  assert.equal(count, 2)
  await s.client.json('PUT', url, 400, { json: { enabled: 'false' } })
  await s.client.json('PUT', url, 403, { origin: 'https://example.test', json: { enabled: false } })
  await s.client.json('GET', url, 401, { noCookie: true })
  assert.equal((await s.client.json('PUT', url, 200, { json: { enabled: false } })).latest, null)
  configureModelKey(s.handle.ctx, env)
  assert.equal((await s.client.json('GET', url, 200)).enabled, false)
  assert.equal((await s.client.json('POST', url + '/check', 200)).result, 'disabled')
  assert.equal(count, 2)
  await s.client.json('PUT', url, 200, { json: { enabled: true } })
  assert.equal(count, 3)
  for (const { method, path, headers, body } of seen) {
    assert.equal(method, 'GET')
    assert.equal(path, '/releases/latest')
    assert.equal(body, '')
    for (const key of ['authorization', 'cookie', 'referer', 'origin', 'x-api-key']) assert.equal(headers[key], undefined)
  }
})

test('未配置、离线、无发布、清单损坏或下载地址不安全时都能正常打开设置', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  let attempts = 0
  const offline: typeof fetch = async () => { attempts++; throw new Error('网络未连接') }
  const disabled = configureUpdates(s.handle.ctx, { INKLAMP_UPDATE_URL: '' }, offline)
  assert.equal((await disabled.check()).result, 'unconfigured')
  assert.equal(attempts, 0)
  const env = { INKLAMP_UPDATE_URL: 'https://example.test/releases' }
  const service = configureUpdates(s.handle.ctx, env, offline)
  assert.equal((await service.read()).result, 'offline')
  assert.equal((await s.client.json('POST', '/api/update/check', 200)).latest, null)
  assert.equal(attempts, 2)
  for (const response of [
    new Response(null, { status: 404 }), new Response('不是清单'),
    Response.json({ version: '8.0.0', downloadUrl: 'javascript:alert(1)' }),
    Response.json({ tag_name: 'v8.0.0', html_url: 'https://example.test', draft: true }),
  ]) {
    const broken = configureUpdates(s.handle.ctx, env, async () => response)
    assert.equal((await broken.read()).result, 'offline')
    assert.equal((await broken.read()).latest, null)
  }
})

test('关闭会取消在途检查，迟到的清单不能覆盖关闭状态或后一次请求', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  let finish!: (r: Response) => void
  let signal: AbortSignal | undefined
  let calls = 0
  const service = configureUpdates(s.handle.ctx, { INKLAMP_UPDATE_URL: 'https://example.test/releases' }, async (_, init) => {
    calls++
    if (calls > 1) return Response.json({ version: '1.2.0', downloadUrl: 'https://example.test/download' })
    signal = init?.signal ?? undefined
    return new Promise<Response>((resolve) => { finish = resolve })
  })
  const pending = service.check()
  assert.equal((await service.setEnabled(false)).result, 'disabled')
  assert.ok(signal?.aborted)
  assert.equal((await service.check()).latest, null)
  assert.equal((await service.setEnabled(true)).latest?.version, '1.2.0')
  finish(Response.json({ version: '9.9.9', downloadUrl: 'https://example.test/old' }))
  await pending
  assert.equal((await service.read()).latest?.version, '1.2.0')
  assert.equal(calls, 2)
})
