/**
 * 测试工具（不是测试文件）：临时数据目录、带 cookie / Host / Origin 的请求客户端、按步骤应答的假模型。
 * 假模型不花钱：提取时按题号行切题，归并时按关键词归类，并且真的跑一遍 validate。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LlmClient, LlmJsonRequest } from '@exam/core'
import { type AppHandle, createApp } from './app.ts'
import { type ServerConfig, type ServerLimits, resolveConfig } from './config.ts'
import { issueLoginCode } from './login.ts'

export const PORT = 3170
export const BASE = `http://127.0.0.1:${PORT}`
export const ORIGIN = BASE

export function tmpDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'ecw-server-test-'))
}

export interface TestConfigOptions {
  dataDir?: string
  webDist?: string | null
  limits?: Partial<ServerLimits>
  mergeBatch?: number
  convertLegacy?: boolean
  extraOrigins?: string[]
  /** 课堂后台预取（找片段、预取下一节），默认关：打开时记得 setBiliClient 换成假 B 站 */
  clipPrefetch?: boolean
  /** 分析任务最后一步排课程表，默认关 */
  autoSyllabus?: boolean
}

export function testConfig(o: TestConfigOptions = {}): ServerConfig {
  const base = resolveConfig({}, { dataDir: o.dataDir ?? tmpDataDir(), port: PORT, webDist: o.webDist ?? null, extraOrigins: o.extraOrigins ?? [] })
  return {
    ...base,
    limits: { ...base.limits, ...(o.limits ?? {}) },
    mergeBatch: o.mergeBatch ?? base.mergeBatch,
    convertLegacy: o.convertLegacy ?? false,
    clipPrefetch: o.clipPrefetch ?? false,
    autoSyllabus: o.autoSyllabus ?? false,
  }
}

/* ============================== 请求客户端 ============================== */

/** 测试里 res.json() 直接当 any 用 */
export type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> }

type Body = RequestInit['body']

export interface ReqOptions {
  json?: unknown
  form?: FormData
  body?: Body
  headers?: Record<string, string>
  /** 不带 cookie */
  noCookie?: boolean
  /** 覆盖 Origin；null = 不带 */
  origin?: string | null
  /** 覆盖 Host */
  host?: string
}

export class TestClient {
  handle: AppHandle
  cookie = ''

  constructor(handle: AppHandle) {
    this.handle = handle
  }

  /** 像浏览器一样打开一次性登录链接，拿到会话 cookie */
  async init(): Promise<this> {
    const { code } = issueLoginCode(this.handle.ctx.db, this.handle.ctx.now())
    const res = await this.handle.app.request(`${BASE}/login?code=${code}`, { headers: { host: `127.0.0.1:${PORT}` } })
    const set = res.headers.get('set-cookie') ?? ''
    const m = /ecw_token=([^;]+)/.exec(set)
    if (res.status !== 302 || !m) throw new Error(`登录链接没有下发会话 cookie：${res.status}`)
    this.cookie = `ecw_token=${m[1]}`
    return this
  }

  async req(method: string, path: string, o: ReqOptions = {}): Promise<TestResponse> {
    const headers: Record<string, string> = { host: o.host ?? `127.0.0.1:${PORT}`, ...(o.headers ?? {}) }
    if (!o.noCookie && this.cookie) headers.cookie = this.cookie
    const origin = o.origin === undefined ? (method === 'GET' || method === 'HEAD' ? null : ORIGIN) : o.origin
    if (origin) headers.origin = origin
    let body: Body = o.body
    if (o.json !== undefined) {
      body = JSON.stringify(o.json)
      headers['content-type'] = 'application/json'
    } else if (o.form) body = o.form
    return this.handle.app.request(`${BASE}${path}`, { method, headers, body })
  }

  get(path: string, o?: ReqOptions) {
    return this.req('GET', path, o)
  }
  post(path: string, json?: unknown, o: ReqOptions = {}) {
    return this.req('POST', path, json === undefined ? o : { ...o, json })
  }
  patch(path: string, json: unknown, o: ReqOptions = {}) {
    return this.req('PATCH', path, { ...o, json })
  }
  del(path: string, o?: ReqOptions) {
    return this.req('DELETE', path, o)
  }

