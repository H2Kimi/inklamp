/**
 * M0 评测：逐题提取准确率、考点归并与金标准的一致率、多次归并的稳定性、增量加卷。
 * 运行：node eval/extract-eval.ts [--runs=3] [--samples=3] [--compare-thinking]
 * - 归并分两组：单次调用（samples=1）和多次采样取共识（samples=K），各跑 runs 次看稳定性
 * - 金标准：fixtures/private/linear-algebra/papers.json + gold-points.json（只在本地）
 * - 全部走缓存（.data/cache/llm），重跑不花钱；归并每次换 step 后缀绕过缓存
 * - 花费：调用前后 GET /user/balance 算差额，超过 ¥2 立刻停
 * - 报告写到 eval/reports/m0-extract.md（只写指标和考点名，不贴题干）；明细 JSON 写到 .data/eval/（不进仓库）
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createLlmClient } from '../packages/core/src/llm/index.ts'
import type { LlmClientExt, ThinkingMode } from '../packages/core/src/llm/index.ts'
import { extractPaper, mergePoints, normalizeStem, stripSectionNo, PROMPT_VERSIONS } from '../packages/core/src/extract/index.ts'
import type { ExamPoint, Paper, ResponseType } from '../packages/core/src/types.ts'
import { renderPaperText, type FixturePaper } from './render.ts'
import { comparePartitions, greedyMatch, mean, pct, stemSimilarity, type PairStats } from './metrics.ts'

const ROOT = new URL('..', import.meta.url).pathname
const LIMIT_YUAN = 2
const MODEL = 'deepseek-flash'
const args = process.argv.slice(2)
const RUNS = Number(args.find((a) => a.startsWith('--runs='))?.split('=')[1] ?? 3)
const COMPARE_THINKING = args.includes('--compare-thinking')
const SAMPLES = Number(args.find((a) => a.startsWith('--samples='))?.split('=')[1] ?? 3)

process.loadEnvFile(ROOT + '.env')
const BASE_URL = process.env.DEEPSEEK_BASE_URL ?? ''
const API_KEY = process.env.DEEPSEEK_API_KEY ?? ''
if (!BASE_URL || !API_KEY) throw new Error('.env 里缺 DEEPSEEK_BASE_URL 或 DEEPSEEK_API_KEY')

/* ------------------------------ 金标准 ------------------------------ */

const fixture = JSON.parse(readFileSync(ROOT + 'fixtures/private/linear-algebra/papers.json', 'utf8')) as { papers: FixturePaper[] }
const goldPoints = JSON.parse(readFileSync(ROOT + 'fixtures/private/linear-algebra/gold-points.json', 'utf8')) as {
  gold: Record<string, Record<string, string[]>>
}

interface GoldQ {
  key: string
  paperId: string
  head: string
  kind: string
  no: number
  score: number
  stem: string
  options?: string[]
  label: string
}

const goldByPaper = new Map<string, GoldQ[]>()
for (const p of fixture.papers) {
  const list: GoldQ[] = []
  for (const sec of p.sections) {
    const labels = goldPoints.gold[p.id]?.[sec.head]
    if (!labels || labels.length !== sec.questions.length) throw new Error(`金标准考点和题数对不上：${p.id} ${sec.head}`)
    sec.questions.forEach((q, i) => {
      list.push({
        key: `${p.id}#${sec.head}#${q.no}`, paperId: p.id, head: sec.head, kind: sec.kind, no: q.no,
        score: q.score, stem: q.stem, ...(q.options ? { options: q.options } : {}), label: labels[i],
      })
    })
  }
  goldByPaper.set(p.id, list)
}
const allGold = fixture.papers.flatMap((p) => goldByPaper.get(p.id)!)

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
  budgetYuan: LIMIT_YUAN,
  log: (m) => console.error('[llm]', m),
})

async function guard(phase: string) {
  const now = await balanceYuan()
  const spent = balanceBefore - now
  console.error(`[花费] ${phase} 后：余额差 ¥${spent.toFixed(2)}，估算 ¥${llm.spentYuan().toFixed(4)}`)
  if (spent > LIMIT_YUAN || llm.spentYuan() > LIMIT_YUAN) {
    throw new Error(`花费超过 ¥${LIMIT_YUAN}（余额差 ¥${spent.toFixed(2)}），停止`)
  }
}

