/** 单文件格式只存原始字节。目录先给出每项长度，读取时逐块计数并校验整份文件。 */
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { PACKAGE_VERSION } from '../../../packaging/product.ts'
import { ApiError } from '../errors.ts'
import { MIGRATIONS } from '../db.ts'

export const MAX_BYTES = 1024 ** 3
export const MAX_ENTRIES = 32_768
const MAX_HEADER = 4 * 1024 ** 2
const CHUNK = 256 * 1024
const MAGIC = Buffer.from('Inklamp Backup\n')
export const ROOTS = ['files', 'cache/llm'] as const
const entry = z.strictObject({ path: z.string().min(1).max(512), size: z.number().int().nonnegative().max(MAX_BYTES) })
const manifest = z.strictObject({
  version: z.number().int(), appVersion: z.string().min(1).max(64), migration: z.number().int().positive(), courseCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(), entries: z.array(entry).min(1).max(MAX_ENTRIES), checksum: z.string().regex(/^[a-f0-9]{64}$/),
})
type Entry = z.infer<typeof entry>
export type Header = z.infer<typeof manifest>
export type Summary = Pick<Header, 'version' | 'appVersion' | 'migration' | 'courseCount' | 'createdAt' | 'checksum'>
export const invalid = () => new ApiError(400, '这份备份不完整或已损坏，请重新选择文件。')
export const tooLarge = () => new ApiError(413, '备份太大，最多支持 1 GB。')
export const newer = () => new ApiError(409, '这份备份来自更新的 Inklamp，请先更新软件再恢复。')

function allowedPath(path: string) {
  if (path === 'app.db') return true
  if (!ROOTS.some(root => path.startsWith(root + '/')) || path.length > 512) return false
  const parts = path.split('/')
  // 同时按 Windows 和 Unix 的文件名规则检查，避免换电脑时产生别名、盘符或设备路径。
  return parts.length <= 16 && parts.every(part => part.length > 0 && part.length <= 128 && part === part.normalize('NFC')
    && !/[. ]$|[<>:"\\|?*\p{Cc}]/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
}

function validateEntries(entries: Entry[]) {
  if (entries.length > MAX_ENTRIES) throw new ApiError(413, '备份里的文件太多了。')
  const files = new Set<string>()
  const dirs = new Map<string, string>()
  let bytes = 0
  for (const { path, size } of entries) {
    if (!allowedPath(path)) throw new ApiError(400, '备份里有不能恢复的文件路径。')
    const key = path.toLowerCase()
    if (files.has(key) || dirs.has(key)) throw invalid()
    files.add(key)
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const dir = path.slice(0, i)
      const folded = dir.toLowerCase()
      if (files.has(folded) || (dirs.has(folded) && dirs.get(folded) !== dir)) throw invalid()
      dirs.set(folded, dir)
    }
    if (files.size + dirs.size > MAX_ENTRIES) throw new ApiError(413, '备份里的文件和文件夹太多了。')
    bytes += size
    if (bytes > MAX_BYTES) throw tooLarge()
  }
  if (!files.has('app.db')) throw invalid()
  return bytes
}

export function checkDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new ApiError(400, '数据文件夹无法安全读取，请检查文件夹的位置。')
  return !!stat
}

function listEntries(dataDir: string, snapshot: string) {
  const entries = [{ path: 'app.db', size: lstatSync(snapshot).size }]
  function walk(dir: string) {
    for (const item of readdirSync(join(dataDir, dir), { withFileTypes: true })) {
      const path = dir + '/' + item.name
      if (!allowedPath(path)) throw new ApiError(400, '资料里有无法在其他电脑上使用的文件名。')
      if (item.isDirectory()) walk(path)
      else if (!item.isFile()) throw new ApiError(400, '资料文件夹含有特殊文件，无法备份。')
      else if (!(dir.startsWith('cache/') && item.name.endsWith('.tmp'))) {
        entries.push({ path, size: lstatSync(join(dataDir, path)).size })
        if (entries.length > MAX_ENTRIES) throw new ApiError(413, '备份里的文件太多了。')
      }
    }
  }
  checkDirectory(join(dataDir, 'cache'))
  for (const root of ROOTS) if (checkDirectory(join(dataDir, root))) walk(root)
  return entries
}

function writeAll(fd: number, bytes: Uint8Array, position?: number) {
  let offset = 0
  while (offset < bytes.length) {
    const n = writeSync(fd, bytes, offset, bytes.length - offset, position === undefined ? null : position + offset)
    if (n === 0) throw new Error('未能写入备份')
    offset += n
  }
}

function headerHash(header: Header) {
  // 空校验字段及其余头字段也参与计算，预览里的时间和课程数受到同一校验保护。
  return createHash('sha256').update(JSON.stringify({ ...header, checksum: '' }))
}

