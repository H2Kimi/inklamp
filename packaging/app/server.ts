import { chmodSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { getRequestListener } from '@hono/node-server'
import { createApp, type AppHandle } from '../../server/src/app.ts'
import { resolveConfig } from '../../server/src/config.ts'
import { DatabaseUpgradeError } from '../../server/src/db.ts'
import { startupLoginLink } from '../../server/src/login.ts'
import { configureModelKey } from '../../server/src/model-key.ts'
import { resolvePortableDataDir } from '../data-dir.ts'
import { acquireInstance } from '../instance.ts'
import { listenWeb } from '../network.ts'
import { PRODUCT_NAME, RELEASE_REPOSITORY } from '../product.ts'
import { BACKEND_STOP, type BackendMessage, type StartupFailure } from './protocol.ts'

interface ParentPort {
  postMessage(message: BackendMessage): void
  on(event: 'message', handler: (event: { data: unknown }) => void): void
}

function failureReason(error: unknown, stage: StartupFailure): StartupFailure {
  const { code, errcode } = error as NodeJS.ErrnoException & { errcode?: number }
  if (code === 'ENOSPC' || (Number(errcode) & 0xff) === 13) return 'disk'
  if (error instanceof DatabaseUpgradeError) return 'migration'
  if (['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST'].includes(code ?? '') || [8, 14].includes(Number(errcode) & 0xff)) return 'storage'
  return stage
}

/** 由桌面外壳启动。桌面进程使用 Electron 私有消息通道，测试可用 Node 的父子进程通道。 */
export async function runDesktopServer(): Promise<void> {
  const parent = (process as NodeJS.Process & { parentPort?: ParentPort | null }).parentPort
  if (!parent && !process.send) throw new Error('桌面服务需要由外壳启动。')
  const send = (message: BackendMessage) => {
    if (parent) parent.postMessage(message)
    else process.send?.(message)
  }

  let running: AppHandle | undefined
  let instance: Awaited<ReturnType<typeof acquireInstance>> | undefined
  const server = createServer(getRequestListener((req) => running?.app.fetch(req) ?? new Response(`${PRODUCT_NAME} 正在启动`, { status: 503 })))
  function close() {
    server.close()
    server.closeAllConnections()
    running?.close()
    running = undefined
    if (instance?.kind === 'primary') instance.close()
    instance = undefined
  }

  function stop(exitCode: number) {
    // 中断尚未完成的请求，关库并释放占用。任务由现有机制在下次打开时续跑。
    close()
    process.exit(exitCode)
  }

  const handle = (message: unknown) => { if (message === BACKEND_STOP) stop(0) }
  if (parent) parent.on('message', ({ data }) => handle(data))
  else {
    process.on('message', handle)
    process.once('disconnect', () => stop(0))
  }
  process.once('SIGINT', () => stop(0))
  process.once('SIGTERM', () => stop(0))

  let stage: StartupFailure = 'storage'
  try {
    const { dataDir } = resolvePortableDataDir(process.platform, process.env, homedir())
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(dataDir, 0o700)
    instance = await acquireInstance(dataDir, process.platform, 'exclusive')
    if (!instance) {
      send({ type: 'failed', reason: 'busy' })
      return
    }

    stage = 'startup'
    const config = resolveConfig(process.env, { dataDir, publicUrl: null, extraOrigins: [] })
    if (!config.webDist) {
      close()
      send({ type: 'failed', reason: 'frontend' })
      return
    }
    stage = 'port'
    config.port = await listenWeb(server, config.port)
    server.on('error', () => stop(1))

    stage = 'storage'
    running = createApp({ config })
    stage = 'startup'
    configureModelKey(running.ctx, { INKLAMP_RELEASE_REPOSITORY: RELEASE_REPOSITORY, ...process.env })
    // 桌面版的登录页提示重新打开 Inklamp，登录码仅交给桌面主进程。
    const { link } = startupLoginLink(running.ctx.db, config, new Date(), 'desktop')
    const code = new URL(link).searchParams.get('code')!
    instance.publish(config.port, running.ctx.token)
    send({ type: 'ready', port: config.port, code })
  } catch (error) {
    close()
    send({ type: 'failed', reason: failureReason(error, stage) })
  }
}
