import type { BackendReady } from './protocol.ts'

export function backendReady(message: unknown): BackendReady | undefined {
  if (!message || typeof message !== 'object') return undefined
  const { type, port, code } = message as Partial<BackendReady>
  if (type !== 'ready' || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return undefined
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) return undefined
  return { type, port, code }
}

/** 用窗口的持久会话在后台完成登录。返回是否使用了这次启动生成的登录码。 */
export async function enterApp(request: (url: string, options: RequestInit) => Promise<Response>, origin: string, code: string): Promise<boolean> {
  async function status(path: string, redirect: RequestRedirect = 'error') {
    const res = await request(`${origin}${path}`, {
      credentials: 'include', redirect, cache: 'no-store', signal: AbortSignal.timeout(8_000),
    })
    await res.body?.cancel()
    return res.status
  }
  const health = '/api/health'
  const initial = await status(health)
  if (initial === 200) return false
  if (initial !== 401) throw new Error('本机服务未就绪。')
  // 跳转目标始终为首页。先确认会话有效，再让窗口加载首页。
  await status(`/login?code=${encodeURIComponent(code)}`, 'follow')
  if (await status(health) !== 200) throw new Error('未能建立本机登录状态。')
  return true
}