export function writeArchive(output: string, snapshot: string, dataDir: string, info: Pick<Summary, 'migration' | 'courseCount' | 'createdAt'>): Summary {
  const entries = listEntries(dataDir, snapshot)
  const header: Header = { version: 1, appVersion: PACKAGE_VERSION, migration: info.migration, courseCount: info.courseCount,
    createdAt: info.createdAt, entries, checksum: '0'.repeat(64) }
  const encoded = Buffer.from(JSON.stringify(header))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(encoded.length)
  if (encoded.length > MAX_HEADER || MAGIC.length + 4 + encoded.length + validateEntries(entries) > MAX_BYTES) throw tooLarge()
  const hash = headerHash(header)
  const block = Buffer.allocUnsafe(CHUNK)
  const fd = openSync(output, 'wx', 0o600)
  try {
    writeAll(fd, MAGIC)
    writeAll(fd, length)
    writeAll(fd, encoded)
    for (const item of entries) {
      const src = openSync(item.path === 'app.db' ? snapshot : join(dataDir, item.path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const stat = fstatSync(src)
        if (!stat.isFile() || stat.size !== item.size) throw invalid()
        let remaining = item.size
        while (remaining > 0) {
          const n = readSync(src, block, 0, Math.min(remaining, CHUNK), null)
          if (!n) throw invalid()
          const bytes = block.subarray(0, n)
          writeAll(fd, bytes)
          hash.update(bytes)
          remaining -= n
        }
      } finally { closeSync(src) }
    }
    header.checksum = hash.digest('hex')
    writeAll(fd, Buffer.from(JSON.stringify(header)), MAGIC.length + 4)
  } finally { closeSync(fd) }
  return { version: 1, appVersion: PACKAGE_VERSION, ...info, checksum: header.checksum }
}

function readHeader(bytes: Buffer): Header {
  let raw: unknown
  try { raw = JSON.parse(bytes.toString('utf8')) } catch { throw invalid() }
  if (raw && typeof raw === 'object' && 'version' in raw && typeof raw.version === 'number' && raw.version > 1) throw newer()
  if (raw && typeof raw === 'object' && 'entries' in raw && Array.isArray(raw.entries) && raw.entries.length > MAX_ENTRIES) {
    throw new ApiError(413, '备份里的文件太多了。')
  }
  const result = manifest.safeParse(raw)
  if (!result.success || result.data.version !== 1) throw invalid()
  if (result.data.migration > MIGRATIONS.length) throw newer()
  return result.data
}

/** 直接分块写入本次新建的私有目录，始终按实际读取量检查，包括没有声明长度的上传。 */
export async function unpackArchive(body: ReadableStream<Uint8Array>, dir: string, declared?: number): Promise<Header> {
  const reader = body.getReader()
  let pending: Uint8Array = Buffer.alloc(0)
  let received = 0
  let finished = false
  async function refill() {
    while (!pending.length) {
      const { value, done } = await reader.read()
      if (done) return false
      received += value.length
      if (received > MAX_BYTES) throw tooLarge()
      pending = value
    }
    return true
  }
  async function take(length: number, consume: (bytes: Uint8Array) => void) {
    while (length > 0) {
      if (!await refill()) throw invalid()
      const n = Math.min(length, pending.length)
      consume(pending.subarray(0, n))
      pending = pending.subarray(n)
      length -= n
    }
  }
  async function exact(n: number) {
    const buffer = Buffer.allocUnsafe(n)
    let offset = 0
    await take(n, bytes => { buffer.set(bytes, offset); offset += bytes.length })
    return buffer
  }
  try {
    if (!(await exact(MAGIC.length)).equals(MAGIC)) throw new ApiError(400, '请选择 Inklamp 的完整备份文件（.inklamp-backup）。')
    const size = (await exact(4)).readUInt32BE()
    if (!size || size > MAX_HEADER) throw invalid()
    const header = readHeader(await exact(size))
    const total = MAGIC.length + 4 + size + validateEntries(header.entries)
    if (total > MAX_BYTES) throw tooLarge()
    if (declared !== undefined && total !== declared) throw invalid()
    const hash = headerHash(header)
    for (const { path, size: bytes } of header.entries) {
      const file = join(dir, path)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const fd = openSync(file, 'wx', 0o600)
      try { await take(bytes, block => { writeAll(fd, block); hash.update(block) }) }
      finally { closeSync(fd) }
    }
    if (await refill() || hash.digest('hex') !== header.checksum) throw invalid()
    finished = true
    for (const root of ROOTS) mkdirSync(join(dir, root), { recursive: true, mode: 0o700 })
    return header
  } finally {
    if (!finished) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
