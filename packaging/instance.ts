import { createHash, createHmac, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { createConnection } from 'node:net'
import { join, posix, win32 } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { issueLoginCode, loginLink } from '../server/src/login.ts'
import { getMeta } from '../server/src/repo.ts'
import { sameToken } from '../server/src/security.ts'
import { LaunchError, listenOn } from './network.ts'
import { PRODUCT_NAME } from './product.ts'

const MAC_SOCKET_PATH_BYTES = 104
const SQLITE_BUSY = 5

export function instanceEndpoint(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  const canonical = platform === 'win32' ? win32.normalize(dataDir).toLowerCase() : dataDir
  const hash = createHash('sha256').update(canonical).digest('hex')
  if (platform === 'darwin') {
    const local = posix.join(canonical, '.instance.sock')
    // macOS 的 sun_path 要留一个字节给结尾的空字符。
    if (Buffer.byteLength(local) < MAC_SOCKET_PATH_BYTES) return local
    return `/tmp/exam-cram-${process.getuid?.()}/${hash}.sock`
  }
  const name = `exam-cram-${hash}`
  return platform === 'win32' ? `\\\\.\\pipe\\${name}` : `\0${name}`
}

function prepareMacFallback(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = lstatSync(dir)
  if (!info.isDirectory() || info.uid !== process.getuid?.()) {
    throw new LaunchError(`无法使用临时套接字目录 ${dir}。请检查目录的归属和权限。`)
  }
  chmodSync(dir, 0o700)
}

function lockMacInstance(dataDir: string): DatabaseSync | undefined {
  const file = join(dataDir, '.instance-lock.db')
  const lock = new DatabaseSync(file, { timeout: 0 })
  try {
    chmodSync(file, 0o600)
    // 独立于业务库持有写锁。进程退出即释放，同一时刻只有一个进程能清理套接字并监听。
    lock.exec('BEGIN IMMEDIATE')
    return lock
  } catch (error) {
    lock.close()
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return undefined
    throw error
  }
}

async function removeStaleMacSocket(endpoint: string): Promise<boolean> {
  const old = lstatSync(endpoint, { throwIfNoEntry: false })
  if (!old) return true
  if (!old.isSocket() || old.uid !== process.getuid?.()) {
    throw new LaunchError(`单实例套接字的位置已被其他文件占用：${endpoint}。请联系维护者。`)
  }
  const refused = await new Promise<boolean>((resolve) => {
    const probe = createConnection(endpoint)
    probe.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ECONNREFUSED'))
    probe.once('connect', () => { probe.destroy(); resolve(false) })
    probe.setTimeout(1000, () => { probe.destroy(); resolve(false) })
  })
  if (!refused) return false
  const current = lstatSync(endpoint, { throwIfNoEntry: false })
  if (!current) return true
  if (!current.isSocket() || current.dev !== old.dev || current.ino !== old.ino) return false
  unlinkSync(endpoint)
  return true
}

async function listenInstance(control: Server, endpoint: string, mac: boolean): Promise<boolean> {
  try {
    await listenOn(control, { path: endpoint })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    if (!mac || !(await removeStaleMacSocket(endpoint))) return false
    await listenOn(control, { path: endpoint })
  }
  if (mac) {
    try {
      chmodSync(endpoint, 0o600)
    } catch (error) {
      control.close()
      control.closeAllConnections()
      throw error
    }
  }
  return true
}

function sign(token: string, challenge: string, port: number): string {
  return createHmac('sha256', token).update(`${challenge}:${port}`).digest('hex')
}

function linkFromInstance(endpoint: string, dataDir: string): Promise<string | undefined> {
  const challenge = randomBytes(32).toString('hex')
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: endpoint, path: `/${challenge}`, agent: false, timeout: 1000 }, (response) => {
      response.resume()
      const port = Number(response.headers['x-ecw-port'])
      const proof = response.headers['x-ecw-proof']
      const file = join(dataDir, 'app.db')
      if (response.statusCode !== 204 || !Number.isInteger(port) || port < 1 || port > 65535 || typeof proof !== 'string' || !existsSync(file)) {
        resolve(undefined)
        return
      }
      try {
        // 另一个进程只颁发登录码，不迁移库，也不从 IPC 接收明文凭证。
        const db = new DatabaseSync(file, { timeout: 5000 })
        try {
          const token = getMeta(db, 'session_token')
          if (!token || !sameToken(proof, sign(token, challenge, port))) {
            resolve(undefined)
            return
          }
          const { code } = issueLoginCode(db, new Date())
          resolve(loginLink(`http://127.0.0.1:${port}`, code))
        } finally {
          db.close()
        }
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', () => resolve(undefined))
    req.on('timeout', () => req.destroy())
    req.end()
  })
}

type PrimaryInstance = { kind: 'primary'; publish(port: number, token: string): void; close(): void }
type Instance = PrimaryInstance | { kind: 'existing'; link: string }

export function acquireInstance(dataDir: string, platform?: NodeJS.Platform): Promise<Instance>
export function acquireInstance(dataDir: string, platform: NodeJS.Platform, mode: 'exclusive'): Promise<PrimaryInstance | undefined>
export async function acquireInstance(
  dataDir: string, platform: NodeJS.Platform = process.platform, mode?: 'exclusive',
): Promise<Instance | undefined> {
  const canonical = realpathSync.native(dataDir)
  const endpoint = instanceEndpoint(canonical, platform)
  const mac = platform === 'darwin'
  if (mac && posix.dirname(endpoint) !== canonical) prepareMacFallback(posix.dirname(endpoint))
  let running: { port: number; token: string } | undefined
  const control = createServer({ requestTimeout: 3000, headersTimeout: 3000, connectionsCheckingInterval: 1000, maxHeaderSize: 1024 }, (req, res) => {
    const challenge = /^\/([a-f0-9]{64})$/.exec(req.url ?? '')?.[1]
    res.setHeader('Connection', 'close')
    if (req.method !== 'GET' || !challenge || !running) {
      res.writeHead(503).end()
      return
    }
    const { port, token } = running
    // 只返回端口与签名。登录码由持有同一数据目录权限的进程自己入库。
    res.writeHead(204, { 'X-ECW-Port': port, 'X-ECW-Proof': sign(token, challenge, port) }).end()
  })

  const deadline = Date.now() + 15_000
  do {
    let lock = mac ? lockMacInstance(canonical) : undefined
    let listening = false
    try {
      // Windows 命名管道和 Linux 抽象套接字都由系统独占，进程终止后自动释放。
      listening = (!mac || !!lock) && await listenInstance(control, endpoint, mac)
      if (listening) {
        return {
          kind: 'primary',
          publish: (port, token) => { running = { port, token } },
          close: () => {
            control.close()
            control.closeAllConnections()
            lock?.close()
            lock = undefined
          },
        }
      }
    } finally {
      if (!listening) lock?.close()
    }
    if (mode === 'exclusive') return undefined
    const link = await linkFromInstance(endpoint, dataDir)
    if (link) return { kind: 'existing', link }
    await delay(150)
  } while (Date.now() < deadline)
  throw new LaunchError(`${PRODUCT_NAME} 正在打开或关闭，等几秒再双击「启动」。`)
}
