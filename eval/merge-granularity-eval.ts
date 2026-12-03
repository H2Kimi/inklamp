/**
 * M1-A 评测：首次归并的考点粒度（修复前 v4 vs 修复后：提示词仍是 v4，加粒度检查与补救；v5 提示词试验已撤回）。
 * 运行：node eval/merge-granularity-eval.ts [--runs33=10] [--runs49=4] [--inc=3] [--limit=0.6] [--remedies=split,resample]
 *
 * - 输入：M0 评测提取出的 3 套卷 49 题（.data/eval/m0-extract.json，提取 49/49 全对）；没有这个文件时现场提取（要花钱）
 * - 33 题 = 前两套卷（2023-2024-1A + 2024-2025-1B）的首次归并；49 题 = 三套卷的首次归并
 * - 修复前：eval/legacy-merge-v4.ts 原样复刻 v4 请求；修复后：当前 mergePoints（off / split / resample 三种补救）
 * - 配对：修复后的代码用修复前那几次的缓存键跑，第一次调用完全相同，只多出补救调用，单看补救的效果
 * - 独立调用：每次换 step 后缀（缓存键不同），不关全局缓存；重跑全部命中 .data/cache/llm，不花钱
 * - 复演：M0 端到端里那次 8 个考点的粗结果（.data/e2e-m0 的缓存里读出，只读）当作第一次调用的输出，看补救能不能救回来
 * - 金标准 gold-points.json 只在这里用来打分，产品代码不碰
 * - 花费：开始和结束各查一次 GET /user/balance，余额差超过 --limit 立刻停
 * - 报告写到 eval/reports/m1a-merge.md（只写考点名、数字和结论，不贴题干）；明细写到 .data/eval/m1a-merge.json（不进仓库）
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLlmClient } from '../packages/core/src/llm/index.ts'
import type { LlmClientExt } from '../packages/core/src/llm/index.ts'
import {
  extractPaper,
  mergePoints,
  PROMPT_VERSIONS,
  checkGranularity,
  estimatePointRange,
  largeQuestionIds,
  type GranularityCheck,
  type GranularityQuestion,
  type MergeResult,
  type RawMerge,
} from '../packages/core/src/extract/index.ts'
import type { ExamPoint, LlmClient, LlmJsonRequest, LlmUsage, Paper } from '../packages/core/src/types.ts'
import { mergePointsV4, MERGE_PROMPT_VERSION_V4 } from './legacy-merge-v4.ts'
import { renderPaperText, type FixturePaper } from './render.ts'
import { comparePartitions, greedyMatch, mean, pct, type PairStats } from './metrics.ts'

const ROOT = new URL('..', import.meta.url).pathname
const MODEL = 'deepseek-flash'
const args = process.argv.slice(2)
const arg = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d
const R33 = Number(arg('runs33', '10'))
const R49 = Number(arg('runs49', '4'))
const NINC = Number(arg('inc', '3'))
const LIMIT = Number(arg('limit', '0.6'))
const REMEDIES = arg('remedies', 'split,resample').split(',').filter(Boolean) as ('split' | 'resample')[]
/** 同一价目估算花费：峰时价、不计服务端缓存（偏高，但前后可比） */
const PRICE = { input: 2, output: 8 }
const equivCost = (u: Pick<LlmUsage, 'promptTokens' | 'completionTokens'>) => (u.promptTokens * PRICE.input + u.completionTokens * PRICE.output) / 1e6

process.loadEnvFile(ROOT + '.env')
const BASE_URL = process.env.DEEPSEEK_BASE_URL ?? ''
const API_KEY = process.env.DEEPSEEK_API_KEY ?? ''
if (!BASE_URL || !API_KEY) throw new Error('.env 里缺 DEEPSEEK_BASE_URL 或 DEEPSEEK_API_KEY')

/* ------------------------------ 金标准 ------------------------------ */

const fixture = JSON.parse(readFileSync(ROOT + 'fixtures/private/linear-algebra/papers.json', 'utf8')) as { papers: FixturePaper[] }
const goldPoints = JSON.parse(readFileSync(ROOT + 'fixtures/private/linear-algebra/gold-points.json', 'utf8')) as {
  gold: Record<string, Record<string, string[]>>
}

/* ------------------------------ 花费守卫 ------------------------------ */