/* ------------------------------ 1. 逐题提取 ------------------------------ */

const EXPECTED_RESPONSE: Record<string, ResponseType> = {
  choice: 'choice_single',
  blank: 'blank',
  calc: 'math_steps',
  proof: 'proof',
}
const goldText = (g: GoldQ) => g.stem + (g.options ? '|' + g.options.join('|') : '')
const predText = (q: Paper['questions'][number]) => q.stem + (q.options ? '|' + q.options.join('|') : '')
const sameSection = (a: string, b: string) => normalizeStem(a) === normalizeStem(b) || stripSectionNo(a) === stripSectionNo(b)

interface PaperEval {
  paperId: string
  goldCount: number
  predCount: number
  matched: number
  scoreOk: number
  sectionOk: number
  noOk: number
  responseOk: number
  choiceTotal: number
  optionsOk: number
  stemExact: number
  stemSimMean: number
  sumScore: number
  scoreCheck: Paper['scoreCheck']
  yearOk: boolean
  codeOk: boolean
  kindOk: boolean
  sectionCountGold: number
  sectionCountPred: number
  responseConfusion: Record<string, number>
}

/** goldKey → 提取出来的题 id */
const goldToPred = new Map<string, string>()

function evalPaper(fp: FixturePaper, paper: Paper): PaperEval {
  const gold = goldByPaper.get(fp.id)!
  const pred = paper.questions
  const { match, sim } = greedyMatch(gold.map(goldText), pred.map(predText), 0.5)
  const e: PaperEval = {
    paperId: fp.id, goldCount: gold.length, predCount: pred.length, matched: 0, scoreOk: 0, sectionOk: 0, noOk: 0,
    responseOk: 0, choiceTotal: 0, optionsOk: 0, stemExact: 0, stemSimMean: 0,
    sumScore: pred.reduce((a, q) => a + q.score, 0), scoreCheck: paper.scoreCheck,
    yearOk: paper.year === fp.id.slice(0, 9), codeOk: paper.code === fp.paperCode, kindOk: paper.kind === 'final',
    sectionCountGold: fp.sections.length, sectionCountPred: new Set(pred.map((q) => q.section)).size,
    responseConfusion: {},
  }
  const sims: number[] = []
  gold.forEach((g, i) => {
    if (g.kind === 'choice') e.choiceTotal++
    const j = match[i]
    sims.push(j >= 0 ? sim[i] : 0)
    if (j < 0) return
    const q = pred[j]
    goldToPred.set(g.key, q.id)
    e.matched++
    if (q.score === g.score) e.scoreOk++
    if (sameSection(q.section, g.head)) e.sectionOk++
    if (q.no === g.no) e.noOk++
    const exp = EXPECTED_RESPONSE[g.kind]
    if (q.response === exp) e.responseOk++
    else e.responseConfusion[`${exp}→${q.response}`] = (e.responseConfusion[`${exp}→${q.response}`] ?? 0) + 1
    if (g.options) {
      const ok = q.options?.length === g.options.length && g.options.every((o, k) => normalizeStem(o) === normalizeStem(q.options![k]))
      if (ok) e.optionsOk++
    }
    if (normalizeStem(q.stem) === normalizeStem(g.stem)) e.stemExact++
  })
  e.stemSimMean = mean(sims)
  return e
}

/* ------------------------------ 2/3. 归并 ------------------------------ */

interface RunEval {
  label: string
  points: number
  vsGold: PairStats
  covered: number
}

function labelsFor(assignment: Record<string, string>, golds: GoldQ[]): { pred: string[]; gold: string[]; covered: number } {
  const pred: string[] = []
  const gold: string[] = []
  for (const g of golds) {
    const qid = goldToPred.get(g.key)
    const pid = qid ? assignment[qid] : undefined
    if (!pid) continue
    pred.push(pid)
    gold.push(g.label)
  }
  return { pred, gold, covered: pred.length }
}

