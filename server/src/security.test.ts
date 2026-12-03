import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { MIGRATIONS } from './db.ts'
import { BASE, ORIGIN, PORT, TestClient, setup, testConfig, tmpDataDir } from './test-helpers.ts'

test('页面不再下发 cookie；安全响应头照旧', async () => {
  const s = await setup()
  try {
    for (const path of ['/', '/c/abc/learn', '/assets/x.js']) {
      const res = await s.handle.app.request(`${BASE}${path}`, { headers: { host: `127.0.0.1:${PORT}` } })
      assert.equal(res.headers.get('set-cookie'), null, `${path} 不能下发 cookie`)
    }
    const page = await s.client.get('/', { noCookie: true })
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('set-cookie'), null)
    assert.equal(page.headers.get('x-frame-options'), 'DENY')
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  } finally {
    await s.cleanup()
  }
})

test('/api 没有 cookie 或 cookie 错误 → 401 { error, needLogin: true }；正确 → 200', async () => {
  const s = await setup()
  try {
    const none = await s.client.get('/api/health', { noCookie: true })
    assert.equal(none.status, 401)
    assert.equal(none.headers.get('cache-control'), 'no-store')
    const body401 = await none.json()
    assert.equal(body401.needLogin, true)
    assert.match(body401.error, /登录/)
    assert.match(body401.error, /npm run link/)
    const wrong = await s.client.get('/api/health', { noCookie: true, headers: { cookie: 'ecw_token=abc' } })
    assert.equal(wrong.status, 401)
    assert.equal((await wrong.json()).needLogin, true)
    // 写请求同样（Origin 对、没登录）
    const post = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, noCookie: true })
    assert.equal(post.status, 401)
    assert.equal((await post.json()).needLogin, true)
    // 不存在的接口也先要求登录（不泄露有哪些接口）
    const nope = await s.client.get('/api/nope', { noCookie: true })
    assert.equal(nope.status, 401)
    const ok = await s.client.get('/api/health')
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('cache-control'), 'no-store')
    const body = await ok.json()
    assert.equal(body.ok, true)
    assert.equal(body.schemaVersion, MIGRATIONS.length)
    assert.equal(body.llm.configured, true)
  } finally {
    await s.cleanup()
  }
})

test('Host 不是 127.0.0.1:端口 / localhost:端口 → 403（页面和接口都挡）', async () => {
  const s = await setup()
  try {
    for (const host of ['evil.example.com', `evil.example.com:${PORT}`, '127.0.0.1:9999', `0.0.0.0:${PORT}`, `[::1]:${PORT}`]) {
      const api = await s.client.get('/api/health', { host })
      assert.equal(api.status, 403, host)
      const page = await s.client.get('/', { host })
      assert.equal(page.status, 403, host)
      assert.equal(page.headers.get('set-cookie'), null, '错误 Host 不能拿到 token')
    }
    const viaLocalhost = await s.client.get('/api/health', { host: `localhost:${PORT}` })
    assert.equal(viaLocalhost.status, 200)
    // 没有 Host 头时看 URL（真实连接一定带 Host）
    const noHostHeader = await s.handle.app.request(`http://evil.example.com:${PORT}/api/health`, { headers: { cookie: s.client.cookie } })
    assert.equal(noHostHeader.status, 403)
  } finally {
    await s.cleanup()
  }
})

test('非 GET 请求必须带本机 Origin', async () => {
  const s = await setup()
  try {
    const noOrigin = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, origin: null })
    assert.equal(noOrigin.status, 403)
    const evil = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, origin: 'http://evil.example.com' })
    assert.equal(evil.status, 403)
    const otherPort = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, origin: 'http://127.0.0.1:5173' })
    assert.equal(otherPort.status, 403)
    const nullOrigin = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, origin: 'null' })
    assert.equal(nullOrigin.status, 403)
    const ok = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, origin: ORIGIN })
    assert.equal(ok.status, 201)
    const ok2 = await s.client.req('POST', '/api/courses', { json: { name: '线代' }, origin: `http://localhost:${PORT}` })
    assert.equal(ok2.status, 201)
    // PATCH / DELETE 同样检查
    const id = (await ok.json()).course.id
    assert.equal((await s.client.req('PATCH', `/api/courses/${id}`, { json: { name: 'x' }, origin: 'http://evil.example.com' })).status, 403)
    assert.equal((await s.client.req('DELETE', `/api/courses/${id}`, { origin: null })).status, 403)
    // 带了正确 Origin 但没有 token 仍然 401
    assert.equal((await s.client.req('POST', '/api/courses', { json: { name: '高数' }, noCookie: true })).status, 401)
  } finally {
    await s.cleanup()
  }
})