async function balanceYuan(): Promise<number> {
  const r = await fetch(`${BASE_URL.replace(/\/+$/, '')}/user/balance`, { headers: { Authorization: `Bearer ${API_KEY}` } })
  if (!r.ok) throw new Error(`查余额失败：HTTP ${r.status}`)
  const j = (await r.json()) as { balance_infos?: { currency: string; total_balance: string }[] }
  const cny = j.balance_infos?.find((b) => b.currency === 'CNY') ?? j.balance_infos?.[0]
  if (!cny) throw new Error('余额接口没有返回 balance_infos')
  return Number(cny.total_balance)
}

const balanceBefore = await balanceYuan()
const llm: LlmClientExt = createLlmClient({
  apiKey: API_KEY,
  baseUrl: BASE_URL,
  defaultModel: MODEL,
  cacheDir: ROOT + '.data/cache/llm',
  // 客户端按 max_tokens 用满预留，并发时预留偏大；真实上限看余额差
  budgetYuan: Math.max(LIMIT, 0.5),
  log: (m) => console.error('[llm]', m),
})
async function guard(phase: string) {
  const spent = balanceBefore - (await balanceYuan())
  console.error(`[花费] ${phase}：余额差 ¥${spent.toFixed(2)}，客户端估算 ¥${llm.spentYuan().toFixed(4)}`)
  if (spent > LIMIT) throw new Error(`余额差 ¥${spent.toFixed(2)} 超过 ¥${LIMIT}，停止`)
}

/* ------------------------------ 输入 ------------------------------ */

let papers: Paper[]
const stored = ROOT + '.data/eval/m0-extract.json'
let inputNote: string
if (existsSync(stored)) {
  papers = (JSON.parse(readFileSync(stored, 'utf8')) as { extracted: Paper[] }).extracted
  inputNote = 'M0 评测提取出的 49 题（.data/eval/m0-extract.json；提取 49/49 全对）'
} else {
  papers = await Promise.all(fixture.papers.map((p) => extractPaper(llm, { sourceId: p.id, fileName: p.file, text: renderPaperText(p) })))
  inputNote = '现场提取（金标准渲染的干净文字）'
}
if (papers.length !== 3) throw new Error('需要 3 套卷')
const P33 = papers.slice(0, 2)
const P49 = papers

// 题目 id → 金标准考点
const goldOf = new Map<string, string>()
fixture.papers.forEach((fp, i) => {
  const gold: { text: string; label: string }[] = []
  for (const sec of fp.sections) {
    const labels = goldPoints.gold[fp.id][sec.head]
    sec.questions.forEach((q, j) => gold.push({ text: q.stem + (q.options ? '|' + q.options.join('|') : ''), label: labels[j] }))
  }
  const pred = papers[i].questions
  const { match } = greedyMatch(gold.map((g) => g.text), pred.map((q) => q.stem + (q.options ? '|' + q.options.join('|') : '')), 0.5)
  match.forEach((j, k) => j >= 0 && goldOf.set(pred[j].id, gold[k].label))
})
const uniqueIds = (ps: Paper[]) => [...new Set(ps.flatMap((p) => p.questions.map((q) => q.id)))]
const goldCount = (ps: Paper[]) => new Set(uniqueIds(ps).map((id) => goldOf.get(id))).size
const G33 = goldCount(P33)
const G49 = goldCount(P49)
const okRange = (g: number) => [Math.ceil(g * 0.75), Math.floor(g * 1.25)] as const

/* ------------------------------ 指标 ------------------------------ */

interface RunRow {
  set: '33' | '49'
  group: string
  label: string
  points: number
  vsGold: PairStats
  calls: number
  realCalls: number
  equivYuan: number
  tokensIn: number
  tokensOut: number
  check?: GranularityCheck
  /** 补救：chosen / 候选 */
  remedy?: string
  names: string[]
}

function vsGold(assignment: Record<string, string>, ps: Paper[]): PairStats {
  const ids = uniqueIds(ps).filter((id) => assignment[id] && goldOf.has(id))
  return comparePartitions(ids.map((id) => assignment[id]), ids.map((id) => goldOf.get(id)!))
}
const usedPoints = (points: ExamPoint[]) => points.filter((p) => p.questionIds.length > 0)