function pointTable(points: ExamPoint[], assignment: Record<string, string>): string[] {
  // 每个考点：题数、出现卷数、合计分、分层、对应的金标准考点（多数）
  const goldOf = new Map<string, string>()
  for (const g of allGold) {
    const qid = goldToPred.get(g.key)
    if (qid) goldOf.set(qid, g.label)
  }
  const rows = points
    .filter((p) => p.questionIds.length > 0)
    .sort((a, b) => b.stats.totalScore - a.stats.totalScore)
    .map((p) => {
      const labels = new Map<string, number>()
      for (const [qid, pid] of Object.entries(assignment)) {
        if (pid !== p.id) continue
        const l = goldOf.get(qid) ?? '（未对齐）'
        labels.set(l, (labels.get(l) ?? 0) + 1)
      }
      const gl = [...labels.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l}×${n}`).join('、')
      return `| ${p.name} | ${p.questionIds.length} | ${p.stats.papersHit}/${p.stats.papersTotal} | ${p.stats.totalScore} | ${p.tier} | ${gl} |`
    })
  return ['| 模型考点 | 题数 | 出现卷数 | 合计分 | 分层 | 金标准考点（题数） |', '|---|---|---|---|---|---|', ...rows]
}

function goldSplitTable(assignment: Record<string, string>, points: ExamPoint[]): string[] {
  const nameOf = new Map(points.map((p) => [p.id, p.name]))
  const byLabel = new Map<string, Map<string, number>>()
  for (const g of allGold) {
    const qid = goldToPred.get(g.key)
    const pid = qid ? assignment[qid] : undefined
    const name = pid ? nameOf.get(pid) ?? pid : '（未对齐）'
    const m = byLabel.get(g.label) ?? new Map<string, number>()
    m.set(name, (m.get(name) ?? 0) + 1)
    byLabel.set(g.label, m)
  }
  const rows = [...byLabel.entries()].map(([label, m]) => {
    const parts = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n}×${c}`)
    const flag = m.size > 1 ? '拆开' : ''
    return `| ${label} | ${[...m.values()].reduce((a, b) => a + b, 0)} | ${parts.join('、')} | ${flag} |`
  })
  return ['| 金标准考点 | 题数 | 被归到的模型考点 | 备注 |', '|---|---|---|---|', ...rows]
}

/* ------------------------------ 主流程 ------------------------------ */

const report: string[] = []
const detail: Record<string, unknown> = {}
const startedAt = new Date()
let failure = ''

let paperEvals: PaperEval[] = []
let extracted: Paper[] = []
interface RunCfg {
  group: string
  label: string
  thinking: ThinkingMode
  samples: number
  suffix: string
}
const mkRuns = (group: string, thinking: ThinkingMode, samples: number, tag: string): RunCfg[] =>
  Array.from({ length: RUNS }, (_, i) => ({ group, label: `${group} #${i + 1}`, thinking, samples, suffix: `${tag}${i + 1}` }))
const GROUP_SINGLE = '单次'
const GROUP_CONS = `共识×${SAMPLES}`
const runConfigs: RunCfg[] = [
  ...mkRuns(GROUP_SINGLE, 'disabled', 1, 'm0-run'),
  // 共识组第 1 次采样和单次组同一个缓存键（同样的提示词），省掉重复调用；第 2、3 次采样是独立的新调用
  ...(SAMPLES > 1 ? mkRuns(GROUP_CONS, 'disabled', SAMPLES, 'm0-run') : []),
  ...(COMPARE_THINKING ? mkRuns('思考 high', 'high', 1, 'm0-think-run') : []),
]
const groups = [...new Set(runConfigs.map((c) => c.group))]
const incModes = [
  { label: GROUP_SINGLE, samples: 1, tag: 'm0-inc' },
  ...(SAMPLES > 1 ? [{ label: GROUP_CONS, samples: SAMPLES, tag: 'm0-inc' }] : []),
]
const runs: { cfg: RunCfg; points: ExamPoint[]; assignment: Record<string, string> }[] = []
type MergeOut = { points: ExamPoint[]; assignment: Record<string, string> }
const incs: { label: string; base: MergeOut; add: MergeOut }[] = []

