/**
 * 模型结果的文件缓存：同样的输入第二次不花钱。
 * 布局：<cacheDir>/<key 前 2 位>/<key>.json，写入先写临时文件再改名，避免并发读到半个文件。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import type { DetailedUsage } from './protocol.ts'

export interface CacheEntry {
  key: string
  step: string
  promptVersion: string
  model: string
  createdAt: string
  /** 通过校验的模型原始 JSON（命中缓存时会再跑一遍 validate） */
  raw: unknown
  usage: DetailedUsage
  /** 当时估算的花费（元） */
  costYuan: number
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

export class FileCache {
  dir: string
  constructor(dir: string) {
    this.dir = dir
  }

  pathFor(key: string): string {
    return join(this.dir, key.slice(0, 2), `${key}.json`)
  }

  async get(key: string): Promise<CacheEntry | null> {
    try {
      const txt = await readFile(this.pathFor(key), 'utf8')
      const e = JSON.parse(txt) as CacheEntry
      return e && e.key === key ? e : null
    } catch {
      return null
    }
  }

  async set(entry: CacheEntry): Promise<void> {
    const p = this.pathFor(entry.key)
    await mkdir(join(this.dir, entry.key.slice(0, 2)), { recursive: true })
    const tmp = `${p}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, JSON.stringify(entry), 'utf8')
    await rename(tmp, p)
  }
}
