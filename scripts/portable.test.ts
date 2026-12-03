import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { acquireInstance, instanceEndpoint } from '../packaging/instance.ts'
import { listenWeb } from '../packaging/network.ts'
import { browserCommand, portableDataDir, resolvePortableDataDir } from '../packaging/portable.ts'
import { PRODUCT_NAME } from '../packaging/product.ts'
import { openDb } from '../server/src/db.ts'
import { consumeLoginCode } from '../server/src/login.ts'
import { setMeta } from '../server/src/repo.ts'
import { newToken } from '../server/src/security.ts'

test('Windows 中文路径、空格、持久化目录和默认浏览器命令', () => {
  const home = 'C:\\Users\\学生 用户'
  const local = win32.join(home, 'AppData', 'Local')
  const data = win32.join(local, PRODUCT_NAME)
  assert.equal(portableDataDir('win32', { LOCALAPPDATA: local }, home), data)
  assert.equal(portableDataDir('win32', {}, home), data)
  assert.equal(portableDataDir('win32', { DATA_DIR: 'E:\\备份 目录\\数据' }, home), 'E:\\备份 目录\\数据')
  assert.match(instanceEndpoint(data, 'win32'), /^\\\\\.\\pipe\\exam-cram-[a-f0-9]{64}$/)
  assert.equal(instanceEndpoint(data, 'win32'), instanceEndpoint(data.replaceAll('\\', '/').toUpperCase(), 'win32'))
  const command = browserCommand('win32', 'http://127.0.0.1:1234/login?code=test')
  assert.equal(win32.basename(command.cmd), 'cmd.exe')
  assert.equal(command.args.at(-1), 'start "" "http://127.0.0.1:1234/login?code=test"')
  assert.equal(portableDataDir('linux', { XDG_DATA_HOME: '/tmp/学 生' }, '/home/student'), `/tmp/学 生/${PRODUCT_NAME}`)
})

test('macOS 默认数据目录包含 Application Support，浏览器用 open 打开登录链接', () => {
  const home = '/Users/学生 用户'
  const dataDir = `${home}/Library/Application Support/${PRODUCT_NAME}`
  assert.equal(portableDataDir('darwin', {}, home), dataDir)
  assert.equal(portableDataDir('darwin', { XDG_DATA_HOME: '/tmp/别处' }, home), dataDir)
  assert.equal(portableDataDir('darwin', { DATA_DIR: '/Volumes/备份 磁盘/课程' }, home), '/Volumes/备份 磁盘/课程')
  const link = 'http://127.0.0.1:1234/login?code=test'
  assert.deepEqual(browserCommand('darwin', link), { cmd: 'open', args: [link], windowsVerbatimArguments: false })
})

test('macOS 套接字路径按 UTF-8 字节计，103 字节可用，超长路径按数据目录回退', () => {
  const local = `/Users/学生 用户/Library/Application Support/${PRODUCT_NAME}`
  assert.equal(instanceEndpoint(local, 'darwin'), `${local}/.instance.sock`)
  const segment = '测'.repeat(16)
  const base = `/Users/${segment} A`
  const dataDir = base + 'x'.repeat(103 - Buffer.byteLength(`${base}/.instance.sock`))
  const atLimit = instanceEndpoint(dataDir, 'darwin')
  assert.equal(atLimit, `${dataDir}/.instance.sock`)
  assert.equal(Buffer.byteLength(atLimit), 103)
  const overLimit = dataDir + 'y'
  const fallback = instanceEndpoint(overLimit, 'darwin')
  assert.match(fallback, /^\/tmp\/exam-cram-[^/]+\/[a-f0-9]{64}\.sock$/)
  assert.ok(Buffer.byteLength(fallback) < 104)
  assert.equal(instanceEndpoint(overLimit, 'darwin'), fallback)
  assert.notEqual(instanceEndpoint(dataDir + 'z', 'darwin'), fallback)
  assert.match(instanceEndpoint(overLimit, 'linux'), /^\0exam-cram-[a-f0-9]{64}$/)
})

test('目标端口被占用时直接监听系统分配的端口', async (t) => {
  const occupied = createServer()
  occupied.listen(0, '127.0.0.1')
  await once(occupied, 'listening')
  t.after(() => occupied.close())
  const preferred = (occupied.address() as AddressInfo).port
  const server = createServer((_, res) => res.end('已启动'))
  t.after(() => server.close())
  const port = await listenWeb(server, preferred)
  assert.notEqual(port, preferred)
  assert.equal((server.address() as AddressInfo).address, '127.0.0.1')
  const response = await fetch(`http://127.0.0.1:${port}`)
  assert.equal(await response.text(), '已启动')
})