try {
  // 1. 提取
  extracted = await Promise.all(
    fixture.papers.map((p) => extractPaper(llm, { sourceId: p.id, fileName: p.file, text: renderPaperText(p) })),
  )
  paperEvals = fixture.papers.map((p, i) => evalPaper(p, extracted[i]))
  await guard('提取')

  // 2. 归并：多次（每次换 step 后缀绕过缓存）
  for (const cfg of runConfigs) {
    const r = await mergePoints(llm, extracted, { stepSuffix: cfg.suffix, thinking: cfg.thinking, samples: cfg.samples })
    runs.push({ cfg, ...r })
    await guard(`归并 ${cfg.label}`)
  }

  // 3. 增量：先用前两套卷归并，再加入第三套
  for (const m of incModes) {
    const base = await mergePoints(llm, extracted.slice(0, 2), { stepSuffix: `${m.tag}-base`, samples: m.samples })
    const add = await mergePoints(llm, extracted, { existing: base.points, stepSuffix: `${m.tag}-add`, samples: m.samples })
    incs.push({ label: m.label, base, add })
    await guard(`增量 ${m.label}`)
  }
} catch (e) {
  failure = (e as Error).message
  console.error('[中止]', failure)
}

const balanceAfter = await balanceYuan()
const spentByBalance = balanceBefore - balanceAfter

/* ------------------------------ 写报告 ------------------------------ */

const usage = llm.usage()
const real = usage.filter((u) => !u.cached)
report.push('# M0 评测：逐题提取与考点归并（线性代数 3 套卷）')
report.push('')
report.push(`- 运行时间：${startedAt.toISOString()}（北京时间 ${new Date(startedAt.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')}）`)
report.push(`- 模型：${MODEL}；提取与归并都关思考（thinking disabled）、temperature 0；归并跑「单次」和「共识×${SAMPLES}」两组，每组 ${RUNS} 次`)
report.push(`- 提示词版本：${PROMPT_VERSIONS.extract_paper}、${PROMPT_VERSIONS.merge_points}`)
report.push('- 输入：金标准 papers.json 经 eval/render.ts 渲染成仿 docx 读出的纯文字（卷头、得分表、大题说明、题号、选项、$LaTeX$）；这一轮不经过 ingest')
report.push('- 金标准：3 套卷 49 题，每套 100 分；gold-points.json 人工标注 17 个考点')
if (failure) report.push(`- **中途停止**：${failure}`)
report.push('')

// 速览
const sum = (f: (e: PaperEval) => number) => paperEvals.reduce((a, e) => a + f(e), 0)
const G = allGold.length
const runStats = runs.map((r) => {
  const l = labelsFor(r.assignment, allGold)
  const ev: RunEval = { label: r.cfg.label, points: r.points.filter((p) => p.questionIds.length).length, vsGold: comparePartitions(l.pred, l.gold), covered: l.covered }
  return { group: r.cfg.group, ...ev }
})
function stabilityOf(group: typeof runs) {
  const out: { a: string; b: string; s: PairStats }[] = []
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      const li = labelsFor(group[i].assignment, allGold)
      const lj = labelsFor(group[j].assignment, allGold)
      out.push({ a: group[i].cfg.label, b: group[j].cfg.label, s: comparePartitions(li.pred, lj.pred) })
    }
  }
  return out
}
const stabByGroup = new Map(groups.map((g) => [g, stabilityOf(runs.filter((r) => r.cfg.group === g))]))
const nameStability = (g: string) => {
  const sets = runs.filter((r) => r.cfg.group === g).map((r) => new Set(r.points.filter((p) => p.questionIds.length).map((p) => p.name)))
  if (sets.length < 2) return ''
  const inter = [...sets[0]].filter((n) => sets.every((s) => s.has(n)))
  const union = new Set(sets.flatMap((s) => [...s]))
  return `${inter.length}/${union.size}`
}

