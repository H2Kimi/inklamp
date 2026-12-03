import { PRODUCT_NAME } from '../product.ts'
import type { StartupFailure } from './protocol.ts'

export const DEFAULT_SIZE = { width: 1280, height: 800 }
export const MIN_SIZE = { width: 1024, height: 680 }

export interface Bounds { x: number; y: number; width: number; height: number }

export function restoreWindow(saved: Partial<Bounds> & { maximized?: boolean }, displays: readonly Bounds[]) {
  const { x, y, width, height } = saved
  if (x === undefined || y === undefined || width === undefined || height === undefined || ![x, y, width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0) {
    return { bounds: DEFAULT_SIZE, maximized: false }
  }
  const area = displays.find((display) =>
    x < display.x + display.width && x + width > display.x && y < display.y + display.height && y + height > display.y)
  if (!area) return { bounds: DEFAULT_SIZE, maximized: saved.maximized === true }
  const w = Math.max(MIN_SIZE.width, Math.min(width, area.width))
  const h = Math.max(MIN_SIZE.height, Math.min(height, area.height))
  return {
    bounds: {
      width: w,
      height: h,
      x: Math.max(area.x, Math.min(x, area.x + area.width - w)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - h)),
    },
    maximized: saved.maximized === true,
  }
}

export function navigation(url: string, localOrigin: string | undefined): 'internal' | 'external' | 'deny' {
  const target = URL.parse(url)
  if (!target || target.username || target.password || !['http:', 'https:'].includes(target.protocol)) return 'deny'
  return target.origin === localOrigin ? 'internal' : 'external'
}

const suggestions: Record<StartupFailure, string> = {
  busy: `请先关闭正在用同一份资料的 ${PRODUCT_NAME}，再重新打开。`,
  disk: '电脑的空间不够了。腾出一些空间，再重新打开。',
  storage: '没法读取或保存复习资料。请检查数据文件夹的权限，再重新打开。',
  migration: '没能载入以前的资料。请保留数据文件夹，再试试更新版本。',
  port: '没能在这台电脑上启动。请重启电脑后再打开。',
  frontend: '程序文件不全。请从项目发布页重新下载。',
  startup: '请关掉窗口，再打开一次。',
}

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => entities[char])

export function statusHtml(state: StartupFailure | 'opening' | 'crashed' | 'signed-out', logPath: string): string {
  const error = state !== 'opening' && state !== 'signed-out'
  const title = state === 'opening' ? `正在打开 ${PRODUCT_NAME}…`
    : state === 'signed-out' ? '已退出登录'
    : state === 'crashed' ? `${PRODUCT_NAME} 遇到问题，重新打开试试`
    : `${PRODUCT_NAME} 没能打开`
  const details = state === 'opening' || state === 'crashed' ? ''
    : state === 'signed-out' ? `重新打开 ${PRODUCT_NAME} 就能继续复习。`
    : suggestions[state]
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${PRODUCT_NAME}</title>
<style>
  :root { color-scheme: light dark; background: #fafafa; color: #18181b; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.65 system-ui, sans-serif; }
  main { box-sizing: border-box; width: min(100%, 540px); padding: 32px; }
  h1 { font-size: 25px; line-height: 1.35; margin: 0 0 10px; font-weight: 650; }
  p { margin: 0; color: #52525b; }
  dl { margin: 28px 0 0; padding-top: 16px; border-top: 1px solid #e4e4e7; font-size: 13px; }
  dt { font-weight: 600; }
  dd { margin: 3px 0 0; overflow-wrap: anywhere; color: #52525b; user-select: text; }
  @media (prefers-color-scheme: dark) {
    :root { background: #101010; color: #fafafa; }
    dl { border-color: #3f3f46; }
    p, dd { color: #a1a1aa; }
  }
</style>
<main>
<h1>${escapeHtml(title)}</h1>
${details ? `<p>${escapeHtml(details)}</p>` : ''}
${error ? `<dl><dt>日志位置</dt><dd>${escapeHtml(logPath)}</dd></dl>` : ''}
</main>
</html>`
}
