import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { ROOT_DIR } from './config.ts'
import { all } from './db.ts'
import { LOGIN_CODE_TTL_MS, consumeLoginCode, issueLoginCode, safeNext, startupLoginLink } from './login.ts'
import { BASE, PORT, TestClient, setup, testConfig, tmpDataDir } from './test-helpers.ts'

const HOST = { host: `127.0.0.1:${PORT}` }

/** 不带 cookie 打开登录链接 */
function openLink(s: { handle: { app: { request: (u: string, i?: RequestInit) => Response | Promise<Response> } } }, query: string, headers: Record<string, string> = {}) {
  return s.handle.app.request(`${BASE}/login?${query}`, { headers: { ...HOST, ...headers } })
}

function cookieOf(res: Response): string | null {
  const m = /ecw_token=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')
  return m ? `ecw_token=${m[1]}` : null
}

test('登录码：一次性，有效 → 302 + 会话 cookie；第二次用 → 401 中文说明页', async () => {
  const s = await setup()
  try {
    const { code } = issueLoginCode(s.handle.ctx.db, s.handle.ctx.now())
    assert.match(code, /^[A-Za-z0-9_-]{43}$/, '32 字节随机数的 base64url')
    const res = await openLink(s, `code=${code}`)
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
    const set = res.headers.get('set-cookie') ?? ''
    assert.match(set, /^ecw_token=[A-Za-z0-9_-]{40,};/)
    assert.match(set, /HttpOnly/i)
    assert.match(set, /SameSite=Strict/i)
    assert.match(set, /Path=\//)
    assert.match(set, /Max-Age=\d+/)
    // 下发的就是现有的会话 token
    assert.equal(cookieOf(res), `ecw_token=${s.handle.ctx.token}`)
    const c = new TestClient(s.handle)
    c.cookie = cookieOf(res)!
    assert.equal((await c.get('/api/health')).status, 200)

    // 第二次用同一个码：没有 cookie → 401 说明页
    const again = await openLink(s, `code=${code}`)
    assert.equal(again.status, 401)
    assert.match(again.headers.get('content-type') ?? '', /text\/html/)
    assert.equal(again.headers.get('set-cookie'), null)
    const html = await again.text()
    assert.match(html, /登录链接无效或已过期/)
    assert.match(html, /npm run link/)
    assert.match(again.headers.get('content-security-policy') ?? '', /default-src 'none'/)
    // 已经登录着的浏览器再点一次旧链接：直接跳过去（不再下发 cookie）
    const loggedIn = await openLink(s, `code=${code}&next=%2Fplan`, { cookie: c.cookie })
    assert.equal(loggedIn.status, 302)
    assert.equal(loggedIn.headers.get('location'), '/plan')
    assert.equal(loggedIn.headers.get('set-cookie'), null)
  } finally {
    await s.cleanup()
  }
})

test('登录码：库里只存 sha256 和过期时间；24 小时后过期', async () => {
  let t = new Date('2027-01-03T10:00:00+08:00').getTime()
  const s = await setup({ now: () => new Date(t) })
  try {
    const db = s.handle.ctx.db
    const { code, expiresAt } = issueLoginCode(db, s.handle.ctx.now())
    assert.equal(new Date(expiresAt).getTime() - t, LOGIN_CODE_TTL_MS)
    const rows = all<{ hash: string; expires_at: string }>(db, 'SELECT hash, expires_at FROM login_codes')
    const hash = createHash('sha256').update(code).digest('hex')
    assert.ok(rows.some((r) => r.hash === hash))
    assert.ok(rows.every((r) => !r.hash.includes(code)), '明文码不入库')
    assert.equal(rows.find((r) => r.hash === hash)!.expires_at, expiresAt)

    // 过期前 1 秒还能用的码，过期后就不行
    const fresh = issueLoginCode(db, s.handle.ctx.now()).code
    t += LOGIN_CODE_TTL_MS + 1000
    const late = await openLink(s, `code=${code}`)
    assert.equal(late.status, 401)
    assert.equal(late.headers.get('set-cookie'), null)
    assert.equal(consumeLoginCode(db, fresh, s.handle.ctx.now()), false)
    // 过期的码被清掉了
    const left = all<{ hash: string }>(db, 'SELECT hash FROM login_codes').map((r) => r.hash)
    assert.ok(!left.includes(hash))

    // 过期前能用
    const ok = issueLoginCode(db, s.handle.ctx.now()).code
    t += LOGIN_CODE_TTL_MS - 1000
    assert.equal(consumeLoginCode(db, ok, s.handle.ctx.now()), true)
    assert.equal(consumeLoginCode(db, ok, s.handle.ctx.now()), false, '只能用一次')
  } finally {
    await s.cleanup()
  }
})

test('登录码：错误、格式不对、缺失都 → 401；几个码同时有效互不影响', async () => {
  const s = await setup()
  try {
    const db = s.handle.ctx.db
    const a = issueLoginCode(db, s.handle.ctx.now()).code
    const b = issueLoginCode(db, s.handle.ctx.now()).code
    const bad = [
      '',
      'code=',
      `code=${'A'.repeat(43)}`,
      `code=${a.slice(0, -1)}`,
      `code=${a}x`,
      `code=${encodeURIComponent(a + '=')}`,
      `code=${encodeURIComponent("' OR 1=1 --")}`,
      `code=${'x'.repeat(5000)}`,
      `code=${encodeURIComponent(createHash('sha256').update(a).digest('hex'))}`, // 拿库里的哈希当码也不行
    ]
    for (const q of bad) {
      const res = await openLink(s, q)
      assert.equal(res.status, 401, q.slice(0, 60))
      assert.equal(res.headers.get('set-cookie'), null)
    }
    // 上面的失败没有把真码用掉
    assert.equal((await openLink(s, `code=${b}`)).status, 302)
    assert.equal((await openLink(s, `code=${a}`)).status, 302)
    assert.equal(consumeLoginCode(db, undefined, s.handle.ctx.now()), false)
  } finally {
    await s.cleanup()
  }
})

test('登录：Host 不对 → 403 且不消耗码；HEAD 不消耗码；POST 要 Origin', async () => {
  const s = await setup()
  try {
    const { code } = issueLoginCode(s.handle.ctx.db, s.handle.ctx.now())
    const evil = await s.handle.app.request(`${BASE}/login?code=${code}`, { headers: { host: 'evil.example.com' } })
    assert.equal(evil.status, 403)
    assert.equal(evil.headers.get('set-cookie'), null)
    const head = await s.handle.app.request(`${BASE}/login?code=${code}`, { method: 'HEAD', headers: HOST })
    assert.equal(head.status, 405)
    assert.equal(head.headers.get('set-cookie'), null)
    const post = await s.handle.app.request(`${BASE}/login?code=${code}`, { method: 'POST', headers: HOST })
    assert.equal(post.status, 403)
    // 码还在
    const ok = await openLink(s, `code=${code}`)
    assert.equal(ok.status, 302)
  } finally {
    await s.cleanup()
  }
})

/** 试过的 next 写法：[原始值, 期望跳转]；期望为 '/' 的是被拒绝的写法 */
const NEXT_CASES: [string | undefined, string][] = [
  [undefined, '/'],
  ['', '/'],
  ['/', '/'],
  ['/plan', '/plan'],
  ['/#/c/abc/learn?point=p1&mode=teach', '/#/c/abc/learn?point=p1&mode=teach'],
  ['/?x=1#/mistakes', '/?x=1#/mistakes'],
  ['/课程', '/%E8%AF%BE%E7%A8%8B'],
  // 协议相对、绝对地址
  ['//evil.com', '/'],
  ['///evil.com', '/'],
  ['//evil.com/%2F..', '/'],
  ['https://evil.com', '/'],
  ['http:evil.com', '/'],
  ['http:/evil.com', '/'],
  ['javascript:alert(1)', '/'],
  ['data:text/html,x', '/'],
  ['evil.com', '/'],
  ['plan', '/'],
  ['.//evil.com', '/'],
  // 反斜杠（浏览器当 / 用）
  ['/\\evil.com', '/'],
  ['\\\\evil.com', '/'],
  ['\\/evil.com', '/'],
  ['/\\/evil.com', '/'],
  ['/a\\b', '/'],
  // 空白和控制字符（URL 解析会删掉 tab / 换行，/\t/evil.com 会变成 //evil.com）
  ['/\t/evil.com', '/'],
  ['/\n/evil.com', '/'],
  ['/\r\n/evil.com', '/'],
  [' //evil.com', '/'],
  ['/ /evil.com', '/'],
  ['/\u0000/evil.com', '/'],
  ['/\u007f/evil.com', '/'],
  // 规范化之后才变成 //：点段
  ['/.//evil.com', '/'],
  ['/..//evil.com', '/'],
  ['/./..//evil.com', '/'],
  ['/%2e//evil.com', '/'],
  ['/%2e%2e//evil.com', '/'],
  // 编码绕过：查询参数解码一次后再看；解码后的 %2F 只是路径里的字符，不会变成主机名
  ['%2F%2Fevil.com', '/'],
  ['%5C%5Cevil.com', '/'],
  ['/%2F%2Fevil.com', '/%2F%2Fevil.com'],
  ['/%5Cevil.com', '/%5Cevil.com'],
  ['/%09/evil.com', '/%09/evil.com'],
  // 全角斜杠、全角空格：被百分号编码成路径
  ['／／evil.com', '/'],
  ['/　/evil.com', '/%E3%80%80/evil.com'],
  // 太长
  [`/${'a'.repeat(3000)}`, '/'],
]

test('safeNext：只接受站内路径（开放重定向的各种写法）', () => {
  for (const [raw, want] of NEXT_CASES) {
    const got = safeNext(raw)
    assert.equal(got, want, JSON.stringify(raw))
    // 不管怎么写，跳转目标按浏览器解析后都留在本站
    assert.equal(new URL(got, 'http://127.0.0.1:3170').origin, 'http://127.0.0.1:3170', JSON.stringify(raw))
  }
})

test('GET /login 的 next：Location 只会是站内路径（含查询参数层面的编码绕过）', async () => {
  const s = await setup()
  try {
    const db = s.handle.ctx.db
    const viaHttp: [string, string][] = [
      // [查询串里的 next 原样（已编码）, 期望 Location]
      ['%2F%23%2Fc%2Fabc%2Flearn', '/#/c/abc/learn'],
      ['%2F%2Fevil.com', '/'],
      ['//evil.com', '/'],
      ['%2F%5Cevil.com', '/'],
      ['/%5Cevil.com', '/'],
      ['%2F%09%2Fevil.com', '/'],
      ['%252F%252Fevil.com', '/'],
      ['/%252F%252Fevil.com', '/%2F%2Fevil.com'],
      ['https%3A%2F%2Fevil.com', '/'],
      ['%2F.%2F%2Fevil.com', '/'],
      ['%2F%0D%0ASet-Cookie%3A%20x%3D1', '/'],
    ]
    for (const [q, want] of viaHttp) {
      const { code } = issueLoginCode(db, s.handle.ctx.now())
      const res = await openLink(s, `code=${code}&next=${q}`)
      assert.equal(res.status, 302, q)
      assert.equal(res.headers.get('location'), want, q)
      assert.equal(new URL(want, 'http://127.0.0.1:3170').origin, 'http://127.0.0.1:3170')
    }
    // next 写在 code 前面、写两次：取第一个
    const { code } = issueLoginCode(db, s.handle.ctx.now())
    const twice = await openLink(s, `next=%2Fplan&next=%2F%2Fevil.com&code=${code}`)
    assert.equal(twice.headers.get('location'), '/plan')
  } finally {
    await s.cleanup()
  }
})

test('POST /api/logout：清掉 cookie；要登录、要 Origin', async () => {
  const s = await setup()
  try {
    assert.equal((await s.client.req('POST', '/api/logout', { origin: null })).status, 403)
    const anon = await s.client.req('POST', '/api/logout', { noCookie: true })
    assert.equal(anon.status, 401)
    assert.equal((await anon.json()).needLogin, true)
    const res = await s.client.post('/api/logout')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
    const set = res.headers.get('set-cookie') ?? ''
    assert.match(set, /^ecw_token=;/)
    assert.match(set, /Max-Age=0/)
    assert.match(set, /Path=\//)
    // 浏览器删掉 cookie 之后：/api 401，需要新的登录链接
    assert.equal((await s.client.get('/api/health', { noCookie: true })).status, 401)
  } finally {
    await s.cleanup()
  }
})

test('npm run link：按 DATA_DIR 写新码，打印的链接能登录；服务运行中也能用', async () => {
  const dataDir = tmpDataDir()
  const env: Record<string, string> = { ...process.env, DATA_DIR: dataDir } as Record<string, string>
  delete env.PORT
  delete env.PUBLIC_URL
  const run = (extra: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn('npm', ['run', '--silent', 'link'], { cwd: ROOT_DIR, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      child.stdout.on('data', (d) => (out += String(d)))
      child.stderr.on('data', (d) => (out += String(d)))
      child.on('exit', (code) => resolve({ code, out }))
    })
  const linkIn = (out: string) => /(http:\/\/\S+\/login\?code=[A-Za-z0-9_-]+)/.exec(out)?.[1]
  try {
    // 没有数据库：提示先启动，退出码 1
    const missing = await run()
    assert.equal(missing.code, 1)
    assert.match(missing.out, /npm start/)

    // 「服务」开着（库已打开），上次启动时打印的前缀是 Vite 的地址
    const app = createApp({ config: testConfig({ dataDir }) })
    try {
      startupLoginLink(app.ctx.db, { publicUrl: 'http://127.0.0.1:5173', port: PORT }, new Date())
      const r1 = await run()
      assert.equal(r1.code, 0, r1.out)
      const link1 = linkIn(r1.out)
      assert.ok(link1?.startsWith('http://127.0.0.1:5173/login?code='), r1.out)
      // 链接里的码在正在运行的服务上能登录
      const code1 = new URL(link1!).searchParams.get('code')!
      const res = await app.app.request(`${BASE}/login?code=${code1}`, { headers: HOST })
      assert.equal(res.status, 302)
      const c = new TestClient(app)
      c.cookie = cookieOf(res)!
      assert.equal((await c.get('/api/health')).status, 200)
      // 只能用一次
      assert.equal((await app.app.request(`${BASE}/login?code=${code1}`, { headers: HOST })).status, 401)

      // 明确给了 PORT：按它拼前缀
      const r2 = await run({ PORT: '4321' })
      assert.ok(linkIn(r2.out)?.startsWith('http://127.0.0.1:4321/login?code='), r2.out)
      // PUBLIC_URL 优先
      const r3 = await run({ PORT: '4321', PUBLIC_URL: 'http://localhost:5174' })
      assert.ok(linkIn(r3.out)?.startsWith('http://localhost:5174/login?code='), r3.out)
    } finally {
      app.close()
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('启动方式：便携版的失败页让学生再双击「启动」，不提终端和 npm；GET /login/launch 不要登录', async () => {
  const s = await setup()
  try {
    const launch = async () => {
      const res = await s.handle.app.request(`${BASE}/login/launch`, { headers: HOST })
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('set-cookie'), null)
      return (await res.json()) as { launch: string }
    }
    // 没调过 startupLoginLink（npm start 之外的测试场景）按源码启动处理
    assert.deepEqual(await launch(), { launch: 'source' })
    const src = await (await openLink(s, 'code=x')).text()
    assert.match(src, /npm run link/)

    startupLoginLink(s.handle.ctx.db, { publicUrl: null, port: PORT }, new Date(), 'portable')
    assert.deepEqual(await launch(), { launch: 'portable' })
    const res = await openLink(s, 'code=x')
    assert.equal(res.status, 401)
    const html = await res.text()
    assert.match(html, /再双击一次「启动」/)
    assert.doesNotMatch(html, /npm|终端|<code>/)
    // 桌面 App：说关掉再打开，不提文件夹和终端
    startupLoginLink(s.handle.ctx.db, { publicUrl: null, port: PORT }, new Date(), 'desktop')
    assert.deepEqual(await launch(), { launch: 'desktop' })
    const desk = await (await openLink(s, 'code=x')).text()
    assert.match(desk, /重新打开 Inklamp/)
    assert.doesNotMatch(desk, /npm|终端|双击/)
    // Host 不对照样 403（只回启动方式，也要过安全中间件）
    const bad = await s.handle.app.request(`${BASE}/login/launch`, { headers: { host: 'evil.com' } })
    assert.equal(bad.status, 403)
  } finally {
    await s.cleanup()
  }
})

test('PUBLIC_URL 只接受本机地址', async () => {
  const { resolveConfig } = await import('./config.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ecw-cfg-'))
  try {
    assert.equal(resolveConfig({ DATA_DIR: dir, PUBLIC_URL: 'http://127.0.0.1:5173/' }).publicUrl, 'http://127.0.0.1:5173')
    assert.equal(resolveConfig({ DATA_DIR: dir }).publicUrl, null)
    for (const bad of ['https://evil.com', 'http://evil.com:5173', 'http://127.0.0.1.evil.com:80', 'http://127.0.0.1:5173/path']) {
      assert.throws(() => resolveConfig({ DATA_DIR: dir, PUBLIC_URL: bad }), /PUBLIC_URL/, bad)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