if (paperEvals.length) {
  report.push('## 速览')
  report.push('')
  report.push('| 指标 | 结果 |')
  report.push('|---|---|')
  report.push(`| 题数 | 提取 ${sum((e) => e.predCount)} / 金标准 ${G}；对齐上 ${sum((e) => e.matched)} 题 |`)
  report.push(`| 分值正确 | ${sum((e) => e.scoreOk)}/${G}（${pct(sum((e) => e.scoreOk) / G)}） |`)
  report.push(`| 大题归属正确 | ${sum((e) => e.sectionOk)}/${G}（${pct(sum((e) => e.sectionOk) / G)}） |`)
  report.push(`| 题号正确 | ${sum((e) => e.noOk)}/${G}（${pct(sum((e) => e.noOk) / G)}） |`)
  report.push(`| 作答方式正确 | ${sum((e) => e.responseOk)}/${G}（${pct(sum((e) => e.responseOk) / G)}） |`)
  report.push(`| 每卷总分核对 | ${paperEvals.map((e) => `${e.scoreCheck.actual}/${e.scoreCheck.expected ?? '?'}${e.scoreCheck.ok ? ' ✓' : ' ✗'}`).join('、')} |`)
  report.push(`| 题干规范化后与金标准逐字一致 | ${sum((e) => e.stemExact)}/${G}（${pct(sum((e) => e.stemExact) / G)}），平均相似度 ${pct(mean(paperEvals.map((e) => e.stemSimMean)))} |`)
  for (const g of groups) {
    const gr = runStats.filter((r) => r.group === g)
    if (!gr.length) continue
    report.push(`| 归并 vs 金标准（${g}，${gr.length} 次平均） | Rand ${pct(mean(gr.map((r) => r.vsGold.rand)))}，ARI ${mean(gr.map((r) => r.vsGold.ari)).toFixed(3)}，同组对 F1 ${pct(mean(gr.map((r) => r.vsGold.f1)))}；考点数 ${gr.map((r) => r.points).join('/')}（金标准 17） |`)
    const st = stabByGroup.get(g) ?? []
    if (st.length) {
      report.push(`| 归并稳定性（${g}，两两） | Rand ${st.map((x) => pct(x.s.rand)).join('、')}；ARI ${st.map((x) => x.s.ari.toFixed(3)).join('、')}；考点名完全相同 ${nameStability(g)} |`)
    }
  }
  report.push('')
}

if (paperEvals.length) {
  report.push('## 1. 逐题提取')
  report.push('')
  report.push('题目对齐：用规范化题干（含选项）的字符二元组相似度贪心一对一配对，阈值 0.5。')
  report.push('')
  report.push('| 卷 | 题数（提取/金标准） | 对齐 | 分值对 | 大题对 | 题号对 | 作答方式对 | 选项全对 | 题干逐字一致 | 平均相似度 | 大题数 | 总分核对 | 学年/编号/类型 |')
  report.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const e of paperEvals) {
    report.push(
      `| ${e.paperId} | ${e.predCount}/${e.goldCount} | ${e.matched} | ${e.scoreOk} | ${e.sectionOk} | ${e.noOk} | ${e.responseOk} | ${e.optionsOk}/${e.choiceTotal} | ${e.stemExact} | ${pct(e.stemSimMean)} | ${e.sectionCountPred}/${e.sectionCountGold} | ${e.scoreCheck.actual}/${e.scoreCheck.expected ?? '?'} ${e.scoreCheck.ok ? '✓' : '✗'} | ${e.yearOk ? '✓' : '✗'}/${e.codeOk ? '✓' : '✗'}/${e.kindOk ? '✓' : '✗'} |`,
    )
  }
  const conf = paperEvals.flatMap((e) => Object.entries(e.responseConfusion))
  if (conf.length) {
    report.push('')
    report.push(`作答方式不一致：${conf.map(([k, n]) => `${k} ×${n}`).join('；')}（金标准按大题类型映射：选择→choice_single、填空→blank、计算/解答→math_steps、证明→proof）`)
  }
  report.push('')
}