test('并行启动只占一个实例，第二次给同一个库发新登录码，关闭后可以再次占用', { skip: !['linux', 'win32'].includes(process.platform) }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ecw-instance-test-'))
  const primary = await acquireInstance(dir)
  assert.equal(primary.kind, 'primary')
  const db = openDb(join(dir, 'app.db'))
  try {
    const token = newToken()
    setMeta(db, 'session_token', token)
    const secondary = acquireInstance(dir)
    primary.publish(43123, token)
    const existing = await secondary
    assert.equal(existing.kind, 'existing')
    const url = new URL(existing.link)
    assert.equal(url.origin, 'http://127.0.0.1:43123')
    assert.equal(consumeLoginCode(db, url.searchParams.get('code') ?? undefined, new Date()), true)
    assert.equal(consumeLoginCode(db, url.searchParams.get('code') ?? undefined, new Date()), false)
    primary.close()
    const next = await acquireInstance(dir)
    assert.equal(next.kind, 'primary')
    next.close()
  } finally {
    primary.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('macOS 模式接管异常退出的套接字，并行启动复用接管后的实例', { skip: !['linux', 'darwin'].includes(process.platform), timeout: 10000 }, async (t) => {
  const dir = mkdtempSync('/tmp/ecw-mac-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dataDir = join(dir, '中文 数据')
  mkdirSync(dataDir, { mode: 0o700 })
  const endpoint = instanceEndpoint(realpathSync.native(dataDir), 'darwin')
  const db = openDb(join(dataDir, 'app.db'))
  t.after(() => db.close())
  const token = newToken()
  setMeta(db, 'session_token', token)

  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { acquireInstance } = await import(process.argv[1])
    const instance = await acquireInstance(process.argv[2], 'darwin')
    if (instance.kind !== 'primary') throw new Error('未取得实例')
    process.send('已监听')
  `, new URL('../packaging/instance.ts', import.meta.url).href, dataDir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  t.after(async () => { if (child.kill('SIGKILL')) await exited })
  const [message] = await Promise.race([once(child, 'message'), exited])
  assert.equal(message, '已监听')
  assert.equal(lstatSync(endpoint).mode & 0o777, 0o600)
  assert.equal(statSync(join(dataDir, '.instance-lock.db')).mode & 0o777, 0o600)
  assert.ok(child.kill('SIGKILL'))
  await exited
  assert.ok(lstatSync(endpoint).isSocket())

  const primary = await acquireInstance(dataDir, 'darwin')
  assert.equal(primary.kind, 'primary')
  t.after(() => primary.close())
  const secondary = acquireInstance(dataDir, 'darwin')
  primary.publish(43123, token)
  const existing = await secondary
  assert.equal(existing.kind, 'existing')
  const url = new URL(existing.link)
  assert.equal(url.origin, 'http://127.0.0.1:43123')
  assert.equal(consumeLoginCode(db, url.searchParams.get('code') ?? undefined, new Date()), true)
  primary.close()
  assert.equal(existsSync(endpoint), false)
  const next = await acquireInstance(dataDir, 'darwin')
  assert.equal(next.kind, 'primary')
  next.close()
})

test('macOS 模式保留占用套接字路径的普通文件', { skip: !['linux', 'darwin'].includes(process.platform) }, async (t) => {
  const dir = mkdtempSync('/tmp/ecw-mac-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const endpoint = instanceEndpoint(realpathSync.native(dir), 'darwin')
  writeFileSync(endpoint, '保留')
  await assert.rejects(acquireInstance(dir, 'darwin'), /套接字的位置已被其他文件占用/)
  assert.equal(readFileSync(endpoint, 'utf8'), '保留')
})

test('改名后数据目录：旧「复习台」目录整个搬到 Inklamp，搬不动就继续用旧目录', () => {
  assert.equal(PRODUCT_NAME, 'Inklamp')
  const home = mkdtempSync(join(tmpdir(), 'ecw-rename-'))
  try {
    const parent = join(home, '.local', 'share')
    const oldDir = join(parent, '复习台')
    const newDir = join(parent, 'Inklamp')
    mkdirSync(oldDir, { recursive: true })
    writeFileSync(join(oldDir, 'app.db'), 'old')
    // 新目录不存在、旧目录在 → 改名过去，数据还在
    const r = resolvePortableDataDir('linux', {}, home)
    assert.deepEqual(r, { dataDir: newDir, migratedFrom: oldDir })
    assert.equal(readFileSync(join(newDir, 'app.db'), 'utf8'), 'old')
    assert.equal(existsSync(oldDir), false)
    // 再启动：新目录已经有了，不再迁移
    assert.deepEqual(resolvePortableDataDir('linux', {}, home), { dataDir: newDir })
    // 设了 DATA_DIR 不迁移
    assert.deepEqual(resolvePortableDataDir('linux', { DATA_DIR: join(home, 'x') }, home), { dataDir: join(home, 'x') })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
  // 改名失败（Windows 上目录被占用等）→ 继续用旧目录，不新建空目录
  const local = 'C:\\Users\\学生\\AppData\\Local'
  const seen: string[] = []
  const fs = {
    exists: (p: string) => p === win32.join(local, '复习台'),
    rename: (from: string, to: string) => {
      seen.push(`${from} -> ${to}`)
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    },
  }
  const r = resolvePortableDataDir('win32', { LOCALAPPDATA: local }, 'C:\\Users\\学生', fs)
  assert.deepEqual(r, { dataDir: win32.join(local, '复习台'), legacy: true })
  assert.equal(seen.length, 1)
  // 两个目录都没有 → 用新目录
  assert.deepEqual(
    resolvePortableDataDir('darwin', {}, '/Users/s', { exists: () => false, rename: () => assert.fail('不该改名') }),
    { dataDir: '/Users/s/Library/Application Support/Inklamp' },
  )
})

