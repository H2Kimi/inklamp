/** 本地 Chromium 验收。截图和浏览器数据均写入自己的 .data 副本。 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { chromium } from 'playwright-core'

const launch = () => chromium.launch({ headless: true, ...(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}) })

const root = resolve(import.meta.dirname, '..')
const dataDir = resolve(process.env.DATA_DIR ?? '')
const cases = resolve(process.env.M1D_IMAGE_DIR ?? '')
assert.ok(dataDir.startsWith(join(root, '.data', 'm1d-')) && !dataDir.endsWith('m1d-base'))
assert.ok(cases.startsWith(join(root, '.data', 'm1d-')))
assert.ok(process.env.LLM_BUDGET_YUAN && Number(process.env.LLM_BUDGET_YUAN) >= 0 && Number(process.env.LLM_BUDGET_YUAN) <= 0.4)

const envFile = join(root, '.env')
const dotenv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}
const key = (process.env.DEEPSEEK_API_KEY || dotenv.DEEPSEEK_API_KEY || '').trim()
const redact = (s) => key ? s.replaceAll(key, '[已隐藏]') : s
const provider = process.env.DEEPSEEK_BASE_URL || dotenv.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'
assert.equal(new URL(provider).origin, 'https://api.deepseek.com')
const screens = join(dataDir, 'screens')
mkdirSync(screens, { recursive: true, mode: 0o700 })
const reservation = createServer().listen(0, '127.0.0.1')
await once(reservation, 'listening')
const port = reservation.address().port
await new Promise((done) => reservation.close(done))
const origin = `http://127.0.0.1:${port}`
const proc = spawn(process.execPath, ['server/src/main.ts'], {
  cwd: root,
  env: { ...process.env, DEEPSEEK_BASE_URL: provider, DATA_DIR: dataDir, PORT: String(port), PUBLIC_URL: origin, CONVERT_LEGACY: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let logs = ''
proc.stderr.on('data', (chunk) => { logs += redact(String(chunk)) })
const login = new Promise((done, fail) => {
  let buf = ''
  proc.stdout.on('data', (chunk) => {
    buf += String(chunk)
    const m = /http:\/\/127\.0\.0\.1:\d+\/login\?code=[A-Za-z0-9_-]+/.exec(buf)
    if (m) done(m[0])
  })
  proc.once('exit', () => fail(new Error('后端退出')))
  proc.once('error', fail)
})
delete process.env.DEEPSEEK_API_KEY
const browser = await launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 990 }, locale: 'zh-CN', reducedMotion: 'reduce' })
page.setDefaultTimeout(18000)
let pageErrors = 0
let consoleErrors = 0
page.on('pageerror', () => { pageErrors++ })
page.on('console', (m) => { if (m.type() === 'error') consoleErrors++ })

const snap = (name) => page.screenshot({ path: join(screens, name + '.png'), animations: 'disabled' })
const get = async (path) => {
  const res = await page.request.get(origin + path)
  assert.ok(res.ok(), `接口状态 ${res.status()}`)
  return res.json()
}
const fingerprint = (b) => createHash('sha256').update(b).digest('hex')
const sourceWithName = (name) => page.getByRole('button', { name, exact: true })
const statePath = join(dataDir, 'browser-course.json')
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {}
const phoneName = '模拟手机卷'
const scanName = '扫描卷.pdf'
const phonePath = (n) => join(cases, `paper-1-${n}-phone-a.jpg`)
const scanPath = join(cases, 'paper-2-scan.pdf')
const saveState = () => writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 })
let failure = false

try {
  await page.goto(await login)
  await page.goto(origin + (state.courseId ? `/#/new?course=${state.courseId}` : '/#/new'))
  await page.getByRole('heading', { name: '新建课程' }).waitFor()
  if (!state.courseId) {
    await page.getByRole('textbox', { name: '课程名' }).fill('线性代数识别验收')
    await page.getByText('还不知道，先按两周后排').click()
    await page.getByText('0 基础', { exact: true }).click()
    const picker = page.locator('input[type=file]').first()
    await picker.setInputFiles([phonePath(2), phonePath(1), phonePath(3)])
    const order = page.getByRole('dialog', { name: '合并照片' })
    await order.getByRole('button', { name: '第 2 页上移' }).click()
    await order.getByRole('textbox', { name: '资料名' }).fill(phoneName)
    await snap('01-照片顺序')
    await order.getByRole('button', { name: '合并上传' }).click()
    await sourceWithName(phoneName).waitFor()
    state.courseId = new URL(page.url()).hash.match(/course=([^&]+)/)?.[1]
    assert.ok(state.courseId)
    saveState()
  }
  const C = `/api/courses/${state.courseId}`
  assert.equal((await get(C)).course.base, 'zero')
  let sources = (await get(C + '/sources')).sources
  if (!sources.some((s) => s.fileName === scanName)) {
    await page.locator('input[type=file]').first().setInputFiles({ name: scanName, mimeType: 'application/pdf', buffer: readFileSync(scanPath) })
    await sourceWithName(scanName).waitFor()
    sources = (await get(C + '/sources')).sources
  }
  assert.equal(sources.length, 2)
  for (const name of [phoneName, scanName]) {
    const source = sources.find((s) => s.fileName === name)
    assert.equal(source.pageCount, 3)
    const phone = name === phoneName
    state[phone ? 'phoneId' : 'scanId'] = source.id
    saveState()
    const path = `${C}/sources/${source.id}`
    if (phone) {
      for (const p of [1, 2, 3]) {
        const raw = await page.request.get(`${origin}${path}/vision/original?page=${p}`)
        assert.equal(fingerprint(await raw.body()), fingerprint(readFileSync(phonePath(p))))
      }
    }
    if (source.visionRecognized === 3) continue
    await sourceWithName(name).click()
    await page.getByRole('button', { name: '识别', exact: true }).click()
    const quote = page.getByRole('dialog', { name: '识别报价' })
    const price = quote.getByText(/这 3 页预计 ¥/)
    await price.waitFor({ timeout: 30000 })
    if (phone) {
      // 报价与改选项都不产生模型调用。
      assert.equal((await get(`/api/llm/usage?courseId=${state.courseId}`)).calls, 0)
      const quoteResponse = page.waitForResponse((r) => r.url().includes('/vision/quote?double=1') && r.ok())
      await quote.getByRole('checkbox', { name: '公式页识别两次' }).check()
      await quoteResponse
      await price.waitFor()
    }
    await snap(phone ? '02-照片报价' : '05-扫描卷报价')
    const start = page.waitForResponse((r) => r.url().endsWith('/vision/start') && r.request().method() === 'POST')
    await quote.getByRole('button', { name: '开始识别' }).click()
    assert.equal((await start).status(), 202)
    await page.getByRole('progressbar', { name: '识别进度' }).waitFor()
    if (phone) await snap('03-识别进度')
    await page.getByRole('button', { name: '核对第 3 页' }).waitFor({ timeout: 90000 })
    const { pages } = await get(path)
    assert.ok(pages.every((p) => p.vision?.recognized && p.vision.hasImage && p.text.includes('$')))
    console.log(phone ? '照片识别完成' : '扫描卷识别完成', pages.length)
  }

  const phoneSource = `${C}/sources/${state.phoneId}`
  await sourceWithName(phoneName).click()
  const first = (await get(phoneSource)).pages[0]
  if (!first.vision.confirmed) {
    await page.getByRole('button', { name: '核对第 1 页' }).click()
    const review = page.getByRole('dialog', { name: /模拟手机卷/ })
    await review.getByRole('img', { name: '第 1 页页面图' }).waitFor()
    await review.getByRole('link', { name: '下载原件' }).waitFor()
    assert.ok(await review.locator('.katex').count())
    await review.getByRole('button', { name: '放大页面图' }).click()
    await review.getByText('125%', { exact: true }).waitFor()
    await review.getByRole('button', { name: '缩小页面图' }).click()
    if (await review.getByRole('button', { name: '核对第 1 处' }).count()) {
      await review.getByRole('button', { name: '核对第 1 处' }).click()
      await review.getByRole('button', { name: '手动修改' }).waitFor()
    }
    await snap('04-并排核对')
    await review.getByRole('button', { name: '编辑源码' }).click()
    const box = review.getByRole('textbox', { name: '识别源码' })
    const original = await box.inputValue()
    // 修改一处大题标题的 Markdown 层级，卷面文字和分值不变。
    const edited = original.replace(/^(?:#+ )?([一二三四五六七八九十]+[、．.][^\n]+)$/m, (line, title) => (line.startsWith('### ') ? '## ' : '### ') + title)
    assert.notEqual(edited, original, '校验用的大题标题应存在')
    await box.fill(edited)
    await snap('06-源码修改')
    const saved = page.waitForResponse((r) => r.url().endsWith('/vision/review/1') && r.request().method() === 'PATCH')
    await review.getByRole('button', { name: '这一页没问题' }).click()
    assert.equal((await saved).status(), 200)
    const updated = (await get(phoneSource)).pages[0]
    assert.equal(updated.text, edited)
    assert.equal(updated.vision.baseText, original)
    assert.equal(updated.vision.confirmed, true)
    await page.keyboard.press('Escape')
    await review.waitFor({ state: 'hidden' })
    await page.getByText('已确认', { exact: true }).waitFor()
    await snap('07-页状态')
  }

  if (!(await get(C + '/papers')).papers.length) {
    await page.getByRole('button', { name: '开始分析', exact: true }).click()
    await page.waitForURL(/\/points/, { timeout: 95000 })
  } else await page.goto(`${origin}/#/c/${state.courseId}/points`)
  const points = await get(C + '/points')
  assert.equal(points.papersTotal, 2)
  assert.equal(points.questionsTotal, 33)
  assert.equal(points.unassignedQuestions, 0)
  const flagged = points.points.find((p) => p.tier !== 'none' && p.questions.some((q) => q.unreviewed))
  assert.ok(flagged)
  const point = page.getByText(flagged.name, { exact: true }).first()
  await point.click()
  if (!await page.getByRole('dialog').isVisible()) {
    await page.getByRole('row').filter({ has: point }).press('Enter')
  }
  const marks = page.getByText('未核对', { exact: true })
  await page.getByRole('dialog').getByText('未核对', { exact: true }).first().waitFor()
  await snap('08-考点未核对')
  await page.goto(`${origin}/#/c/${state.courseId}/learn?point=${flagged.id}&mode=teach`)
  await marks.first().waitFor()
  await snap('09-练习未核对')
  await page.goto(`${origin}/#/c/${state.courseId}/learn?point=${flagged.id}&mode=practice`)
  await marks.first().waitFor()
  await snap('10-作答未核对')
  assert.equal(pageErrors, 0)
  assert.equal(consoleErrors, 0)
  state.done = true
  state.questions = points.questionsTotal
  state.unreviewed = points.points.flatMap((p) => p.questions).filter((q) => q.unreviewed).length
  state.pointCount = points.points.length
  state.pageErrors = pageErrors
  state.consoleErrors = consoleErrors
  saveState()
  console.log('验收通过', { 题数: state.questions, 考点: state.pointCount, 未核对: state.unreviewed, 页面错误: pageErrors, 控制台错误: consoleErrors })
} catch (error) {
  failure = true
  await snap('验收中断').catch(() => {})
  const message = redact(String(error.stack ?? error))
  writeFileSync(join(dataDir, 'browser-error.log'), message, { mode: 0o600 })
  console.log('浏览器验收中断，详见数据目录的日志和截图')
} finally {
  await browser.close()
  proc.kill('SIGTERM')
  if (proc.exitCode === null) await once(proc, 'exit')
  if (logs) writeFileSync(join(dataDir, 'server-error.log'), logs, { mode: 0o600 })
}
if (failure) process.exitCode = 1
