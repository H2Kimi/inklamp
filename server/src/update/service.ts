import { PACKAGE_VERSION } from '../../../packaging/product.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { getMeta, setMeta } from '../repo.ts'
import { compareVersions } from './version.ts'

// 发布仓库（「所有者/仓库名」）由安装包和便携版通过 INKLAMP_RELEASE_REPOSITORY 传入（packaging/product.ts）。
// 从源码运行、跑测试时没有它，不检查更新、不联网。
const releaseRepository = ''
const preference = 'updates.enabled'

function webAddress(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return null
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.hash) return null
  return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1') ? url.href : null
}

export function manifestAddress(env: NodeJS.ProcessEnv) {
  if (env.INKLAMP_UPDATE_URL !== undefined) return webAddress(env.INKLAMP_UPDATE_URL.trim())
  const repo = (env.INKLAMP_RELEASE_REPOSITORY ?? releaseRepository).trim()
  return /^[\w-]+\/[\w.-]+$/.test(repo) && !repo.endsWith('/..') && !repo.endsWith('/.')
    ? `https://api.github.com/repos/${repo}/releases/latest` : null
}

interface Release { version: string; url: string }
type Result = 'unconfigured' | 'disabled' | 'unchecked' | 'offline' | 'current' | 'available'

function createUpdates(ctx: AppContext, address: string | null, send: typeof fetch) {
  let enabled = getMeta(ctx.db, preference) !== '0'
  let result: Result = 'unchecked'
  let latest: Release | null = null
  let flight: { controller: AbortController; done: Promise<void> } | undefined

  function status() {
    return { currentVersion: PACKAGE_VERSION, configured: !!address, enabled,
      result: !enabled ? 'disabled' : !address ? 'unconfigured' : result,
      latest: enabled ? latest : null }
  }

  function cancel() {
    flight?.controller.abort()
    flight = undefined
  }

  async function check() {
    if (!enabled || !address) return status()
    if (!flight) {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)])
      const url = address
      const done = (async () => {
        try {
          const response = await send(url, { method: 'GET', headers: { Accept: 'application/json' },
            credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal })
          if (!response.ok) {
            await response.body?.cancel()
            throw new Error()
          }
          const body = await response.json() as Record<string, unknown> | null
          const tag = body?.tag_name ?? body?.version
          const order = typeof tag === 'string' ? compareVersions(tag, PACKAGE_VERSION) : null
          const page = webAddress(body?.html_url ?? body?.downloadUrl)
          if (typeof tag !== 'string' || order === null || !page || body?.draft === true) throw new Error()
          if (signal.aborted) return
          latest = order > 0 ? { version: tag.replace(/^v/, ''), url: page } : null
          result = latest ? 'available' : 'current'
        } catch {
          if (!controller.signal.aborted) result = 'offline'
        }
      })()
      flight = { controller, done }
      void done.then(() => { if (flight?.controller === controller) flight = undefined })
    }
    await flight.done
    return status()
  }

  return {
    cancel, check,
    async read() {
      await flight?.done
      return status()
    },
    setEnabled(value: unknown) {
      if (typeof value !== 'boolean') throw new ApiError(400, '请选择是否检查更新。')
      setMeta(ctx.db, preference, value ? '1' : '0')
      enabled = value
      if (!enabled) { cancel(); latest = null; result = 'unchecked' }
      return enabled ? check() : status()
    },
  }
}

const services = new WeakMap<AppContext, ReturnType<typeof createUpdates>>()

export function configureUpdates(ctx: AppContext, env: NodeJS.ProcessEnv, send: typeof fetch = fetch) {
  services.get(ctx)?.cancel()
  const service = createUpdates(ctx, manifestAddress(env), send)
  services.set(ctx, service)
  void service.check()
  return service
}

export function updates(ctx: AppContext) {
  const service = services.get(ctx)
  if (!service) throw new ApiError(503, '更新设置暂时不可用。')
  return service
}
