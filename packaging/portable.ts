import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { win32 } from 'node:path'
import { getRequestListener } from '@hono/node-server'
import { type AppHandle, createApp } from '../server/src/app.ts'
import { loadDotEnv, resolveConfig, type ServerConfig } from '../server/src/config.ts'
import { DatabaseUpgradeError } from '../server/src/db.ts'
import { startupLoginLink } from '../server/src/login.ts'
import { configureModelKey } from '../server/src/model-key.ts'
import { resolvePortableDataDir } from './data-dir.ts'
import { acquireInstance } from './instance.ts'
import { LaunchError, listenWeb } from './network.ts'
import { PRODUCT_NAME, RELEASE_REPOSITORY } from './product.ts'

export { portableDataDir, resolvePortableDataDir, type DataDirFs } from './data-dir.ts'

export function browserCommand(platform: NodeJS.Platform, link: string) {
  if (platform === 'win32') {
    // 链接由本地端口与 base64url 登录码组成。start 的第一个引号参数是窗口标题。
    const cmd = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
    return { cmd, args: ['/d', '/s', '/c', `start "" "${link}"`], windowsVerbatimArguments: true }
  }
  return { cmd: platform === 'darwin' ? 'open' : 'xdg-open', args: [link], windowsVerbatimArguments: false }
}

/**
 * 终端里给学生看的话（审查 0-1）：黑窗口别关、下次怎么打开、浏览器没弹出来怎么办。
 * 不说「只能用一次」（读起来像下次登不了）；链接放最后一行，方便复制。
 */
export function startupMessage(kind: 'started' | 'running', link: string): string {
  const head = kind === 'started'
    ? [
        `${PRODUCT_NAME} 已经打开，浏览器会自动弹出来。`,
        '用的时候别关这个窗口，可以最小化；复习完再关。',
        '下次复习：再双击「启动」就行。',
      ]
    : [`${PRODUCT_NAME} 已经在运行，正在浏览器里打开。`]
  return [...head, '', '浏览器没弹出来？把下面这行复制到浏览器地址栏：', '', `    ${link}`, ''].join('\n')
}

function openBrowser(link: string): void {
  const { cmd, args, windowsVerbatimArguments } = browserCommand(process.platform, link)
  const opener = spawn(cmd, args, { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true, windowsVerbatimArguments })
  opener.on('error', () => {})
  opener.unref()
}

function launchMessage(error: unknown): string {
  if (error instanceof LaunchError || error instanceof DatabaseUpgradeError) return error.message
  const { code, errcode } = error as NodeJS.ErrnoException & { errcode?: number }
  if (code === 'ENOSPC' || (Number(errcode) & 0xff) === 13) return '电脑的磁盘满了。删掉一些不用的文件，再双击「启动」。'
  if (['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST'].includes(code ?? '') || [8, 14].includes(Number(errcode) & 0xff)) {
    return `${PRODUCT_NAME} 没法保存数据。看看杀毒软件有没有拦下它，再双击「启动」。`
  }
  return `${PRODUCT_NAME} 没能打开。把整个压缩包重新解压一遍，再双击「启动」；还不行就联系发给你软件的人。`
}

async function launch(): Promise<void> {
  loadDotEnv()
  const env = process.env
  const { dataDir } = resolvePortableDataDir(process.platform, env, homedir())
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(dataDir, 0o700)
  let config: ServerConfig
  try {
    config = resolveConfig(env, { dataDir, publicUrl: null, extraOrigins: [] })
  } catch (error) {
    throw new LaunchError('端口设置不对。请清除环境变量 PORT 后重新启动。', { cause: error })
  }

  const instance = await acquireInstance(dataDir)
  if (instance.kind === 'existing') {
    console.log(startupMessage('running', instance.link))
    openBrowser(instance.link)
    // Windows 上这个窗口随进程一起关：留几秒，浏览器没弹出来时还来得及复制链接
    if (process.platform === 'win32') {
      console.log('这个窗口 15 秒后自己关掉。')
      await new Promise((resolve) => setTimeout(resolve, 15_000))
    }
    return
  }

  let running: AppHandle | undefined
  const server = createServer(getRequestListener((req) => running?.app.fetch(req) ?? new Response(`${PRODUCT_NAME} 正在启动`, { status: 503 })))
  const stop = () => {
    server.close()
    server.closeAllConnections()
    running?.close()
    instance.close()
  }
  try {
    const port = await listenWeb(server, config.port)
    if (!config.webDist) throw new LaunchError('文件不全。把整个压缩包重新解压一遍，再双击「启动」。')
    config.port = port
    running = createApp({ config })
    configureModelKey(running.ctx, { INKLAMP_RELEASE_REPOSITORY: RELEASE_REPOSITORY, ...env })
    const { link } = startupLoginLink(running.ctx.db, config, new Date(), 'portable')
    instance.publish(port, running.ctx.token)
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM']
    if (process.platform === 'darwin') signals.push('SIGHUP')
    for (const signal of signals) {
      process.once(signal, () => { stop(); process.exit(0) })
    }
    console.log(startupMessage('started', link))
    openBrowser(link)
  } catch (error) {
    stop()
    throw error
  }
}

if (import.meta.main) {
  try {
    await launch()
  } catch (error) {
    console.error(launchMessage(error))
    process.exitCode = 1
  }
}
