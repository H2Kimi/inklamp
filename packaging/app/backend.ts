import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { utilityProcess } from 'electron'
import { DESKTOP_ARG, PRODUCT_NAME } from '../product.ts'
import { backendReady } from './login.ts'
import { redactStartupError } from './redact.ts'
import { BACKEND_STOP, type BackendMessage, type BackendReady, type StartupFailure } from './protocol.ts'

export class BackendFailure extends Error {
  readonly reason: StartupFailure

  constructor(reason: StartupFailure) {
    super('桌面服务启动失败。')
    this.reason = reason
  }
}

export function startBackend(root: string, log: (message: string) => void, onExit: () => void) {
  const child = utilityProcess.fork(join(root, 'server', 'src', 'main.ts'), [DESKTOP_ARG], {
    cwd: root,
    serviceName: `${PRODUCT_NAME} 本机服务`,
    // 平时日志只写外壳生成的状态，避免记录模型服务响应或登录信息。只有启动失败时，
    // 把本机服务最后的报错（这时还没调用过模型）打码后写进日志，否则 desktop.log 里只有一句「启动失败」查不出原因。
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-3000) })
  const reportStartupError = () => {
    const tail = redactStartupError(stderr)
    if (tail) log(`本机服务启动报错：\n${tail}`)
  }
  child.on('error', () => log('本机服务发生内部错误。'))
  child.once('spawn', () => log(`本机服务进程 ${child.pid} 已打开。`))
  let exited = false
  const exit = new Promise<void>((resolve) => {
    child.once('exit', (code) => {
      exited = true
      log(`本机服务已退出（${code}）。`)
      resolve()
      onExit()
    })
  })

  const ready = new Promise<BackendReady>((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('exit', onEarlyExit)
    }
    function fail(reason: StartupFailure) {
      cleanup()
      reject(new BackendFailure(reason))
    }
    function onEarlyExit() { reportStartupError(); fail('startup') }
    function onMessage(message: BackendMessage) {
      if (message?.type === 'failed') {
        fail(message.reason)
        return
      }
      const backend = backendReady(message)
      if (backend) {
        cleanup()
        resolve(backend)
      }
    }
    const timer = setTimeout(() => { reportStartupError(); fail('startup') }, 30_000)
    child.on('message', onMessage)
    child.once('exit', onEarlyExit)
  })

  let stopping: Promise<void> | undefined
  function stop() {
    if (exited) return exit
    return stopping ??= (async () => {
      log('正在关闭本机服务。')
      child.postMessage(BACKEND_STOP)
      await Promise.race([exit, delay(4_000, undefined, { ref: false })])
      if (exited) return
      log('本机服务关闭超时，正在结束进程。')
      child.kill()
      await Promise.race([exit, delay(2_000, undefined, { ref: false })])
    })()
  }
  return { ready, stop }
}