/** 用当前的粒度检查评估一份结果（修复前的结果也能查，看触发率） */
function gQuestionsFor(ps: Paper[], todo: string[]): GranularityQuestion[] {
  const large = largeQuestionIds(ps)
  const byId = new Map(ps.flatMap((p) => p.questions.map((q) => [q.id, { q, p }] as const)))
  return todo.map((id, i) => {
    const { q, p } = byId.get(id)!
    return { ref: `q${i + 1}`, paperId: p.id, score: q.score, large: large.has(id), label: `${p.year ?? p.id} ${q.section} 第${q.no}题` }
  })
}

function rowFromCalls(base: Omit<RunRow, 'calls' | 'realCalls' | 'equivYuan' | 'tokensIn' | 'tokensOut'>, calls: { cached: boolean; usage: LlmUsage; real?: boolean }[]): RunRow {
  return {
    ...base,
    calls: calls.length,
    realCalls: calls.filter((c) => c.real ?? !c.cached).length,
    equivYuan: calls.reduce((a, c) => a + equivCost(c.usage), 0),
    tokensIn: calls.reduce((a, c) => a + c.usage.promptTokens, 0),
    tokensOut: calls.reduce((a, c) => a + c.usage.completionTokens, 0),
  }
}

/* ------------------------------ 复演用的粗结果 ------------------------------ */

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.json') ? [p] : []
  })
}
interface CachedMerge {
  where: string
  step: string
  createdAt: string
  raw: RawMerge
  usage: LlmUsage
}
/** M0 期间 v4 的 33 题、49 题首次归并（缓存里读出；题目编号顺序和这里的题目顺序一致） */
function historicalV4(): CachedMerge[] {
  const out: CachedMerge[] = []
  for (const [where, dir] of [['eval', ROOT + '.data/cache/llm'], ['e2e', ROOT + '.data/e2e-m0/cache/llm']] as const) {
    for (const f of walk(dir)) {
      const e = JSON.parse(readFileSync(f, 'utf8'))
      if (!String(e.step).startsWith('merge_points') || e.promptVersion !== MERGE_PROMPT_VERSION_V4) continue
      if (String(e.step).includes('m1a-')) continue // 本轮的修复前调用另算
      const raw = e.raw as RawMerge
      const n = Object.keys(raw.assign).length
      if ((n !== 33 && n !== 49) || Object.values(raw.assign).some((r) => r.startsWith('E'))) continue
      out.push({ where, step: e.step, createdAt: e.createdAt, raw, usage: e.usage })
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}
const history = historicalV4()
const coarse = history.filter((h) => Object.keys(h.raw.assign).length === 33).sort((a, b) => new Set(Object.values(a.raw.assign)).size - new Set(Object.values(b.raw.assign)).size)[0]

/** 第一次归并调用（step 精确等于 replayStep）返回复演结果，其余照常走真实客户端 */
function replayLlm(inner: LlmClient, replayStep: string, h: CachedMerge): LlmClient {
  return {
    async chatJson<T>(req: LlmJsonRequest<T>) {
      if (req.step === replayStep && req.promptVersion === PROMPT_VERSIONS.merge_points) {
        return { data: req.validate(h.raw), usage: { ...h.usage }, cached: true, costYuan: 0 }
      }
      return inner.chatJson(req)
    },
  }
}

/* ------------------------------ 并发小工具 ------------------------------ */

async function pool<T>(jobs: (() => Promise<T>)[], n = 3): Promise<T[]> {
  const out: T[] = new Array(jobs.length)
  let i = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < jobs.length) {
      const k = i++
      out[k] = await jobs[k]()
    }
  }))
  return out
}

/* ------------------------------ 主流程 ------------------------------ */

const startedAt = new Date()
let failure = ''
const rows: RunRow[] = []
const histRows: RunRow[] = []
const replays: { remedy: string; res: MergeResult; add?: MergeResult; row: RunRow }[] = []
const otherReplays: { label: string; set: string; before: RunRow; res: MergeResult; after: PairStats }[] = []
const detail: Record<string, unknown> = {}
interface IncRow {
  group: string
  label: string
  base: { points: ExamPoint[]; assignment: Record<string, string> }
  add: { points: ExamPoint[]; assignment: Record<string, string> }
  baseCheck?: GranularityCheck
  addCalls: number
}
const incRows: IncRow[] = []

const set33 = { key: '33' as const, ps: P33 }
const set49 = { key: '49' as const, ps: P49 }