  /** 请求并断言状态码，返回 JSON */
  async json<T = any>(method: string, path: string, status: number, o: ReqOptions = {}): Promise<T> {
    const res = await this.req(method, path, o)
    const text = await res.text()
    if (res.status !== status) throw new Error(`${method} ${path} 期望 ${status}，实际 ${res.status}：${text.slice(0, 500)}`)
    return (text ? JSON.parse(text) : null) as T
  }

  async upload(courseId: string, files: { name: string; data: string | Uint8Array }[], role?: string): Promise<TestResponse> {
    const form = new FormData()
    for (const f of files) {
      const bytes = typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data
      form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), f.name)
    }
    if (role) form.append('role', role)
    return this.req('POST', `/api/courses/${courseId}/sources`, { form })
  }

  async createCourse(name = '线性代数', extra: Record<string, unknown> = {}): Promise<any> {
    const r = await this.json('POST', '/api/courses', 201, { json: { name, base: 'zero', ...extra } })
    return r.course
  }

  /** 等后台任务全部结束，返回任务 */
  async waitJob(jobId: string): Promise<any> {
    await this.handle.ctx.jobs.idle()
    return (await this.json('GET', `/api/jobs/${jobId}`, 200)).job
  }
}

export interface Setup {
  handle: AppHandle
  client: TestClient
  llm: FakeLlm
  dataDir: string
  cleanup: () => Promise<void>
}

export async function setup(o: TestConfigOptions & { llm?: FakeLlm | null; now?: () => Date } = {}): Promise<Setup> {
  const config = testConfig(o)
  const llm = o.llm === undefined ? new FakeLlm() : o.llm
  const handle = createApp({ config, llm: llm ?? null, ...(o.now ? { now: o.now } : {}) })
  const client = await new TestClient(handle).init()
  return {
    handle,
    client,
    llm: llm ?? new FakeLlm(),
    dataDir: config.dataDir,
    cleanup: async () => {
      await handle.ctx.jobs.idle()
      handle.close()
      if (!o.dataDir) rmSync(config.dataDir, { recursive: true, force: true })
    },
  }
}

/* ============================== 假模型 ============================== */

export const KEYWORDS: [RegExp, string][] = [
  [/行列式/, '行列式的计算'],
  [/矩阵方程/, '矩阵方程'],
  [/无关组/, '向量组的极大无关组'],
  [/特征值/, '特征值与特征向量'],
]

export function pointNameFor(stem: string): string {
  for (const [re, name] of KEYWORDS) if (re.test(stem)) return name
  return '其他'
}

/** 从提取提示词里取出试卷文字，按「一、」切大题、按「1.」切题 */
export function fakeExtract(user: string): unknown {
  const m = /===== 试卷文字开始 =====\n([\s\S]*?)\n===== 试卷文字结束 =====/.exec(user)
  const text = m ? m[1] : user
  const sections: any[] = []
  let cur: any = null
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^#+\s*/, '').trim()
    if (!line) continue
    const sec = /^([一二三四五六七八九十]+)、(.+)$/.exec(line)
    if (sec) {
      const per = /每(?:小)?题\s*(\d+)\s*分/.exec(line)
      const total = /共\s*(\d+)\s*分/.exec(line)
      cur = {
        title: line.replace(/（.*$/, ''),
        note: '',
        displayType: sec[2].replace(/（.*$/, ''),
        perScore: per ? Number(per[1]) : null,
        sectionTotal: total ? Number(total[1]) : null,
        questions: [],
      }
      sections.push(cur)
      continue
    }
    const q = /^\d+[.．、]\s*(.+)$/.exec(line)
    if (q && cur) cur.questions.push({ score: null, response: 'math_steps', stimulus: 'none', stem: q[1] })
  }
  const year = /(\d{4})-(\d{4})学年/.exec(text)
  return { header: {}, ...(year ? { year: `${year[1]}-${year[2]}` } : {}), kind: 'final', sections }
}

