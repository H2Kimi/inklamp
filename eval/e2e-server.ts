/**
 * M0 端到端验收：真实启动后端（随机空闲端口、只监听 127.0.0.1、真实模型 Key），走 HTTP 接口：
 *   课程 A：一次上传 3 份真题 docx（past_paper）→ 分析 → 取考点 → 和金标准比提取与分组一致率
 *   课程 B：先上传前两份 → 分析 → 再上传第三份 → 分析，看旧考点 id/名字、旧题归属是否保持；
 *           同一份卷子换了课程（文件名也可以不同）时提取应命中缓存
 * 运行：node eval/e2e-server.ts [--fresh]
 *   数据目录 .data/e2e-m0（不进仓库）；每次清掉库和原件，默认保留模型缓存（--fresh 连缓存一起清，重新花钱）
 * 花费：调用前后 GET /user/balance 的差额；超过 ¥1 立刻停。Key 只从 .env 读，不打印。
 * 输出：指标 JSON 写到 .data/eval/e2e-m0.json，控制台打印摘要（不含题干）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { normalizeStem, stripSectionNo } from '../packages/core/src/extract/index.ts'
import type { FixturePaper } from './render.ts'
import { comparePartitions, greedyMatch, mean, type PairStats } from './metrics.ts'

const ROOT = new URL('..', import.meta.url).pathname
const LIMIT_YUAN = 1
const FRESH = process.argv.includes('--fresh')
const DATA_DIR = join(ROOT, '.data', 'e2e-m0')
const DOCX_DIR = join(ROOT, 'fixtures/private/linear-algebra/docx')

process.loadEnvFile(join(ROOT, '.env'))
const BASE_URL = (process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com').replace(/\/+$/, '')
const API_KEY = process.env.DEEPSEEK_API_KEY ?? ''
if (!API_KEY) throw new Error('.env 里缺 DEEPSEEK_API_KEY')

async function balanceYuan(): Promise<number> {
  const r = await fetch(`${BASE_URL}/user/balance`, { headers: { Authorization: `Bearer ${API_KEY}` } })
  if (!r.ok) throw new Error(`查余额失败：HTTP ${r.status}`)
  const j = (await r.json()) as { balance_infos?: { currency: string; total_balance: string }[] }
  const cny = j.balance_infos?.find((b) => b.currency === 'CNY') ?? j.balance_infos?.[0]
  if (!cny) throw new Error('余额接口没有返回 balance_infos')
  return Number(cny.total_balance)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

/* ------------------------------ 金标准 ------------------------------ */

const fixture = JSON.parse(readFileSync(join(ROOT, 'fixtures/private/linear-algebra/papers.json'), 'utf8')) as { papers: FixturePaper[] }
const goldPoints = JSON.parse(readFileSync(join(ROOT, 'fixtures/private/linear-algebra/gold-points.json'), 'utf8')) as {
  gold: Record<string, Record<string, string[]>>
}
interface GoldQ {
  key: string
  file: string
  head: string
  no: number
  score: number
  text: string
  stem: string
  label: string
}
const gold: GoldQ[] = fixture.papers.flatMap((p) =>
  p.sections.flatMap((sec) =>
    sec.questions.map((q, i) => ({
      key: `${p.id}#${sec.head}#${q.no}`,
      file: p.file,
      head: sec.head,
      no: q.no,
      score: q.score,
      stem: q.stem,
      text: q.stem + (q.options ? '|' + q.options.join('|') : ''),
      label: goldPoints.gold[p.id][sec.head][i],
    })),
  ),
)

/* ------------------------------ 启动后端 ------------------------------ */

rmSync(join(DATA_DIR, 'app.db'), { force: true })
for (const f of ['app.db-wal', 'app.db-shm']) rmSync(join(DATA_DIR, f), { force: true })
rmSync(join(DATA_DIR, 'files'), { recursive: true, force: true })
rmSync(join(DATA_DIR, 'tmp'), { recursive: true, force: true })
if (FRESH) rmSync(join(DATA_DIR, 'cache'), { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })

