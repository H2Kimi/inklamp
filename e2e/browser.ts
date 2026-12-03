// 驱动是可选的本机工具，CI 单独提供它。学生安装包不需要浏览器测试依赖。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { httpFailure, safeMessage } from './host.ts'

/** Playwright 缓存里已经下好的 headless shell（`npx playwright install chromium-headless-shell`），有多个取最新的 */
function headlessShell(): string | undefined {
  const cache = join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright'))
  if (!existsSync(cache)) return undefined
  return readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse()
    .map(d => join(cache, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell')).find(p => existsSync(p))
}

export async function openBrowser(work: string) {
  const require = createRequire(import.meta.url)
  const directory = process.env.E2E_PLAYWRIGHT_DIR
  const unavailable = (reason: string) => {
    if (process.env.E2E_REQUIRE_BROWSER === '1') throw new Error(reason)
    return { reason }
  }
  let driver: string
  try { driver = require.resolve('playwright-core', { paths: directory ? [directory] : [import.meta.dirname] }) }
  catch { return unavailable('未找到 playwright-core，可设置 E2E_PLAYWRIGHT_DIR') }
  const { chromium } = require(driver)
  let executable = process.env.E2E_CHROMIUM
  if (!executable) {
    executable = (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, 'google-chrome')).find(p => existsSync(p))
    executable ??= headlessShell()
    executable ??= chromium.executablePath()
  }
  if (!executable || !existsSync(executable)) return unavailable('未找到可执行的 Chromium，可设置 E2E_CHROMIUM')
  // 浏览器配置、下载和缓存都属于本轮临时目录。
  const temp = join(work, 'browser-tmp')
  mkdirSync(temp)
  const oldTemp = process.env.TMPDIR
  process.env.TMPDIR = temp
  const browser = await chromium.launch({ executablePath: executable, headless: true, downloadsPath: temp,
    env: { ...process.env, TMPDIR: temp, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp }, args: ['--disable-breakpad'] }).finally(() => {
    if (oldTemp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = oldTemp
  })
  const errors: string[] = []
  const record = (value: string) => errors.push(safeMessage(value))
  const check = () => { if (errors.length) throw new Error('浏览器报错，' + errors.join('；')) }
  async function tab(phone = false) {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' })
    context.setDefaultTimeout(4500)
    let origin = ''
    await context.route(/^https?:/, (route: any) => {
      if (!phone && new URL(route.request().url()).origin === origin) return route.continue()
      record('页面尝试访问本次设备以外的地址')
      return route.abort()
    })
    if (phone) await context.setOffline(true)
    const page = await context.newPage()
    page.on('console', (msg: any) => { if (msg.type() === 'error') record(msg.text()) })
    page.on('pageerror', (error: Error) => record(error.message))
    page.on('response', (res: any) => {
      if (res.status() >= 400) record(`${new URL(res.url()).pathname} 返回 ${res.status()}`)
    })
    page.on('requestfailed', (req: any) => {
      const reason = req.failure()?.errorText ?? ''
      if (reason !== 'net::ERR_ABORTED' && ['document', 'script', 'stylesheet', 'font'].includes(req.resourceType())) {
        record(`${new URL(req.url()).pathname} 未加载（${reason}）`)
      }
    })
    let visits = 0
    const visible = async (text: string | RegExp) => {
      await page.locator('main').getByText(text, { exact: typeof text === 'string' }).first().waitFor()
      check()
    }
    const posted = async (path: string, action: () => Promise<unknown>) => {
      const [sent] = await Promise.all([
        page.waitForEvent('requestfinished', { predicate: (r: any) => new URL(r.url()).pathname === path && r.method() === 'POST', timeout: 12_000 }), action(),
      ])
      const res = await sent.response()
      assert.ok(res, '提交后浏览器没有收到结果')
      if (!res.ok()) throw httpFailure('POST ' + path, res.status(), await res.text())
      return res
    }
    return {
      page, visible, button: (name: string) => page.getByRole('button', { name, exact: true }),
      async submit(path: string, action: () => Promise<void>) {
        return (await posted(path, action)).json()
      },
      async stream(path: string, action: () => Promise<void>) {
        const res = await posted(path, action)
        assert.match(res.headers()['content-type'] ?? '', /text\/event-stream/, '老师应逐步发回回复')
        check()
      },
      async login(link: string) {
        origin = new URL(link).origin
        // 链接含一次性凭据，导航异常也只给出中文结果。
        try { await page.goto(link, { waitUntil: 'domcontentloaded' }) } catch { throw new Error('浏览器未能打开一次性登录链接') }
        assert.equal(new URL(page.url()).pathname, '/', '登录后应返回首页')
        check()
      },
      async visit(hash: string, expected: string | RegExp) {
        // 同一路由的资料刚经其他设备写入，新开页面从后端重读。
        await page.goto(origin + '/?visit=' + (++visits) + hash, { waitUntil: 'domcontentloaded' })
        await visible(expected)
      },
      async settle() { await page.waitForLoadState('networkidle', { timeout: 6000 }); check() },
      async describe() {
        const body = await page.locator('body').innerText({ timeout: 700 }).catch(() => '')
        return safeMessage(body.replace(/\s+/g, ' ').slice(-450))
      },
      close: () => context.close(),
    }
  }
  return { tab, check, close: () => browser.close(), version: browser.version() as string }
}
export type Browser = Extract<Awaited<ReturnType<typeof openBrowser>>, { tab: unknown }>
export type Tab = Awaited<ReturnType<Browser['tab']>>