/** 按关键词归类；已有考点同名就挂过去 */
export function fakeMerge(user: string): unknown {
  const existing = new Map<string, string>()
  const questions: { ref: string; stem: string }[] = []
  for (const line of user.split('\n')) {
    const e = /^(E\d+) (.+?)(（又称|\s已有|，例题|$)/.exec(line)
    if (e) existing.set(e[2].trim(), e[1])
    const q = /^(q\d+) \[[^\]]*\] (.*)$/.exec(line)
    if (q) questions.push({ ref: q[1], stem: q[2] })
  }
  const newRefs = new Map<string, string>()
  const assign: Record<string, string> = {}
  for (const q of questions) {
    const name = pointNameFor(q.stem)
    const e = existing.get(name)
    if (e) {
      assign[q.ref] = e
      continue
    }
    if (!newRefs.has(name)) newRefs.set(name, `N${newRefs.size + 1}`)
    assign[q.ref] = newRefs.get(name)!
  }
  // 划重点：「必考：关键词」「不考：关键词」→ 给对应考点（已有或新建）打标记
  const outline: Record<string, 'must' | 'exclude'> = {}
  const ol = /## 划重点资料\n([\s\S]*)$/.exec(user)?.[1] ?? ''
  for (const m of ol.matchAll(/(必考|不考)：(\S+)/g)) {
    const name = pointNameFor(m[2])
    const ref = existing.get(name) ?? newRefs.get(name)
    if (ref) outline[ref] = m[1] === '必考' ? 'must' : 'exclude'
  }
  return {
    newPoints: [...newRefs].map(([name, ref]) => ({ ref, name, aliases: [] })),
    assign,
    outline,
  }
}

export class FakeLlm implements LlmClient {
  calls: { step: string; user: string }[] = []
  /** 每次调用前执行；可以抛错（模拟失败）或返回一个 Promise（卡住） */
  before: ((req: LlmJsonRequest<unknown>, n: number) => void | Promise<void>) | null = null

  async chatJson<T>(req: LlmJsonRequest<T>) {
    const user = typeof req.user === 'string' ? req.user : req.user.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
    this.calls.push({ step: req.step, user })
    if (this.before) await this.before(req as LlmJsonRequest<unknown>, this.calls.length)
    const raw = req.step.startsWith('extract_paper') ? fakeExtract(user) : fakeMerge(user)
    return {
      data: req.validate(raw),
      usage: { promptTokens: Math.ceil(user.length / 2), completionTokens: 100, model: 'fake' },
      cached: false,
      costYuan: 0.001,
    }
  }

  stepsCalled(prefix: string): number {
    return this.calls.filter((c) => c.step.startsWith(prefix)).length
  }
}

/* ============================== 测试资料 ============================== */

export const PAPER_A = `某某大学 2022-2023学年第一学期 线性代数 期末考试 A卷
一、计算题（每题10分，共30分）
1. 计算四阶行列式 D 的值，其中 D 的第一行为 1,2,3,4。
2. 解矩阵方程 AX = B + X，其中 A 为三阶方阵。
3. 求向量组 α1, α2, α3 的极大无关组，并把其余向量用它表示。
二、证明题（共10分）
1. 证明：若 A 可逆，则 A 的特征值都不为零。
`

export const PAPER_B = `某某大学 2023-2024学年第一学期 线性代数 期末考试 A卷
一、计算题（每题10分，共30分）
1. 计算三阶行列式 D 的值，其中 D 的第一行为 2,0,1。
2. 解矩阵方程 AX = B + 2X，其中 A 为三阶方阵。
3. 求矩阵 A 的特征值与特征向量。
`

export const PAPER_C = `某某大学 2024-2025学年第一学期 线性代数 期末考试 B卷
一、计算题（每题10分，共20分）
1. 计算行列式 D 中第三行各元素代数余子式的组合。
2. 求向量组 β1, β2, β3, β4 的秩和一个极大无关组。
`

/** 上传两套卷并跑完分析，返回课程和任务 */
export async function analyzedCourse(client: TestClient, papers: [string, string][] = [['2022-2023期末A卷.txt', PAPER_A], ['2023-2024期末A卷.txt', PAPER_B]]) {
  const course = await client.createCourse()
  for (const [name, data] of papers) {
    const r = await client.upload(course.id, [{ name, data }], 'past_paper')
    if (r.status !== 201) throw new Error(`上传失败：${r.status} ${await r.text()}`)
  }
  const { job } = await client.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: {} })
  const done = await client.waitJob(job.id)
  if (done.status !== 'done') throw new Error(`分析没完成：${JSON.stringify(done)}`)
  return { course, job: done }
}