try {
  // 历史样本（只读缓存，不调用）
  for (const h of history) {
    const n = Object.keys(h.raw.assign).length
    const ps = n === 33 ? P33 : P49
    const todo = uniqueIds(ps)
    const asg: Record<string, string> = {}
    todo.forEach((id, i) => (asg[id] = h.raw.assign[`q${i + 1}`]))
    const check = checkGranularity(h.raw, gQuestionsFor(ps, todo), { scope: 'all', range: estimatePointRange(ps) })
    histRows.push(rowFromCalls({
      set: n === 33 ? '33' : '49', group: '历史 v4', label: `${h.where} ${h.step}`, points: new Set(Object.values(h.raw.assign)).size,
      vsGold: vsGold(asg, ps), check, names: [],
    }, [{ cached: true, usage: h.usage, real: false }]))
  }

  // 1. 修复前：v4 原样请求
  const beforeJobs = [
    ...Array.from({ length: R33 }, (_, i) => ({ set: set33, suffix: `m1a-b33-${i + 1}`, label: `修复前 33题 #${i + 1}` })),
    ...Array.from({ length: R49 }, (_, i) => ({ set: set49, suffix: `m1a-b49-${i + 1}`, label: `修复前 49题 #${i + 1}` })),
  ]
  rows.push(...(await pool(beforeJobs.map((j) => async () => {
    const r = await mergePointsV4(llm, j.set.ps, { stepSuffix: j.suffix })
    const check = checkGranularity(r.raw, gQuestionsFor(j.set.ps, r.todo), { scope: 'all', range: estimatePointRange(j.set.ps) })
    return rowFromCalls({
      set: j.set.key, group: '修复前 v4', label: j.label, points: usedPoints(r.points).length,
      vsGold: vsGold(r.assignment, j.set.ps), check, names: usedPoints(r.points).map((p) => p.name),
    }, [{ cached: r.cached, usage: r.usage }])
  }))))
  await guard('修复前')

  // 2. 修复后：新的独立调用（同一个第一次调用，缓存键相同），分别看不补救 / 定向拆分 / 换采样；
  //    另有「配对」：用修复前那几次的缓存键，第一次调用和修复前完全相同
  const remedyName = (r: string) => (r === 'split' ? '定向拆分' : '换采样')
  const variants: { group: string; tag: string; granularity: { remedy: 'off' | 'split' | 'resample' } }[] = [
    ...REMEDIES.map((r) => ({ group: `配对：修复前的调用 + ${remedyName(r)}`, tag: 'b', granularity: { remedy: r } })),
    { group: '修复后 不补救', tag: 'a', granularity: { remedy: 'off' } },
    ...REMEDIES.map((r) => ({ group: `修复后 + ${remedyName(r)}`, tag: 'a', granularity: { remedy: r } })),
  ]
  for (const v of variants) {
    const jobs = [
      ...Array.from({ length: R33 }, (_, i) => ({ set: set33, suffix: `m1a-${v.tag}33-${i + 1}`, label: `33题 #${i + 1}` })),
      ...Array.from({ length: R49 }, (_, i) => ({ set: set49, suffix: `m1a-${v.tag}49-${i + 1}`, label: `49题 #${i + 1}` })),
    ]
    rows.push(...(await pool(jobs.map((j) => async () => {
      const r = await mergePoints(llm, j.set.ps, { stepSuffix: j.suffix, granularity: v.granularity })
      const g = r.granularity!
      return rowFromCalls({
        set: j.set.key, group: v.group, label: j.label, points: usedPoints(r.points).length,
        vsGold: vsGold(r.assignment, j.set.ps), check: g.final, names: usedPoints(r.points).map((p) => p.name),
        remedy: g.before.triggered ? `${g.chosen}${g.error ? '（补救失败）' : ''}` : '未触发',
      }, r.calls)
    }))))
    await guard(v.group)
  }

  // 3. 复演：第一次调用拿到 M0 端到端那次 8 个考点的粗结果
  if (coarse) {
    for (const remedy of ['off', ...REMEDIES] as const) {
      const rl = replayLlm(llm, 'merge_points:m1a-replay', coarse)
      const res = await mergePoints(rl, P33, { stepSuffix: 'm1a-replay', granularity: { remedy } })
      // 接着加第三套卷（端到端课程 B 的场景）
      const add = await mergePoints(llm, P49, { existing: res.points, stepSuffix: `m1a-replay-${remedy}-add` })
      const g = res.granularity!
      const row = rowFromCalls({
        set: '33', group: '复演', label: `复演 + ${remedy}`, points: usedPoints(res.points).length,
        vsGold: vsGold(res.assignment, P33), check: g.final, names: usedPoints(res.points).map((p) => p.name),
        remedy: g.before.triggered ? g.chosen : '未触发',
      }, res.calls)
      replays.push({ remedy, res, add, row })
    }
    // 其他触发检查的历史样本：只看定向拆分
    let k = 0
    for (const h of history) {
      if (h === coarse) continue
      const ps = Object.keys(h.raw.assign).length === 33 ? P33 : P49
      const hr = histRows[history.indexOf(h)]
      if (!hr.check?.triggered) continue
      k++
      const res = await mergePoints(replayLlm(llm, `merge_points:m1a-replay-h${k}`, h), ps, { stepSuffix: `m1a-replay-h${k}`, granularity: { remedy: 'split' } })
      otherReplays.push({ label: hr.label, set: hr.set, before: hr, res, after: vsGold(res.assignment, ps) })
    }
    await guard('复演')
  }

  // 4. 增量加卷：修复前（v4）与修复后（默认配置）各 NINC 次
  for (let i = 1; i <= NINC; i++) {
    const b = await mergePointsV4(llm, P33, { stepSuffix: `m1a-binc-${i}-base` })
    const a = await mergePointsV4(llm, P49, { stepSuffix: `m1a-binc-${i}-add`, existing: b.points })
    incRows.push({ group: '修复前 v4', label: `#${i}`, base: b, add: a, addCalls: 1,
      baseCheck: checkGranularity(b.raw, gQuestionsFor(P33, b.todo), { scope: 'all', range: estimatePointRange(P33) }) })
  }
  for (let i = 1; i <= NINC; i++) {
    const b = await mergePoints(llm, P33, { stepSuffix: `m1a-ainc-${i}-base` })
    const a = await mergePoints(llm, P49, { stepSuffix: `m1a-ainc-${i}-add`, existing: b.points })
    incRows.push({ group: '修复后（默认：定向拆分）', label: `#${i}`, base: b, add: a, addCalls: a.calls.length, baseCheck: b.granularity?.final })
  }
  for (const r of replays) if (r.add) incRows.push({ group: '复演', label: `粗结果 + ${r.remedy}`, base: r.res, add: r.add, addCalls: r.add.calls.length, baseCheck: r.res.granularity?.final })
  await guard('增量')
} catch (e) {
  failure = (e as Error).message
  console.error('[中止]', failure)
}

