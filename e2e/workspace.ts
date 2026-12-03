// 后端按源码位置查找 web/dist。复制本次后端到临时目录，不读取开发者的 .env。
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { requireDiskSpace } from '../scripts/runtime-download.ts'

export const root = resolve(import.meta.dirname, '..')
export function scratch(prefix: string) {
  const base = join(root, '.data')
  mkdirSync(base, { recursive: true })
  requireDiskSpace(base)
  return mkdtempSync(join(base, prefix))
}
export function stageSource(work: string) {
  const app = join(work, 'app')
  mkdirSync(join(app, 'web'), { recursive: true })
  for (const dir of ['server/src', 'server/assets', 'packaging']) cpSync(join(root, dir), join(app, dir), { recursive: true })
  symlinkSync(join(root, 'packages'), join(app, 'packages'), 'junction')
  // CI 复用刚构建的发行页面；本机从当前源码创建全新的一份。
  const dist = join(app, 'web/dist')
  if (process.env.E2E_WEB_DIST) {
    const built = resolve(process.env.E2E_WEB_DIST)
    if (!existsSync(join(built, 'index.html'))) throw new Error('指定的前端构建里找不到首页')
    cpSync(built, dist, { recursive: true })
  } else {
    execFileSync(process.execPath, [join(root, 'web/node_modules/vite/bin/vite.js'), 'build', '--configLoader', 'native', '--outDir', dist, '--emptyOutDir'],
      { cwd: join(root, 'web'), stdio: ['ignore', 'pipe', 'pipe'], timeout: 75_000 })
  }
  return app
}
