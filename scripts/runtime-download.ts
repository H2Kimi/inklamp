import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, statfsSync } from 'node:fs'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { NODE_VERSION } from '../packaging/product.ts'
import type { Target } from './package-files.ts'

export async function verifyRuntimeChecksum(file: string, checksums: string): Promise<void> {
  const name = basename(file)
  const entries = checksums.split(/\r?\n/)
    .map((line) => /^([a-fA-F0-9]{64})\s+\*?(\S+)$/.exec(line.trim()))
    .filter((entry) => entry?.[2] === name)
  if (entries.length !== 1) throw new Error(`SHA-256 清单里应有一条 ${name} 的校验记录。`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex') !== entries[0]![1].toLowerCase()) {
    throw new Error(`SHA-256 校验失败：${name}。请删除缓存文件 ${file} 后重新构建。`)
  }
}

async function cacheDownload(file: string, url: string): Promise<void> {
  if (existsSync(file)) return
  const directory = dirname(file)
  const partial = `${file}.${randomUUID()}.part`
  for (let attempt = 1; ; attempt++) {
    requireDiskSpace(directory)
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      await pipeline(response.body, watchDiskSpace(directory), createWriteStream(partial, { flags: 'wx' }))
      await rename(partial, file)
      return
    } catch (error) {
      requireDiskSpace(directory)
      if (attempt === 3) throw new Error(`下载 ${basename(file)} 失败。请检查网络和下载缓存目录后重试。`, { cause: error })
    } finally {
      await rm(partial, { force: true })
    }
    await delay(attempt * 300)
  }
}

export function requireDiskSpace(directory: string): void {
  const stat = statfsSync(directory)
  if (stat.bavail * stat.bsize < 300 * 1024 * 1024) throw new Error('可用磁盘空间不足 300 MiB，已停止下载和构建。')
}

export function watchDiskSpace(directory: string) {
  return async function* (source: AsyncIterable<Uint8Array>) {
    let bytes = 0
    for await (const chunk of source) {
      bytes += chunk.byteLength
      if (bytes >= 1024 * 1024) {
        requireDiskSpace(directory)
        bytes = 0
      }
      yield chunk
    }
  }
}

export async function downloadArchive(
  cache: string, base: string, archive: string, verification: { manifest?: string; sha256?: string } = {},
): Promise<string> {
  const file = join(cache, archive)
  await mkdir(cache, { recursive: true })
  if (!existsSync(file)) requireDiskSpace(cache)
  let checksums = `${verification.sha256}  ${archive}`
  if (!verification.sha256) {
    const name = verification.manifest ?? 'SHASUMS256.txt'
    const sum = join(cache, name)
    await cacheDownload(sum, `${base}/${name}`)
    checksums = await readFile(sum, 'utf8')
  }
  await cacheDownload(file, `${base}/${archive}`)
  await verifyRuntimeChecksum(file, checksums)
  return file
}

export function downloadRuntime(cacheRoot: string, target: Target): Promise<string> {
  const ext = target === 'win-x64' ? 'zip' : 'tar.xz'
  return downloadArchive(join(cacheRoot, `v${NODE_VERSION}`), `https://nodejs.org/dist/v${NODE_VERSION}`, `node-v${NODE_VERSION}-${target}.${ext}`)
}