const balanceAfter = await balanceYuan()
const spentByBalance = balanceBefore - balanceAfter

/* ------------------------------ 写报告 ------------------------------ */

const L: string[] = []
const f3 = (x: number) => x.toFixed(3)
const yuan = (x: number) => `¥${x.toFixed(4)}`
const [lo33, hi33] = okRange(G33)
const [lo49, hi49] = okRange(G49)
const inOk = (r: RunRow) => (r.set === '33' ? r.points >= lo33 && r.points <= hi33 : r.points >= lo49 && r.points <= hi49)
const groupsOrder = [...new Set(rows.map((r) => r.group))]
const range33 = estimatePointRange(P33)
const range49 = estimatePointRange(P49)

L.push('# M1-A 评测：首次归并的考点粒度')
L.push('')
L.push(`- 运行时间：${startedAt.toISOString()}（北京时间 ${new Date(startedAt.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')}）`)
L.push(`- 模型：${MODEL}，关思考，temperature 0，单次调用（samples=1）`)
L.push(`- 提示词：归并修复前 ${MERGE_PROMPT_VERSION_V4}、修复后 ${PROMPT_VERSIONS.merge_points}（没改，见结论）；修复后检查触发时多一次定向拆分 ${PROMPT_VERSIONS.merge_split}`)
L.push(`- 输入：${inputNote}。33 题 = ${P33.map((p) => p.id).join(' + ')}，49 题 = 三套卷`)
L.push(`- 金标准考点数：33 题 ${G33} 个、49 题 ${G49} 个（gold-points.json，只用来打分）；验收区间 ±25% = 33 题 ${lo33}–${hi33}、49 题 ${lo49}–${hi49}`)
L.push(`- 粒度检查用的考点数范围（代码按题量推算）：33 题 ${range33.lo}–${range33.hi}，49 题 ${range49.lo}–${range49.hi}；提示词里的区间仍是 v4 的 ${Math.round(33 / 4)}–${Math.round(33 / 2)}、${Math.round(49 / 4)}–${Math.round(49 / 2)}`)
L.push('- 每次都是独立调用（step 后缀不同，缓存键不同）；修复后的几种补救共用同一个第一次调用，只多出补救调用；「配对」组的第一次调用就是修复前那几次（缓存命中）')
L.push(`- 花费按同一价目估算：峰时价（输入 ¥${PRICE.input}/百万、输出 ¥${PRICE.output}/百万）、不计服务端缓存，偏高但前后可比；实际扣费看第 6 节余额差`)
if (failure) L.push(`- **中途停止**：${failure}`)
L.push('')