if (runs.length) {
  report.push('## 2. 考点归并')
  report.push('')
  report.push('与金标准比较「两道题是否同组」：Rand 指数 = 关系一致的题对占比（49 题共 1176 对，大部分是「不同组」，所以 Rand 天然偏高）；')
  report.push('ARI 扣掉随机分组的期望（0≈随机，1=完全一致）；同组对 P/R/F1 只看「同组」的题对，更能反映合并/拆分错误。')
  report.push(`「单次」= 一次调用直接出结果；「共识×${SAMPLES}」= 同样的提示词独立问 ${SAMPLES} 次，按两题同组的票数做平均连接聚类（过半数才算同组），考点名取多数票。`)
  report.push('')
  report.push('| 运行 | 考点数 | 对齐题数 | Rand | ARI | 同组对精确率 | 同组对召回率 | F1 |')
  report.push('|---|---|---|---|---|---|---|---|')
  for (const r of runStats) {
    report.push(`| ${r.label} | ${r.points} | ${r.covered} | ${pct(r.vsGold.rand)} | ${r.vsGold.ari.toFixed(3)} | ${pct(r.vsGold.precision)} | ${pct(r.vsGold.recall)} | ${pct(r.vsGold.f1)} |`)
  }
  report.push('')
  report.push('### 稳定性（同一配置多次运行两两比较）')
  report.push('')
  report.push('| 对比 | Rand | ARI | 同组对 F1 |')
  report.push('|---|---|---|---|')
  for (const g of groups) for (const x of stabByGroup.get(g) ?? []) report.push(`| ${x.a} vs ${x.b} | ${pct(x.s.rand)} | ${x.s.ari.toFixed(3)} | ${pct(x.s.f1)} |`)
  report.push('')
  report.push(`考点名在各次运行里完全相同的个数 / 并集：${groups.map((g) => `${g} ${nameStability(g)}`).join('；')}`)
  report.push('')
  // 考点表：展示推荐配置（有共识组就用共识组）的第 1 次
  const showGroup = groups.includes(GROUP_CONS) ? GROUP_CONS : groups[0]
  const r0 = runs.find((r) => r.cfg.group === showGroup) ?? runs[0]
  report.push(`### 考点表（${r0.cfg.label}）`)
  report.push('')
  report.push(...pointTable(r0.points, r0.assignment))
  report.push('')
  report.push(`### 金标准考点被归到哪里（${r0.cfg.label}）`)
  report.push('')
  report.push(...goldSplitTable(r0.assignment, r0.points))
  report.push('')
}

