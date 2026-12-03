import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ServerConfig } from '../config.ts'
import { ApiError } from '../errors.ts'
import type { OfflinePack } from './format.ts'

export const READER_FILE = /^inklamp-reader-[\w-]+\.js$/
let developmentReader: Promise<string> | undefined

/** 发行版直接取随桌面前端构建的阅读器。源码开发第一次导出时在内存里构建。 */
export async function readerScript(config: ServerConfig, asset?: string): Promise<string> {
  if (config.webDist) {
    const dir = join(config.webDist, 'assets')
    const files = existsSync(dir) ? await readdir(dir) : []
    const name = asset ?? files.find(f => READER_FILE.test(f))
    if (name && READER_FILE.test(name) && files.includes(name)) return readFile(join(dir, name), 'utf8')
    if (asset) throw new ApiError(409, '练习包工具刚更新，请重新打开电脑页面')
  }
  const builder = join(config.rootDir, 'web/offline/build.mjs')
  if (!existsSync(builder)) throw new ApiError(503, '缺少练习包工具，请重新安装灯下')
  developmentReader ??= import(pathToFileURL(builder).href).then(m => m.buildReader()).catch((e: unknown) => {
    developmentReader = undefined
    throw e
  })
  return developmentReader!
}

export function renderOfflineHtml(pack: OfflinePack, script: string): string {
  const data = JSON.stringify(pack).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  const js = script.replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n')
  const hash = createHash('sha256').update(js).digest('base64')
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>灯下 · 手机练习包</title></head>
<body><main id="reader"><p>请用手机浏览器打开这个文件，即可开始练习。</p></main>
<script type="application/json" id="pack">${data}</script><script>${js}</script></body></html>`
}