// 速览
L.push('## 速览')
L.push('')
L.push('| 配置 | 题集 | 次数 | 考点数 | 在 ±25% 内 | ARI 平均（最低） | 同组对 F1 平均 | 触发补救 | 平均调用次数 | 平均花费（估算） | 相对修复前 |')
L.push('|---|---|---|---|---|---|---|---|---|---|---|')
const baseCost = (set: string) => mean(rows.filter((r) => r.group === '修复前 v4' && r.set === set).map((r) => r.equivYuan))
for (const g of groupsOrder) {
  for (const set of ['33', '49'] as const) {
    const rs = rows.filter((r) => r.group === g && r.set === set)
    if (!rs.length) continue
    const trig = rs.filter((r) => (r.remedy ? r.remedy !== '未触发' : r.check?.triggered)).length
    const c = mean(rs.map((r) => r.equivYuan))
    L.push(`| ${g} | ${set} | ${rs.length} | ${rs.map((r) => r.points).join(' / ')} | ${rs.filter(inOk).length}/${rs.length} | ${f3(mean(rs.map((r) => r.vsGold.ari)))}（${f3(Math.min(...rs.map((r) => r.vsGold.ari)))}） | ${pct(mean(rs.map((r) => r.vsGold.f1)))} | ${trig}/${rs.length}${g === '修复前 v4' ? '（假如当时有检查）' : ''} | ${mean(rs.map((r) => r.calls)).toFixed(2)} | ${yuan(c)} | ${(c / baseCost(set)).toFixed(2)}× |`)
  }
}
L.push('')

// 历史
if (histRows.length) {
  L.push('## 1. 修复前：M0 期间留在缓存里的 v4 首次归并')
  L.push('')
  L.push('M0 评测（eval）和端到端（e2e，输入是真实 docx 经 ingest 的文字，和 eval 的输入差一两个 token）里的 v4 调用，按现在的粒度检查重新查一遍。')
  L.push('')
  L.push('| 来源 | 题集 | 考点数 | ARI | 同组对 F1 | 同卷大题撞车 | 检查结果 |')
  L.push('|---|---|---|---|---|---|---|')
  for (const r of histRows) {
    L.push(`| ${r.label} | ${r.set} | ${r.points} | ${f3(r.vsGold.ari)} | ${pct(r.vsGold.f1)} | ${r.check?.collisions ?? 0} | ${r.check?.triggered ? '触发：' + r.check.issues.map((x) => x.kind).join('、') : '通过'} |`)
  }
  const h33 = histRows.filter((r) => r.set === '33')
  L.push('')
  L.push(`33 题历史样本 ${h33.length} 次：考点数 ${h33.map((r) => r.points).join(' / ')}，ARI 平均 ${f3(mean(h33.map((r) => r.vsGold.ari)))}；检查会触发 ${h33.filter((r) => r.check?.triggered).length} 次。`)
  L.push('')
}

// 逐次
L.push('## 2. 逐次结果')
L.push('')
L.push('| 配置 | 运行 | 考点数 | ARI | 同组对 P / R / F1 | 撞车 | 检查（最终结果） | 补救采用 | 调用（真实） | 花费（估算） |')
L.push('|---|---|---|---|---|---|---|---|---|---|')
for (const g of groupsOrder) {
  for (const r of rows.filter((x) => x.group === g)) {
    L.push(`| ${g} | ${r.label} | ${r.points}${inOk(r) ? '' : ' ✗'} | ${f3(r.vsGold.ari)} | ${pct(r.vsGold.precision)} / ${pct(r.vsGold.recall)} / ${pct(r.vsGold.f1)} | ${r.check?.collisions ?? '-'} | ${r.check ? (r.check.triggered ? r.check.issues.map((x) => x.kind).join('、') : '通过') : '-'} | ${r.remedy ?? '-'} | ${r.calls}（${r.realCalls}） | ${yuan(r.equivYuan)} |`)
  }
}
L.push('')
L.push('「✗」= 考点数不在金标准 ±25% 内。检查列：large_collision = 同卷大题撞车，score_share = 分值过重，too_few = 考点数低于下限。修复前那几行是「假如当时有这个检查」的结果。')
L.push('')

