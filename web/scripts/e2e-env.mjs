#!/usr/bin/env node
/**
 * 前端联调环境：把 .data/e2e-m0（M0 端到端留下的两门线代课 + 模型缓存）复制到临时目录，
 * 用随机端口起后端和 Vite（Vite 把 /api、/login 代理到后端），一直跑到进程被结束。
 *
 *   node web/scripts/e2e-env.mjs [临时目录]        # 不给目录就建在系统临时目录下
 *
 * 启动后打印 VITE= / API= / DATA_DIR=；登录链接里的码不打印。模型预算默认 0.2 元（只走缓存）。
 * 几个人同时跑互不影响：各用各的临时库和端口；Vite 8 默认一个项目只许一个开发服务器，这里带了 --bypass-lock。
 *
 * playwright 里登录（不打印 token）：
 *   import { sessionCookie } from '<仓库>/web/scripts/e2e-env.mjs'
 *   await context.addCookies([sessionCookie(DATA_DIR)])
 */
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** 临时库里现有的会话 token，做成 playwright 的 cookie */
export function sessionCookie(dataDir, domain = '127.0.0.1') {
  // 只在用到时加载 node:sqlite（它在 Node 24 下会打一条实验特性警告）
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(join(dataDir, 'app.db'), { readOnly: true })
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'session_token'").get()
    if (!row) throw new Error('库里还没有会话 token（后端至少启动过一次才有）')
    return { name: 'ecw_token', value: String(row.value), domain, path: '/', httpOnly: true, sameSite: 'Strict' }
  } finally {
    db.close()
  }
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => ok(port))
    })
  })
}

async function waitFor(url, ms = 30_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      const r = await fetch(url)
      if (r.status < 500) return
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`等不到 ${url}`)
}

/** 子进程输出转到本进程，登录码打码 */
function pipe(child, tag) {
  const out = (buf) => {
    for (const line of String(buf).split('\n')) {
      if (line.trim()) process.stdout.write(`[${tag}] ${line.replace(/(code=)[\w-]+/g, '$1<已隐藏>')}\n`)
    }
  }
  child.stdout.on('data', out)
  child.stderr.on('data', out)
}

async function main() {
  const src = join(ROOT, '.data/e2e-m0')
  if (!existsSync(join(src, 'app.db'))) throw new Error(`没有 ${src}（先跑 node eval/e2e-server.ts）`)
  const base = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), 'ecw-e2e-'))
  mkdirSync(base, { recursive: true })
  const dataDir = join(base, 'data')
  if (!existsSync(join(dataDir, 'app.db'))) cpSync(src, dataDir, { recursive: true })

  const apiPort = await freePort()
  const vitePort = await freePort()
  const viteOrigin = `http://127.0.0.1:${vitePort}`

  const server = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/src/main.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(apiPort),
      EXTRA_ORIGINS: `${viteOrigin},http://localhost:${vitePort}`,
      PUBLIC_URL: viteOrigin,
      LLM_BUDGET_YUAN: process.env.LLM_BUDGET_YUAN ?? '0.2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  pipe(server, 'server')
  const vite = spawn(process.execPath, [join(ROOT, 'web/node_modules/vite/bin/vite.js'), '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'], {
    cwd: join(ROOT, 'web'),
    env: { ...process.env, API_PORT: String(apiPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  pipe(vite, 'vite')

  const stop = () => {
    server.kill('SIGTERM')
    vite.kill('SIGTERM')
  }
  process.on('SIGINT', () => (stop(), process.exit(0)))
  process.on('SIGTERM', () => (stop(), process.exit(0)))
  server.on('exit', (c) => (console.log(`[e2e] 后端退出（${c}）`), stop(), process.exit(1)))
  vite.on('exit', (c) => (console.log(`[e2e] Vite 退出（${c}）`), stop(), process.exit(1)))

  await waitFor(`http://127.0.0.1:${apiPort}/api/health`)
  await waitFor(`${viteOrigin}/`)
  console.log(`\n[e2e] 就绪\nVITE=${viteOrigin}\nAPI=http://127.0.0.1:${apiPort}\nDATA_DIR=${dataDir}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(`[e2e] ${e instanceof Error ? e.message : e}`)
    process.exit(1)
  })
}