const PORT = await freePort()
const ORIGIN = `http://127.0.0.1:${PORT}`
const balanceBefore = await balanceYuan()
const t0 = Date.now()
const child = spawn(process.execPath, [join(ROOT, 'server/src/main.ts')], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR, LLM_BUDGET_YUAN: String(LIMIT_YUAN), CONVERT_LEGACY: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
const serverLog: string[] = []
child.stdout.on('data', (d) => serverLog.push(String(d)))
child.stderr.on('data', (d) => serverLog.push(String(d)))

let cookie = ''
async function call(method: string, path: string, body?: unknown, form?: FormData): Promise<any> {
  const headers: Record<string, string> = { cookie }
  if (method !== 'GET') headers.origin = ORIGIN
  let payload: RequestInit['body']
  if (form) payload = form
  else if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${ORIGIN}${path}`, { method, headers, body: payload })
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}：${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}

async function waitReady() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${ORIGIN}/`)
      const set = r.headers.get('set-cookie') ?? ''
      const m = /ecw_token=([^;]+)/.exec(set)
      if (m) {
        cookie = `ecw_token=${m[1]}`
        return
      }
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('后端没有起来：\n' + serverLog.join(''))
}

async function upload(courseId: string, files: string[]): Promise<{ ms: number; sources: any[] }> {
  const form = new FormData()
  for (const f of files) form.append('file', new Blob([readFileSync(join(DOCX_DIR, f))]), f)
  form.append('role', 'past_paper')
  const t = Date.now()
  const r = await call('POST', `/api/courses/${courseId}/sources`, undefined, form)
  if (r.errors?.length) throw new Error('上传有错误：' + JSON.stringify(r.errors))
  return { ms: Date.now() - t, sources: r.sources }
}

async function analyze(courseId: string): Promise<{ ms: number; job: any }> {
  const t = Date.now()
  const { job } = await call('POST', `/api/courses/${courseId}/analyze`, {})
  for (;;) {
    const j = (await call('GET', `/api/jobs/${job.id}`)).job
    if (['done', 'failed', 'canceled'].includes(j.status)) {
      if (j.status !== 'done') throw new Error(`分析任务 ${j.status}：${j.error ?? JSON.stringify(j.steps.map((s: any) => [s.key, s.status, s.error]))}`)
      return { ms: Date.now() - t, job: j }
    }
    await new Promise((r) => setTimeout(r, 500))
  }
}

/** 课程当前的题目（带生效归属），按金标准对齐 */
async function alignCourse(courseId: string) {
  const sources: any[] = await call('GET', `/api/courses/${courseId}/sources`).then((r) => r.sources ?? r)
  const fileOf = new Map(sources.map((s: any) => [s.id, s.fileName]))
  const { questions } = await call('GET', `/api/courses/${courseId}/questions`)
  const papers: any[] = await call('GET', `/api/courses/${courseId}/papers`).then((r) => r.papers ?? r)
  const perPaper: any[] = []
  const goldToQ = new Map<string, any>()
  for (const fp of fixture.papers) {
    const g = gold.filter((x) => x.file === fp.file)
    const preds = questions.filter((q: any) => fileOf.get(q.paperId) === fp.file)
    if (!preds.length) continue
    const paper = papers.find((p: any) => fileOf.get(p.sourceId ?? p.id) === fp.file)
    const predText = (q: any) => q.stem + (q.options ? '|' + q.options.join('|') : '')
    const { match, sim } = greedyMatch(g.map((x) => x.text), preds.map(predText), 0.5)
    let matched = 0
    let scoreOk = 0
    let sectionOk = 0
    let noOk = 0
    let stemExact = 0
    g.forEach((gq, i) => {
      const j = match[i]
      if (j < 0) return
      const q = preds[j]
      goldToQ.set(gq.key, q)
      matched++
      if (q.score === gq.score) scoreOk++
      if (normalizeStem(q.section) === normalizeStem(gq.head) || stripSectionNo(q.section) === stripSectionNo(gq.head)) sectionOk++
      if (q.no === gq.no) noOk++
      if (normalizeStem(q.stem) === normalizeStem(gq.stem)) stemExact++
    })
    perPaper.push({
      paper: fp.id,
      gold: g.length,
      pred: preds.length,
      matched,
      scoreOk,
      sectionOk,
      noOk,
      stemExact,
      stemSimMean: Math.round(mean(sim) * 1000) / 1000,
      scoreCheck: paper?.scoreCheck,
      year: paper?.year,
      code: paper?.code,
      yearOk: paper?.year === fp.id.slice(0, 9),
      codeOk: paper?.code === fp.paperCode,
    })
  }
  return { perPaper, goldToQ, questions }
}