// 复演
if (replays.length && coarse) {
  L.push('## 3. 复演：M0 端到端那次 8 个考点的粗结果')
  L.push('')
  L.push(`把 ${coarse.where} 缓存里那次结果（${coarse.step}，${coarse.createdAt.slice(0, 16)}）当作第一次调用的输出，看各种补救的效果；之后再加第三套卷（端到端课程 B 的场景）。`)
  L.push('')
  L.push('| 补救 | 考点数 | ARI | 同组对 F1 | 撞车 | 补救调用 | 补救花费（估算） | 加第三套卷后：考点数、ARI、F1 |')
  L.push('|---|---|---|---|---|---|---|---|')
  for (const r of replays) {
    const ad = r.add ? vsGold(r.add.assignment, P49) : null
    L.push(`| ${r.remedy} | ${r.row.points} | ${f3(r.row.vsGold.ari)} | ${pct(r.row.vsGold.f1)} | ${r.row.check?.collisions} | ${r.res.calls.filter((c) => c.kind !== 'merge').length} | ${yuan(r.res.calls.filter((c) => c.kind !== 'merge').reduce((a, c) => a + equivCost(c.usage), 0))} | ${r.add ? `${usedPoints(r.add.points).length} 个，ARI ${f3(ad!.ari)}，F1 ${pct(ad!.f1)}` : '-'} |`)
  }
  L.push('')
  const pick = replays.find((r) => r.remedy === 'split') ?? replays[0]
  const off = replays.find((r) => r.remedy === 'off')
  for (const r of [off, pick].filter((x): x is (typeof replays)[number] => !!x)) {
    L.push(`### 考点表（复演 + ${r.remedy}）`)
    L.push('')
    L.push('| 模型考点 | 题数 | 合计分 | 金标准考点（题数） |')
    L.push('|---|---|---|---|')
    for (const p of usedPoints(r.res.points).sort((a, b) => b.stats.totalScore - a.stats.totalScore)) {
      const m = new Map<string, number>()
      for (const q of p.questionIds) m.set(goldOf.get(q) ?? '（未对齐）', (m.get(goldOf.get(q) ?? '（未对齐）') ?? 0) + 1)
      L.push(`| ${p.name} | ${p.questionIds.length} | ${p.stats.totalScore} | ${[...m.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l}×${n}`).join('、')} |`)
    }
    L.push('')
  }
}

if (otherReplays.length) {
  L.push('### 其他触发检查的历史样本 + 定向拆分')
  L.push('')
  L.push('| 样本 | 题集 | 补救前：考点数、ARI、F1、撞车 | 补救后：考点数、ARI、F1、撞车 | 采用 | 补救花费（估算） |')
  L.push('|---|---|---|---|---|---|')
  for (const r of otherReplays) {
    const g = r.res.granularity!
    L.push(`| ${r.label} | ${r.set} | ${r.before.points}，${f3(r.before.vsGold.ari)}，${pct(r.before.vsGold.f1)}，${r.before.check?.collisions} | ${usedPoints(r.res.points).length}，${f3(r.after.ari)}，${pct(r.after.f1)}，${g.final.collisions} | ${g.chosen} | ${yuan(r.res.calls.filter((c) => c.kind !== 'merge').reduce((a, c) => a + equivCost(c.usage), 0))} |`)
  }
  L.push('')
}

// 增量
if (incRows.length) {
  L.push('## 4. 增量加卷')
  L.push('')
  L.push(`先用前两套卷首次归并，再传入三套卷 + existing。和 M0 一样：「挂对」严格 = 挂到的已有考点里多数题的金标准考点和这题相同；宽松 = 至少有一道同金标准考点的题。`)
  L.push('')
  L.push('| 配置 | 运行 | 前两套：考点数、ARI | 旧考点 id 和名字不变 | 旧题归属不变 | 第三套挂到已有考点 | 挂对（严格 / 宽松） | 新建考点 | 加卷那次的调用 | 加卷后整体 ARI、F1 |')
  L.push('|---|---|---|---|---|---|---|---|---|---|')
  const p3 = P49[2]
  for (const r of incRows) {
    const baseIds = new Map(r.base.points.map((p) => [p.id, p.name]))
    const addById = new Map(r.add.points.map((p) => [p.id, p]))
    const idsKept = [...baseIds.entries()].filter(([id, name]) => addById.get(id)?.name === name).length
    const oldQ = Object.entries(r.base.assignment)
    const oldKept = oldQ.filter(([q, p]) => r.add.assignment[q] === p).length
    const labelsOf = new Map<string, Map<string, number>>()
    for (const [q, p] of oldQ) {
      const l = goldOf.get(q)
      if (!l) continue
      const m = labelsOf.get(p) ?? new Map<string, number>()
      m.set(l, (m.get(l) ?? 0) + 1)
      labelsOf.set(p, m)
    }
    const major = (p: string) => [...(labelsOf.get(p) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    const oldIds = new Set(oldQ.map(([q]) => q))
    let n = 0
    let toExisting = 0
    let strict = 0
    let loose = 0
    for (const q of p3.questions) {
      if (oldIds.has(q.id)) continue
      n++
      const pid = r.add.assignment[q.id]
      if (!baseIds.has(pid)) continue
      toExisting++
      if (major(pid) === goldOf.get(q.id)) strict++
      if (labelsOf.get(pid)?.has(goldOf.get(q.id) ?? '')) loose++
    }
    const created = usedPoints(r.add.points).filter((p) => !baseIds.has(p.id)).map((p) => p.name)
    const sb = vsGold(r.base.assignment, P33)
    const sa = vsGold(r.add.assignment, P49)
    L.push(`| ${r.group} | ${r.label} | ${usedPoints(r.base.points).length} 个，${f3(sb.ari)} | ${idsKept}/${baseIds.size} | ${oldKept}/${oldQ.length} | ${toExisting}/${n} | ${strict} / ${loose} | ${created.length}${created.length ? '：' + created.join('、') : ''} | ${r.addCalls} | ${f3(sa.ari)}，${pct(sa.f1)} |`)
  }
  L.push('')
}

// 花费
const usage = llm.usage()
const real = usage.filter((u) => !u.cached)
L.push('## 5. 花费')
L.push('')
L.push('| 项目 | 数值 |')
L.push('|---|---|')
L.push(`| 这次运行的余额差（调用前 − 调用后，精度 ¥0.01） | ¥${spentByBalance.toFixed(2)} |`)
L.push(`| 这次运行客户端估算（按峰时价） | ¥${llm.spentYuan().toFixed(4)} |`)
L.push(`| 这次运行的模型调用 | ${usage.length} 次，命中本地缓存 ${usage.length - real.length} 次；真实请求 ${real.reduce((a, u) => a + u.requests, 0)} 个（含重试） |`)
L.push(`| 校验重试 | ${real.filter((u) => u.requests > 1).map((u) => `${u.step}×${u.requests}`).join('、') || '无'} |`)
L.push('')
L.push('注：余额是账户级的，别的代理同时调用时差额会偏大；重跑全部命中缓存时花费为 0。')
L.push('')

mkdirSync(ROOT + 'eval/reports', { recursive: true })
const notesPath = ROOT + 'eval/reports/m1a-merge.notes.md'
const notes = existsSync(notesPath) ? readFileSync(notesPath, 'utf8') : ''
writeFileSync(ROOT + 'eval/reports/m1a-merge.md', L.join('\n') + (notes ? '\n' + notes : ''))

mkdirSync(ROOT + '.data/eval', { recursive: true })
detail.rows = rows
detail.history = histRows
detail.replays = replays.map((r) => ({ remedy: r.remedy, granularity: r.res.granularity, points: r.res.points.map((p) => ({ name: p.name, n: p.questionIds.length })) }))
detail.inc = incRows.map((r) => ({ group: r.group, label: r.label, base: r.base.points.map((p) => p.name), add: r.add.points.map((p) => p.name) }))
detail.usage = usage
detail.spentByBalance = spentByBalance
writeFileSync(ROOT + '.data/eval/m1a-merge.json', JSON.stringify(detail, null, 1))
console.log(L.join('\n'))
if (failure) process.exitCode = 1

