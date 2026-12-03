import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT_DIR } from './config.ts'
import { setup } from './test-helpers.ts'

test('托管 web/dist：静态文件、前端路由回落 index.html、/api 不被吞', async () => {
  const web = mkdtempSync(join(tmpdir(), 'ecw-web-'))
  mkdirSync(join(web, 'assets'))
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>Inklamp</title><div id="root"></div>')
  writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1)')
  const s = await setup({ webDist: web })
  try {
    const home = await s.client.get('/', { noCookie: true })
    assert.equal(home.status, 200)
    assert.match(await home.text(), /id="root"/)
    assert.equal(home.headers.get('set-cookie'), null, '页面不下发 cookie')
    const js = await s.client.get('/assets/app.js')
    assert.equal(js.status, 200)
    assert.match(js.headers.get('content-type') ?? '', /javascript/)
    // 旧版本的构建文件（更新后旧标签页会要）→ 404，不回落成 index.html
    const stale = await s.client.get('/assets/index-old123.js')
    assert.equal(stale.status, 404)
    assert.doesNotMatch(await stale.text(), /id="root"/)
    const route = await s.client.get('/courses/abc/plan')
    assert.equal(route.status, 200)
    assert.match(await route.text(), /id="root"/)
    const api = await s.client.get('/api/nope')
    assert.equal(api.status, 404)
    assert.equal((await api.json()).error, '接口不存在')
    // 路径穿越拿不到 web 目录外的文件
    const trav = await s.client.get('/..%2f..%2fetc%2fpasswd')
    assert.doesNotMatch(await trav.text(), /root:/)
    // /login 不被前端路由吞掉（没有码 → 401 说明页）
    const login = await s.client.get('/login', { noCookie: true })
    assert.equal(login.status, 401)
    assert.match(await login.text(), /登录链接无效/)
  } finally {
    await s.cleanup()
    rmSync(web, { recursive: true, force: true })
  }
})

/** 启动 main.ts，等到打印出登录链接；返回子进程、输出和链接 */
async function startMain(env: Record<string, string>): Promise<{ child: ReturnType<typeof spawn>; out: string; link: string }> {
  const child = spawn(process.execPath, [join(ROOT_DIR, 'server', 'src', 'main.ts')], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  const link = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`启动超时：${out}`)), 15000)
    child.stdout!.on('data', (d) => {
      out += String(d)
      const m = /(http:\/\/\S+\/login\?code=[A-Za-z0-9_-]+)/.exec(out)
      if (m) {
        clearTimeout(timer)
        resolve(m[1])
      }
    })
    child.stderr!.on('data', (d) => {
      out += String(d)
    })
    child.on('exit', (code) => reject(new Error(`进程退出 ${code}：${out}`)))
  })
  return { child, out, link }
}

test('main.ts：按 PORT / DATA_DIR 启动，只在 127.0.0.1 上提供服务，打印的一次性登录链接能登录', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ecw-main-'))
  const port = 20000 + Math.floor(Math.random() * 20000)
  // DEEPSEEK_API_KEY 设为空串：.env 不会覆盖已有的环境变量，测试不会用到真实 Key
  const { child, out, link } = await startMain({ PORT: String(port), DATA_DIR: dataDir, DEEPSEEK_API_KEY: '', PUBLIC_URL: 'http://localhost:5173/' })
  try {
    assert.match(out, new RegExp(`http://127\\.0\\.0\\.1:${port}`))
    assert.match(out, /没有配置 Key/)
    assert.match(out, /npm run link/)
    // 设了 PUBLIC_URL：链接用它做前缀（去掉末尾的 /）
    assert.ok(link.startsWith('http://localhost:5173/login?code='), link)
    const code = new URL(link).searchParams.get('code')!
    assert.ok(code.length >= 32, '登录码至少 24 字节随机数')

    // 页面不下发 cookie；/api 没登录 401
    const home = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(home.headers.get('set-cookie'), null)
    const noToken = await fetch(`http://127.0.0.1:${port}/api/health`)
    assert.equal(noToken.status, 401)
    assert.equal(((await noToken.json()) as { needLogin: boolean }).needLogin, true)

    // 用链接登录（Vite 代理时 Host 会改成后端地址，这里直接打后端）
    const login = await fetch(`http://127.0.0.1:${port}/login?code=${code}&next=%2F%23%2Fplan`, { redirect: 'manual' })
    assert.equal(login.status, 302)
    assert.equal(login.headers.get('location'), '/#/plan')
    const cookie = /ecw_token=[^;]+/.exec(login.headers.get('set-cookie') ?? '')?.[0]
    assert.ok(cookie)
    const health = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { cookie } })
    assert.equal(health.status, 200)
    const body = (await health.json()) as { ok: boolean; llm: { configured: boolean } }
    assert.equal(body.ok, true)
    assert.equal(body.llm.configured, false)
    // 同一个链接第二次（没带 cookie）→ 401
    const again = await fetch(`http://127.0.0.1:${port}/login?code=${code}`, { redirect: 'manual' })
    assert.equal(again.status, 401)
  } finally {
    child.kill('SIGTERM')
    await new Promise((r) => child.once('exit', r))
    rmSync(dataDir, { recursive: true, force: true })
  }
})