function partition(goldToQ: Map<string, any>, pointOf: (q: any) => string | undefined): PairStats & { n: number } {
  const a: string[] = []
  const b: string[] = []
  for (const g of gold) {
    const q = goldToQ.get(g.key)
    const pid = q ? pointOf(q) : undefined
    if (!pid) continue
    a.push(pid)
    b.push(g.label)
  }
  return { ...comparePartitions(a, b), n: a.length }
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d
const out: Record<string, unknown> = { startedAt: new Date().toISOString(), port: PORT }
let failure = ''

try {
  await waitReady()
  const health = await call('GET', '/api/health')
  if (!health.llm.configured) throw new Error('后端没有读到模型 Key')
  out.health = { model: health.llm.model, budgetYuan: health.llm.budgetYuan, soffice: health.soffice }
  const files = readdirSync(DOCX_DIR).filter((f) => f.endsWith('.docx')).sort()
  if (files.length !== 3) throw new Error(`docx 应有 3 份，实际 ${files.length}`)

  // ---------- 课程 A：一次 3 份 ----------
  const A = await call('POST', '/api/courses', { name: '线性代数（端到端 A）', examAt: '2027-01-10' })
  const upA = await upload(A.course?.id ?? A.id, files)
  const courseA = A.course?.id ?? A.id
  const anA = await analyze(courseA)
  const ptsA = await call('GET', `/api/courses/${courseA}/points`)
  const alA = await alignCourse(courseA)
  const partA = partition(alA.goldToQ, (q) => q.pointId)
  const balMid = await balanceYuan()
  out.courseA = {
    uploadMs: upA.ms,
    sources: upA.sources.map((s: any) => ({ kind: s.kind, pages: s.pageCount, chars: s.charCount, warnings: s.warnings.length, header: s.header })),
    analyzeMs: anA.ms,
    steps: anA.job.steps.map((s: any) => ({ key: s.key.replace(/:.*/, ''), status: s.status })),
    papersTotal: ptsA.papersTotal,
    questionsTotal: ptsA.questionsTotal,
    unassigned: ptsA.unassignedQuestions,
    points: ptsA.points.length,
    goldPoints: new Set(gold.map((g) => g.label)).size,
    tiers: ptsA.points.reduce((m: Record<string, number>, p: any) => ((m[p.tier] = (m[p.tier] ?? 0) + 1), m), {}),
    pointNames: ptsA.points.map((p: any) => `${p.name}（${p.tier}，${p.stats.papersHit}/${p.stats.papersTotal} 卷，${p.stats.totalScore} 分）`),
    coverage: ptsA.coverage,
    examInfo: ptsA.examInfo,
    extraction: alA.perPaper,
    vsGold: { rand: round(partA.rand), ari: round(partA.ari), precision: round(partA.precision), recall: round(partA.recall), f1: round(partA.f1), n: partA.n },
    spentSoFar: round(balanceBefore - balMid, 2),
  }
  if (balanceBefore - balMid > LIMIT_YUAN) throw new Error(`花费超过 ¥${LIMIT_YUAN}，停止`)

  // ---------- 课程 B：先两份，再加第三份 ----------
  const B = await call('POST', '/api/courses', { name: '线性代数（端到端 B，增量）', examAt: '2027-01-10' })
  const courseB = B.course?.id ?? B.id
  await upload(courseB, files.slice(0, 2))
  const anB1 = await analyze(courseB)
  const ptsB1 = await call('GET', `/api/courses/${courseB}/points`)
  const qB1 = (await call('GET', `/api/courses/${courseB}/questions`)).questions
  await upload(courseB, files.slice(2))
  const anB2 = await analyze(courseB)
  const ptsB2 = await call('GET', `/api/courses/${courseB}/points`)
  const qB2 = (await call('GET', `/api/courses/${courseB}/questions`)).questions
  const after = new Map(ptsB2.points.map((p: any) => [p.id, p]))
  const keptIds = ptsB1.points.filter((p: any) => after.has(p.id)).length
  const keptNames = ptsB1.points.filter((p: any) => (after.get(p.id) as any)?.name === p.name).length
  const asg2 = new Map(qB2.map((q: any) => [`${q.paperId}#${q.id}`, q.pointId]))
  const keptAsg = qB1.filter((q: any) => asg2.get(`${q.paperId}#${q.id}`) === q.pointId).length
  const oldIds = new Set(ptsB1.points.map((p: any) => p.id))
  const newPts = ptsB2.points.filter((p: any) => !oldIds.has(p.id))
  const alB = await alignCourse(courseB)
  const partB = partition(alB.goldToQ, (q) => q.pointId)
  const usageB = await call('GET', `/api/llm/usage?courseId=${courseB}`)
  out.courseB = {
    firstAnalyzeMs: anB1.ms,
    secondAnalyzeMs: anB2.ms,
    pointsBefore: ptsB1.points.length,
    pointsAfter: ptsB2.points.length,
    keptIds: `${keptIds}/${ptsB1.points.length}`,
    keptNames: `${keptNames}/${ptsB1.points.length}`,
    keptAssignments: `${keptAsg}/${qB1.length}`,
    newPoints: newPts.map((p: any) => p.name),
    newQuestionsOnOldPoints: qB2.filter((q: any) => !qB1.some((x: any) => x.id === q.id) && oldIds.has(q.pointId)).length,
    newQuestions: qB2.filter((q: any) => !qB1.some((x: any) => x.id === q.id)).length,
    vsGold: { rand: round(partB.rand), ari: round(partB.ari), f1: round(partB.f1), n: partB.n },
    // 课程 B 的提取：和课程 A 同样的卷子文字 → 应全部命中缓存
    usage: { calls: usageB.calls, cachedCalls: usageB.cachedCalls, bySteps: usageB.bySteps },
  }
  // 课程 A、B 之间的分组一致率（同一题在两门课里的归属）
  const pidA = new Map(alA.questions.map((q: any) => [q.id, q.pointId]))
  const common = alB.questions.filter((q: any) => pidA.has(q.id))
  const cross = comparePartitions(common.map((q: any) => pidA.get(q.id)), common.map((q: any) => q.pointId))
  out.crossAB = { n: common.length, rand: round(cross.rand), ari: round(cross.ari) }
  out.llmUsageAll = await call('GET', '/api/llm/usage')
} catch (e) {
  failure = (e as Error).message
  console.error('[中止]', failure)
} finally {
  child.kill('SIGTERM')
  await new Promise((r) => child.once('exit', r))
}

const balanceAfter = await balanceYuan()
out.totalMs = Date.now() - t0
out.balanceDiffYuan = round(balanceBefore - balanceAfter, 2)
out.failure = failure || null
out.serverStopped = child.exitCode !== null || child.signalCode !== null
mkdirSync(join(ROOT, '.data', 'eval'), { recursive: true })
writeFileSync(join(ROOT, '.data', 'eval', 'e2e-m0.json'), JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))
if (failure) process.exitCode = 1
