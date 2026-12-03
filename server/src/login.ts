/**
 * 一次性登录链接。
 * - 服务启动时（以及 npm run link）生成一个登录码：32 字节随机数，base64url。库里只存它的 sha256 和过期时间（24 小时）。
 * - GET /login?code=…&next=…：码有效 → 删掉这个码、下发会话 cookie、302 到 next（只接受站内路径）。
 * - 会话 token 本身仍是 meta 表里那一个（重启不变，已登录的浏览器不用重新登录）。
 * - 启动方式（便携版双击「启动」/ 从源码 npm start）决定「怎么拿新链接」的说法：便携版不提终端和 npm。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ServerConfig } from './config.ts'
import { type Db, all, run, tx } from './db.ts'
import { getMeta, setMeta } from './repo.ts'

/** 登录码有效期 */
export const LOGIN_CODE_TTL_MS = 24 * 3600_000
/** 上次打印登录链接用的地址（npm run link 没指定 PORT / PUBLIC_URL 时沿用它） */
export const LOGIN_BASE_META = 'login_base_url'

const CODE_RE = /^[A-Za-z0-9_-]{16,128}$/

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

/** 生成一个新登录码并入库（顺手删掉过期的）。返回明文码，只在这里出现一次 */
export function issueLoginCode(db: Db, now: Date, ttlMs = LOGIN_CODE_TTL_MS): { code: string; expiresAt: string } {
  const code = randomBytes(32).toString('base64url')
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString()
  tx(db, () => {
    run(db, 'DELETE FROM login_codes WHERE expires_at <= ?', now.toISOString())
    run(db, 'INSERT INTO login_codes (hash, expires_at, created_at) VALUES (?, ?, ?)', sha256(code).toString('hex'), expiresAt, now.toISOString())
  })
  return { code, expiresAt }
}

/**
 * 用掉一个登录码：有效（存在且没过期）返回 true，并且立刻删掉（只能用一次）。
 * 和库里每一条都用常量时间比较，不提前退出。
 */
export function consumeLoginCode(db: Db, code: string | undefined, now: Date): boolean {
  if (typeof code !== 'string' || !CODE_RE.test(code)) return false
  const h = sha256(code)
  return tx(db, () => {
    const rows = all<{ hash: string; expires_at: string }>(db, 'SELECT hash, expires_at FROM login_codes')
    let hit: { hash: string; expires_at: string } | null = null
    for (const r of rows) {
      const x = Buffer.from(r.hash, 'hex')
      const same = x.length === h.length && timingSafeEqual(x, h)
      if (same && !hit) hit = r
    }
    // 过期的一并清掉
    run(db, 'DELETE FROM login_codes WHERE expires_at <= ?', now.toISOString())
    if (!hit) return false
    const deleted = run(db, 'DELETE FROM login_codes WHERE hash = ?', hit.hash).changes
    return deleted === 1 && new Date(hit.expires_at).getTime() > now.getTime()
  })
}

const DUMMY_ORIGIN = 'http://127.0.0.1'

/**
 * 登录后跳去哪：只接受站内路径（以 / 开头、不以 // 开头），其余一律回到 /。
 * 防开放重定向：反斜杠（浏览器当 / 用）、控制字符和空白（URL 解析时会被删掉，/\t/evil.com 会变成 //evil.com）直接拒绝；
 * 再按 URL 规范化一遍，规范化后的结果还要再查（/.//evil.com 规范化后是 //evil.com）。
 */
export function safeNext(raw: string | undefined): string {
  if (typeof raw !== 'string' || raw === '' || raw.length > 2048) return '/'
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/'
  if (/[\\\u0000- \u007f]/.test(raw)) return '/'
  let u: URL
  try {
    u = new URL(raw, DUMMY_ORIGIN)
  } catch {
    return '/'
  }
  if (u.origin !== DUMMY_ORIGIN) return '/'
  const out = u.pathname + u.search + u.hash
  if (!out.startsWith('/') || out.startsWith('//') || /[\\\u0000- \u007f]/.test(out)) return '/'
  return out
}

