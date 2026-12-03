import type { Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AppContext } from '../context.ts'
import { getMeta } from '../repo.ts'
import { NEED_LOGIN_MESSAGE, sameToken, SESSION_MAX_AGE_SEC, TOKEN_COOKIE } from '../security.ts'
import { STUDY_COPY_COOKIE } from './preferences.ts'
import { LOGIN_EPOCH, RESTORE_ID } from './restore.ts'

const COOKIE = 'inklamp_restore_session'
const options = { httpOnly: true, sameSite: 'Strict' as const, path: '/' }
export function clearRestoreCookie(c: Context) {
  deleteCookie(c, COOKIE, options)
}

/** 一次性登录成功后再签发恢复后的凭证。启动器与本机服务之间的签名仍用原设备密钥。 */
export function mountSessionGuard(app: Hono, ctx: AppContext) {
  let active = 0
  let restoring = false
  let qrEpoch: string | undefined
  app.use('/login', async (c, next) => {
    const epoch = getMeta(ctx.db, LOGIN_EPOCH)
    await next()
    if (epoch && c.res.status === 302 && c.res.headers.getSetCookie().some(line => line.startsWith(`${TOKEN_COOKIE}=${ctx.token};`))) {
      setCookie(c, COOKIE, epoch, { ...options, maxAge: SESSION_MAX_AGE_SEC })
      // 桌面端下次启动可能换端口。只把公开的批次号给页面，学习偏好仍须登录才能取。
      const revision = getMeta(ctx.db, RESTORE_ID)
      if (revision) setCookie(c, STUDY_COPY_COOKIE, revision, { ...options, httpOnly: false, maxAge: SESSION_MAX_AGE_SEC })
    }
  })
  app.use('/api/*', async (c, next) => {
    const epoch = getMeta(ctx.db, LOGIN_EPOCH)
    if (epoch && !sameToken(getCookie(c, COOKIE) ?? '', epoch)) return c.json({ error: NEED_LOGIN_MESSAGE, needLogin: true }, 401)
    if (restoring) return c.json({ error: '正在恢复备份，请稍等片刻。' }, 409)
    if (c.req.path.startsWith('/api/backup/')) return next()
    if (epoch && c.req.path === '/api/settings/bili/qr/poll' && qrEpoch !== epoch) return c.json({ status: 'expired' })
    active++
    let streaming = false
    try {
      await next()
      if (c.req.path === '/api/settings/bili/qr' && c.res.ok) qrEpoch = epoch
      if (c.req.path === '/api/logout' && c.res.ok) clearRestoreCookie(c)
      const body = c.res.body
      if (body && c.res.headers.get('content-type')?.startsWith('text/event-stream')) {
        // 上课、助教等请求先返回响应头，直到流结束才算写完。
        const reader = body.getReader()
        let released = false
        const release = () => { if (!released) { released = true; active-- } }
        const stream = new ReadableStream({
          async pull(controller) {
            try {
              const chunk = await reader.read()
              if (chunk.done) { controller.close(); release() }
              else controller.enqueue(chunk.value)
            } catch (error) { controller.error(error); release() }
          },
          async cancel(reason) { try { await reader.cancel(reason) } finally { release() } },
        })
        c.res = new Response(stream, c.res)
        streaming = true
      }
    } finally { if (!streaming) active-- }
  })
  return {
    begin() {
      if (active || restoring) return false
      restoring = true
      return true
    },
    end() { restoring = false },
  }
}
