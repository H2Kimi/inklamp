/**
 * 安全中间件（本地服务也要防：别的网页可以向 127.0.0.1 发请求，DNS 重绑定可以伪装成同源）。
 * 1. Host 只认 127.0.0.1:端口 和 localhost:端口（挡 DNS 重绑定）
 * 2. 非 GET/HEAD/OPTIONS 请求的 Origin 必须是上面两个源之一（挡跨站提交）
 * 3. /api 必须带有效的会话 cookie，否则 401 { error, needLogin: true }。
 *    cookie 只在用一次性登录链接（GET /login?code=…）时下发，页面和静态文件不再下发。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

export const TOKEN_COOKIE = 'ecw_token'
/** 会话 cookie 的有效期（浏览器关掉再开仍然登录着） */
export const SESSION_MAX_AGE_SEC = 30 * 24 * 3600

export const NEED_LOGIN_MESSAGE = '还没有登录或登录已失效：请打开启动服务时终端里打印的登录链接，或在项目目录运行 npm run link 拿一个新链接'

export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`])
}

export function allowedOrigins(port: number, extra: string[] = []): Set<string> {
  return new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...extra])
}

export function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** 请求是否带着有效的会话 cookie */
export function hasSession(c: Context, token: string): boolean {
  const got = getCookie(c, TOKEN_COOKIE)
  return got !== undefined && sameToken(got, token)
}

export function setSessionCookie(c: Context, token: string): void {
  setCookie(c, TOKEN_COOKIE, token, { httpOnly: true, sameSite: 'Strict', path: '/', maxAge: SESSION_MAX_AGE_SEC })
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, TOKEN_COOKIE, { httpOnly: true, sameSite: 'Strict', path: '/' })
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function securityMiddleware(opts: { port: number; token: string; extraOrigins?: string[] }): MiddlewareHandler {
  const hosts = allowedHosts(opts.port)
  const origins = allowedOrigins(opts.port, opts.extraOrigins)
  return async (c, next) => {
    // 1. Host：优先看请求头（真实连接一定有），没有时看 URL
    const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase()
    if (!hosts.has(host)) return c.json({ error: '请求的 Host 不被允许（只接受 127.0.0.1 和 localhost）' }, 403)

    // 2. Origin：会改数据的请求必须来自本机页面
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin')
      if (!origin || !origins.has(origin.toLowerCase())) return c.json({ error: '请求来源（Origin）不被允许' }, 403)
    }

    // 3. 会话：只有 /api 要求；页面和静态文件不需要、也不下发
    const isApi = c.req.path === '/api' || c.req.path.startsWith('/api/')
    if (isApi) {
      c.header('Cache-Control', 'no-store')
      if (!hasSession(c, opts.token)) return c.json({ error: NEED_LOGIN_MESSAGE, needLogin: true }, 401)
    }

    c.header('X-Content-Type-Options', 'nosniff')
    c.header('X-Frame-Options', 'DENY')
    c.header('Referrer-Policy', 'no-referrer')
    await next()
  }
}
