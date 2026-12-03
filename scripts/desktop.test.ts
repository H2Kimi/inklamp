import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { test } from 'node:test'
import { backendReady, enterApp } from '../packaging/app/login.ts'
import { BACKEND_STOP } from '../packaging/app/protocol.ts'
import { DEFAULT_SIZE, navigation, restoreWindow, statusHtml } from '../packaging/app/window.ts'
import { listenWeb } from '../packaging/network.ts'
import { resolveConfig } from '../server/src/config.ts'
import { acquireInstance } from '../packaging/instance.ts'
import { DESKTOP_ARG, PRODUCT_NAME } from '../packaging/product.ts'

const ORIGIN = 'http://127.0.0.1:54321'
const CODE = 'x'.repeat(43)

test('外壳只接受有效的本机端口与登录码', () => {
  const valid = { type: 'ready', port: 54321, code: CODE }
  assert.deepEqual(backendReady(valid), valid)
  for (const message of [null, {}, { ...valid, type: 'failed' }, { ...valid, port: 0 }, { ...valid, port: 65536 }, { ...valid, port: 123.5 }, { ...valid, port: '123' }, { ...valid, code: '&next=//example.com' }]) {
    assert.equal(backendReady(message), undefined)
  }
})

test('持久会话有效时直接进入，不访问一次性登录路由', async () => {
  let calls = 0
  assert.equal(await enterApp(async (url, init) => {
    calls++
    assert.equal(url, `${ORIGIN}/api/health`)
    assert.equal(init.credentials, 'include')
    return new Response(null, { status: 200 })
  }, ORIGIN, CODE), false)
  assert.equal(calls, 1)
})

test('首次启动在后台登录，验证会话后才能打开首页', async () => {
  const results = [401, 200, 200]
  const urls: string[] = []
  assert.equal(await enterApp(async (url, init) => {
    urls.push(url)
    assert.equal(init.credentials, 'include')
    assert.equal(init.cache, 'no-store')
    return new Response(null, { status: results.shift()! })
  }, ORIGIN, CODE), true)
  assert.deepEqual(urls, [`${ORIGIN}/api/health`, `${ORIGIN}/login?code=${CODE}`, `${ORIGIN}/api/health`])
})

test('登录无法建立会话时结束启动', async () => {
  const results = [401, 401, 401]
  await assert.rejects(enterApp(async () => new Response(null, { status: results.shift()! }), ORIGIN, CODE), /未能建立/)
  await assert.rejects(enterApp(async () => new Response(null, { status: 503 }), ORIGIN, CODE), /未就绪/)
})

test('同源页面留在 App，HTTP 外链交给系统，其他协议和带凭据的链接拒绝', () => {
  assert.equal(navigation(`${ORIGIN}/#/today`, ORIGIN), 'internal')
  assert.equal(navigation(`${ORIGIN}/api/photos/1`, ORIGIN), 'internal')
  for (const url of ['https://www.bilibili.com/', 'http://127.0.0.1:32109/', 'http://127.0.0.1.example.com/']) {
    assert.equal(navigation(url, ORIGIN), 'external')
  }
  for (const url of ['file:///tmp/a', 'javascript:1', 'data:text/plain,hi', 'about:blank', 'bad', 'https://x:y@example.com/']) {
    assert.equal(navigation(url, ORIGIN), 'deny')
  }
})

test('窗口保留正常位置，支持负坐标副屏并纠正超出显示器范围的大小或位置', () => {
  const displays = [{ x: 0, y: 0, width: 1600, height: 900 }, { x: -1600, y: 0, width: 1600, height: 900 }]
  assert.deepEqual(restoreWindow({}, displays), { bounds: DEFAULT_SIZE, maximized: false })
  const saved = { x: -1500, y: 70, width: 1190, height: 720 }
  assert.deepEqual(restoreWindow(saved, displays), { bounds: saved, maximized: false })
  assert.deepEqual(restoreWindow({ x: 1300, y: 800, width: 550, height: 1000, maximized: true }, displays), {
    bounds: { x: 576, y: 0, width: 1024, height: 900 }, maximized: true,
  })
  assert.deepEqual(restoreWindow({ ...saved, x: 4000 }, displays), { bounds: DEFAULT_SIZE, maximized: false })
})

test('出错页离线可显示中文、日志位置正确转义，启动中和退出登录不显示错误', () => {
  const log = '/home/示例/<用户>/desktop.log'
  for (const state of ['storage', 'port', 'migration', 'disk', 'busy', 'startup', 'frontend', 'crashed'] as const) {
    const html = statusHtml(state, log)
    assert.match(html, /日志位置/)
    assert.match(html, /&lt;用户&gt;\/desktop\.log/)
    assert.doesNotMatch(html, /<用户>|<script|\bcookie\b|\btoken\b|\bAPI\b|\bJSON\b/)
  }
  assert.match(statusHtml('crashed', log), new RegExp(`${PRODUCT_NAME} 遇到问题，重新打开试试`))
  assert.match(statusHtml('signed-out', log), /重新打开 Inklamp/)
  assert.doesNotMatch(statusHtml('opening', log), /日志位置/)
})

test('后端桌面入口只在私有通道报告错误，收到关闭后正常退出', { timeout: 8000 }, async (t) => {
  const root = new URL('..', import.meta.url)
  const scratch = join(import.meta.dirname, '..', '.data')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'desktop-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const blocked = join(dir, 'file')
  writeFileSync(blocked, '')
  const child = fork(new URL('server/src/main.ts', root), [DESKTOP_ARG], {
    cwd: root, env: { DATA_DIR: blocked, PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT }, silent: true,
  })
  t.after(() => { if (child.exitCode === null) child.kill() })
  const stdout = buffer(child.stdout!)
  const [message] = await once(child, 'message')
  assert.deepEqual(message, { type: 'failed', reason: 'storage' })
  const exit = once(child, 'exit')
  child.send(BACKEND_STOP)
  assert.deepEqual(await exit, [0, null])
  assert.equal((await stdout).length, 0)
})

test('桌面后端和便携启动器不能同时启动同一份资料，关闭后可接管', { timeout: 8000 }, async (t) => {
  const scratch = join(import.meta.dirname, '..', '.data')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'desktop-lock-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const portable = await acquireInstance(dir)
  assert.equal(portable.kind, 'primary')
  try {
    assert.equal(await acquireInstance(dir, process.platform, 'exclusive'), undefined)
  } finally {
    portable.close()
  }
  const desktop = await acquireInstance(dir, process.platform, 'exclusive')
  assert.equal(desktop?.kind, 'primary')
  desktop.close()
})

test('两种发行方式共用首选端口，重开能复用，占用时退到另一个本机端口', async () => {
  assert.equal(resolveConfig({}).port, 3170)
  const first = createServer()
  const port = await listenWeb(first, 0)
  const close = (s: typeof first) => new Promise<void>((resolve, reject) => s.close((e) => e ? reject(e) : resolve()))
  await close(first)
  const reopened = createServer()
  const fallback = createServer()
  try {
    assert.equal(await listenWeb(reopened, resolveConfig({ PORT: String(port) }).port), port)
    assert.notEqual(await listenWeb(fallback, port), port)
  } finally {
    if (reopened.listening) await close(reopened)
    if (fallback.listening) await close(fallback)
  }
})