test('EXTRA_ORIGINS 允许前端开发服务器的 Origin', async () => {
  const s = await setup({ extraOrigins: ['http://localhost:5173'] })
  try {
    const ok = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, origin: 'http://localhost:5173' })
    assert.equal(ok.status, 201)
    const no = await s.client.req('POST', '/api/courses', { json: { name: '高数' }, origin: 'http://localhost:5174' })
    assert.equal(no.status, 403)
  } finally {
    await s.cleanup()
  }
})

test('请求体大小限制：JSON 和上传分别超限 → 413', async () => {
  const s = await setup({ limits: { jsonBytes: 1024, uploadBytes: 4096 } })
  try {
    const big = await s.client.req('POST', '/api/courses', { json: { name: 'x'.repeat(5000) } })
    assert.equal(big.status, 413)
    assert.match((await big.json()).error, /太大/)
    const course = await s.client.createCourse()
    const up = await s.client.upload(course.id, [{ name: 'big.txt', data: 'a'.repeat(10000) }])
    assert.equal(up.status, 413)
    const small = await s.client.upload(course.id, [{ name: 'small.txt', data: '一、选择题\n1. 题目' }])
    assert.equal(small.status, 201)
  } finally {
    await s.cleanup()
  }
})

test('会话 token 存在库里：重启后旧 cookie 仍然有效', async () => {
  const dataDir = tmpDataDir()
  try {
    const a = createApp({ config: testConfig({ dataDir }) })
    const ca = await new TestClient(a).init()
    a.close()
    const b = createApp({ config: testConfig({ dataDir }) })
    const cb = new TestClient(b)
    cb.cookie = ca.cookie
    assert.equal((await cb.get('/api/health')).status, 200)
    b.close()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('数据目录只给当前系统用户：目录 0700、库文件 0600（已有的宽松权限也收紧）', { skip: process.platform === 'win32' }, async () => {
  const parent = tmpDataDir()
  try {
    // 新建：目录不存在
    const fresh = join(parent, 'fresh')
    const a = createApp({ config: testConfig({ dataDir: fresh }) })
    await new TestClient(a).init() // 写一次库，让 -wal 出现
    const mode = (p: string) => statSync(p).mode & 0o777
    assert.equal(mode(fresh), 0o700)
    for (const f of ['app.db', 'app.db-wal', 'app.db-shm']) {
      const p = join(fresh, f)
      if (existsSync(p)) assert.equal(mode(p), 0o600, `${f} 应该是 0600`)
    }
    assert.equal(mode(join(fresh, 'files')), 0o700)
    a.close()

    // 已有：按 umask 022 建的 0755 目录和 0644 的库
    const old = join(parent, 'old')
    mkdirSync(old, { mode: 0o755 })
    chmodSync(old, 0o755)
    writeFileSync(join(old, 'app.db'), '')
    chmodSync(join(old, 'app.db'), 0o644)
    const b = createApp({ config: testConfig({ dataDir: old }) })
    assert.equal(mode(old), 0o700)
    assert.equal(mode(join(old, 'app.db')), 0o600)
    b.close()
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('未知接口返回 JSON 404；错误 JSON 请求体返回 400', async () => {
  const s = await setup()
  try {
    const res = await s.client.get('/api/nope')
    assert.equal(res.status, 404)
    assert.equal((await res.json()).error, '接口不存在')
    const bad = await s.client.req('POST', '/api/courses', { body: '{bad', headers: { 'content-type': 'application/json' } })
    assert.equal(bad.status, 400)
    assert.match((await bad.json()).error, /JSON/)
  } finally {
    await s.cleanup()
  }
})