/** 打印链接用的前缀：PUBLIC_URL 优先，否则 http://127.0.0.1:PORT */
export function loginBaseUrl(config: Pick<ServerConfig, 'publicUrl' | 'port'>): string {
  return config.publicUrl ?? `http://127.0.0.1:${config.port}`
}

export function loginLink(base: string, code: string): string {
  return `${base.replace(/\/+$/, '')}/login?code=${code}`
}

/**
 * 这个进程是怎么启动的：portable = 便携版（双击「启动」，packaging/portable.ts）；desktop = 桌面 App（packaging/app，M2-C）；
 * source = 从源码（npm start、npm run dev:server）。
 * 只记在内存里，按数据库连接区分；没调过 startupLoginLink（例如测试）时算 source。
 */
export type LaunchMode = 'portable' | 'desktop' | 'source'

const launchModes = new WeakMap<Db, LaunchMode>()

export function launchMode(db: Db): LaunchMode {
  return launchModes.get(db) ?? 'source'
}

/** GET /login/launch 的内容（不要登录）：「需要登录」页据此给出桌面版、便携版或源码启动的提示 */
export function launchInfo(db: Db): { launch: LaunchMode } {
  return { launch: launchMode(db) }
}

/** 服务启动时：生成登录码、记下链接前缀和启动方式，返回要打印的链接 */
export function startupLoginLink(
  db: Db,
  config: Pick<ServerConfig, 'publicUrl' | 'port'>,
  now: Date,
  launch: LaunchMode = 'source',
): { link: string; expiresAt: string } {
  launchModes.set(db, launch)
  const base = loginBaseUrl(config)
  setMeta(db, LOGIN_BASE_META, base)
  const { code, expiresAt } = issueLoginCode(db, now)
  return { link: loginLink(base, code), expiresAt }
}

/**
 * npm run link：明确给了 PUBLIC_URL 或 PORT 就按它们拼链接；否则沿用服务上次启动时的前缀（开发时是 Vite 的地址）。
 */
export function linkFromDb(
  db: Db,
  config: Pick<ServerConfig, 'publicUrl' | 'port'>,
  env: { PUBLIC_URL?: string; PORT?: string },
  now: Date,
): { link: string; expiresAt: string } {
  const explicit = (env.PUBLIC_URL ?? '').trim() !== '' || (env.PORT ?? '').trim() !== ''
  const base = explicit ? loginBaseUrl(config) : (getMeta(db, LOGIN_BASE_META) ?? loginBaseUrl(config))
  const { code, expiresAt } = issueLoginCode(db, now)
  return { link: loginLink(base, code), expiresAt }
}

/** 登录失败页（401）上「怎么拿新链接」的说法 */
const LOGIN_FAILED_TEXT: Record<LaunchMode, { title: string; body: string }> = {
  portable: {
    title: '这个登录链接已经失效',
    body: '回到解压出来的文件夹，再双击一次「启动」，会自动打开并登录。',
  },
  desktop: {
    title: '这个登录链接已经失效',
    body: '重新打开 Inklamp 就能登录。',
  },
  source: {
    title: '登录链接无效或已过期',
    body: '每个登录链接只能用一次，24 小时内有效。请到启动服务的终端里找最新的链接，或者在项目目录运行 <code>npm run link</code> 拿一个新链接。',
  },
}

/** 登录失败页（401）：极简中文 HTML，不加载任何外部资源 */
export function loginFailedHtml(launch: LaunchMode = 'source'): string {
  const { title, body } = LOGIN_FAILED_TEXT[launch]
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { font: 15px/1.7 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 32rem; margin: 18vh auto; padding: 0 16px; color: #18181b; background: #fff; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 8px; }
  p { margin: 0; color: #52525b; }
  code { font-family: ui-monospace, Menlo, Consolas, monospace; background: #f4f4f5; padding: 1px 6px; border-radius: 4px; color: #18181b; }
  @media (prefers-color-scheme: dark) { body { color: #e4e4e7; background: #09090b; } p { color: #a1a1aa; } code { background: #27272a; color: #e4e4e7; } }
</style>
<h1>${title}</h1>
<p>${body}</p>
</html>
`
}

/** 从源码启动时的登录失败页（老名字，保留给已有调用方） */
export const LOGIN_FAILED_HTML = loginFailedHtml('source')