if (incs.length) {
  report.push('## 3. 增量加卷')
  report.push('')
  report.push(`先用前两套卷（${fixture.papers[0].id}、${fixture.papers[1].id}）归并，再传入三套卷 + existing（旧考点）。`)
  report.push('「挂对」：严格 = 挂到的已有考点里多数题的金标准考点和这题相同；宽松 = 挂到的已有考点里至少有一道同金标准考点的题。')
  report.push('')
  const goldOf = new Map<string, string>()
  for (const g of allGold) {
    const qid = goldToPred.get(g.key)
    if (qid) goldOf.set(qid, g.label)
  }
  const p3 = fixture.papers[2]
  const p3Gold = goldByPaper.get(p3.id)!
  const rows: string[][] = []
  const wrongLines: string[] = []
  for (const { label, base, add } of incs) {
    const baseIds = new Map(base.points.map((p) => [p.id, p.name]))
    const addById = new Map(add.points.map((p) => [p.id, p]))
    const idsKept = [...baseIds.entries()].filter(([id, name]) => addById.get(id)?.name === name).length
    const oldQ = Object.entries(base.assignment)
    const oldKept = oldQ.filter(([q, p]) => add.assignment[q] === p).length
    const labelsOfBase = new Map<string, Map<string, number>>()
    for (const [q, p] of oldQ) {
      const l = goldOf.get(q)
      if (!l) continue
      const m = labelsOfBase.get(p) ?? new Map<string, number>()
      m.set(l, (m.get(l) ?? 0) + 1)
      labelsOfBase.set(p, m)
    }
    const majority = (p: string) => [...(labelsOfBase.get(p) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    const oldLabels = new Set(oldQ.map(([q]) => goldOf.get(q)).filter(Boolean))
    let aligned = 0
    let toExisting = 0
    let strictOk = 0
    let looseOk = 0
    let shouldAttach = 0
    const newPointNames = new Set<string>()
    const wrong: string[] = []
    for (const g of p3Gold) {
      const qid = goldToPred.get(g.key)
      if (!qid) continue
      aligned++
      if (oldLabels.has(g.label)) shouldAttach++
      const pid = add.assignment[qid]
      if (baseIds.has(pid)) {
        toExisting++
        if (majority(pid) === g.label) strictOk++
        if (labelsOfBase.get(pid)?.has(g.label)) looseOk++
        else wrong.push(`${g.label} → ${baseIds.get(pid)}`)
      } else {
        newPointNames.add(addById.get(pid)?.name ?? pid)
        wrong.push(`${g.label} → 新建「${addById.get(pid)?.name ?? pid}」`)
      }
    }
    const lb = labelsFor(base.assignment, allGold.filter((g) => g.paperId !== p3.id))
    const la = labelsFor(add.assignment, allGold)
    const sb = comparePartitions(lb.pred, lb.gold)
    const sa = comparePartitions(la.pred, la.gold)
    rows.push([
      label,
      `${base.points.length} 个；ARI ${sb.ari.toFixed(3)}，F1 ${pct(sb.f1)}`,
      `${idsKept}/${baseIds.size}`,
      `${oldKept}/${oldQ.length}`,
      `${toExisting}/${aligned}（应挂 ${shouldAttach}）`,
      `${strictOk}/${aligned}`,
      `${looseOk}/${aligned}`,
      `${add.points.length - base.points.length}${newPointNames.size ? '：' + [...newPointNames].join('、') : ''}`,
      `ARI ${sa.ari.toFixed(3)}，F1 ${pct(sa.f1)}`,
    ])
    if (wrong.length) wrongLines.push(`- ${label}：${wrong.join('；')}`)
    ;(detail.incremental as Record<string, unknown> | undefined) ??= {}
    ;(detail.incremental as Record<string, unknown>)[label] = { idsKept, total: baseIds.size, oldKept, oldTotal: oldQ.length, toExisting, aligned, strictOk, looseOk, wrong }
  }
  report.push('| 模式 | 前两套归并（考点数、vs 金标准） | 旧考点 id 和名字不变 | 旧题归属不变 | 第三套挂到已有考点 | 挂对（严格） | 挂对（宽松） | 新建考点 | 加卷后整体 vs 金标准 |')
  report.push('|---|---|---|---|---|---|---|---|---|')
  for (const r of rows) report.push(`| ${r.join(' | ')} |`)
  if (wrongLines.length) {
    report.push('')
    report.push('没挂对的（金标准考点 → 实际归到）：')
    report.push(...wrongLines)
  }
  report.push('')
}

// 花费
const tok = (k: 'promptTokens' | 'completionTokens' | 'cachedPromptTokens' | 'reasoningTokens') => real.reduce((a, u) => a + u[k], 0)
report.push('## 4. 花费')
report.push('')
report.push('| 项目 | 数值 |')
report.push('|---|---|')
report.push(`| 余额差（调用前 − 调用后，精度 ¥0.01） | ¥${spentByBalance.toFixed(2)} |`)
report.push(`| 客户端估算（按峰时价，偏高） | ¥${llm.spentYuan().toFixed(4)} |`)
report.push(`| 这次运行的模型调用 | ${usage.length} 次，其中命中本地缓存 ${usage.length - real.length} 次；真实请求 ${real.reduce((a, u) => a + u.requests, 0)} 个（含重试） |`)
report.push(`| 真实请求 tokens | 输入 ${tok('promptTokens')}（服务端缓存命中 ${tok('cachedPromptTokens')}），输出 ${tok('completionTokens')}（其中思考 ${tok('reasoningTokens')}） |`)
report.push(`| 校验重试 | ${real.filter((u) => u.requests > 1).map((u) => `${u.step}×${u.requests}`).join('、') || '无'} |`)
report.push('')
report.push('注：余额是账户级的，其他模块同时调用时差额会偏大；本报告重跑时全部命中缓存，花费为 0。')
report.push('')

mkdirSync(ROOT + 'eval/reports', { recursive: true })
const notesPath = ROOT + 'eval/reports/m0-extract.notes.md'
let notes = ''
try {
  notes = readFileSync(notesPath, 'utf8')
} catch {}
writeFileSync(ROOT + 'eval/reports/m0-extract.md', report.join('\n') + (notes ? '\n' + notes : ''))

// 明细（含题干）只写到 .data，不进仓库
mkdirSync(ROOT + '.data/eval', { recursive: true })
writeFileSync(
  ROOT + '.data/eval/m0-extract.json',
  JSON.stringify({ paperEvals, extracted, runs, incs, usage, spentByBalance, detail }, null, 1),
)
console.log(report.join('\n'))
if (failure) process.exitCode = 1
