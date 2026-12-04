/** 首次归并的重复实测。从仓库根运行 node eval/merge-stability-eval.ts，输入与费用见 eval/reports/m4b-merge-stability.md。 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { extract, llm, type Paper } from '@exam/core'
import { DEFAULT_LIMITS } from '../server/src/config.ts'
import { readPack } from '../server/src/pack.ts'
import { readPublicFile } from '../server/src/public-courses/index.ts'
import { liveConnection, livePrice, selectModel, sol } from './live.ts'
import { comparePartitions, mean, okRange, pairwiseAgreement, uniqueIds } from './metrics.ts'

const root = join(import.meta.dirname, '..')
const dataDir = join(root, '.data/m4b')
const algebraIds = ['2023-2024-1A', '2024-2025-1B', '2025-2026-1B']

interface QuestionSet {
  name: string
  papers: Paper[]
  ids: string[]
  gold?: string[]
}

/** 沿用 M1-A 的题目去重和打分顺序，先校验覆盖再比较，缺题不能缩小分母。 */
export function orderedLabels(ids: string[], labels: Record<string, string>) {
  if (!ids.length || new Set(ids).size !== ids.length || Object.keys(labels).length !== ids.length
      || !ids.every(id => Object.hasOwn(labels, id) && labels[id])) {
    throw new Error('分组没有恰好覆盖题集')
  }
  return ids.map(id => labels[id])
}

function questionSet(name: string, papers: Paper[], expected: number, goldOf?: Map<string, string>): QuestionSet {
  const ids = uniqueIds(papers)
  if (ids.length !== expected) throw new Error(`${name} 的题集已变化，请先核对评测范围`)
  if (!goldOf) return { name, papers, ids }
  const gold = ids.map(id => {
    const label = goldOf.get(id)
    if (!label) throw new Error(`${name} 有题未标注`)
    return label
  })
  return { name, papers, ids, gold }
}

export function algebraSets() {
  const { extracted } = JSON.parse(readFileSync(join(dataDir, 'm0-extract.json'), 'utf8')) as { extracted: Paper[] }
  const fixture = join(root, 'fixtures/private/linear-algebra/gold-points.json')
  const { gold } = JSON.parse(readFileSync(existsSync(fixture) ? fixture : join(dataDir, 'gold-points.json'), 'utf8')) as {
    gold: Record<string, Record<string, string[]>>
  }
  // M0 已核对这 49 题的卷号、大题名和节内题号。直接用卷面位置取人工标注。
  const goldOf = new Map<string, string>()
  const papers = algebraIds.map(id => {
    const paper = extracted.find(p => p.id === id)
    if (!paper || !gold[id]) throw new Error('M0 抽取或金标准缺卷')
    for (const [section, labels] of Object.entries(gold[id])) {
      const questions = paper.questions.filter(q => q.section === section)
      if (questions.length !== labels.length || new Set(questions.map(q => q.no)).size !== labels.length) {
        throw new Error('线代卷的节内题数或题号与标注不符')
      }
      for (const q of questions) {
        const label = labels[q.no - 1]
        if (!label) throw new Error('线代卷的题号超出标注')
        goldOf.set(q.id, label)
      }
    }
    return paper
  })
  return [questionSet('线代 33 题', papers.slice(0, 2), 33, goldOf), questionSet('线代 49 题', papers, 49, goldOf)]
}

export async function historySet() {
  const bytes = readFileSync(join(root, 'server/assets/public-courses/modern-history.cpack'))
  const { mockPaperIds } = await readPublicFile(bytes)
  const pack = await readPack(bytes, DEFAULT_LIMITS)
  const papers = pack.papers.filter(p => mockPaperIds.includes(p.id))
  if (papers.length !== 2) throw new Error('近代史包的模拟卷已变化')
  const goldOf = new Map(pack.points.flatMap(p => p.questionIds.map(id => [id, p.id] as const)))
  const hasLabels = papers.some(p => p.questions.some(q => goldOf.has(q.id)))
  return questionSet('近代史 42 题', papers, 42, hasLabels ? goldOf : undefined)
}

interface RunRow {
  labels: string[]
  triggered: boolean
  remedyFailed?: boolean
  calls: number
  costYuan: number
}

export function summarize(rows: RunRow[], gold?: string[]) {
  const counts = rows.map(r => new Set(r.labels).size)
  const range = Math.max(...counts) - Math.min(...counts)
  const agreement = pairwiseAgreement(rows.map(r => r.labels))
  const goldCount = gold && new Set(gold).size
  const band = goldCount === undefined ? null : okRange(goldCount)
  const inBand = band && counts.filter(n => n >= band[0] && n <= band[1]).length
  const goldAris = gold ? rows.map(r => comparePartitions(r.labels, gold).ari) : null
  const meanGoldAri = goldAris && mean(goldAris)
  const failedRemedies = rows.filter(r => r.remedyFailed).length
  return {
    counts, range, ...agreement, goldCount, band, inBand, goldAris, meanGoldAri,
    triggered: rows.filter(r => r.triggered).length, failedRemedies, meanCalls: mean(rows.map(r => r.calls)),
    meanYuan: mean(rows.map(r => r.costYuan)),
    passed: !failedRemedies && range <= 3 && agreement.minAri >= 0.8
      && (inBand === null || inBand === rows.length) && (meanGoldAri === null || meanGoldAri >= 0.65),
  }
}

export function printSummary(name: string, summary: ReturnType<typeof summarize>) {
  const fixed = (x: number) => x.toFixed(3)
  const { counts, band, inBand, goldAris, meanGoldAri } = summary
  console.log(`${name}，逐次考点数 ${counts.join('、')}，极差 ${summary.range}`)
  if (band && goldAris && meanGoldAri !== null) {
    console.log(`金标准 ${summary.goldCount} 个，落在 ${band.join('–')} 个的有 ${inBand}/${counts.length} 次，逐次金标 ARI ${goldAris.map(fixed).join('、')}，平均 ${fixed(meanGoldAri)}`)
  } else console.log('本题集无参考标注，仅统计重复分析的一致度')
  console.log(`${summary.pairs.length} 对，ARI 平均/最低 ${fixed(summary.meanAri)}/${fixed(summary.minAri)}，同组对 F1 平均/最低 ${fixed(summary.meanF1)}/${fixed(summary.minF1)}`)
  console.log(`触发补救 ${summary.triggered} 次，其中失败 ${summary.failedRemedies} 次，平均 ${summary.meanCalls} 次请求、¥${summary.meanYuan.toFixed(4)}，${summary.passed ? '通过' : '未通过'}`)
}

function checkSpace() {
  const { bavail, bsize } = statfsSync('/')
  if (bavail * bsize < 150 * 1024 ** 2) throw new Error('磁盘剩余不足 150 MB，停止实测')
}

type Remedy = NonNullable<extract.GranularityOptions['remedy']>

/** 每次调用使用新的步骤后缀。评分标注不参与归并，重试和失败补救均从客户端用量入账。 */
export async function measureRun(client: Pick<llm.LlmClientExt, 'chatJson' | 'usage'>,
  set: Pick<QuestionSet, 'ids' | 'papers'>, remedy?: Remedy) {
  const suffix = 'm4b-' + randomUUID()
  const result = await extract.mergePoints(client, set.papers, {
    stepSuffix: suffix, ...(remedy && { granularity: { remedy } }),
  })
  const usage = client.usage().filter(c => c.step.includes(suffix))
  if (!usage.some(c => c.ok && c.requests > 0) || usage.some(c => c.cached)) {
    throw new Error('独立分析缺少真实请求或命中了本地缓存')
  }
  return {
    labels: orderedLabels(set.ids, result.assignment), points: Object.fromEntries(result.points.map(p => [p.id, p.name])),
    triggered: (result.granularity?.remedy ?? 'none') !== 'none', chosen: result.granularity?.chosen,
    remedyFailed: Boolean(result.granularity?.error),
    calls: usage.reduce((n, c) => n + c.requests, 0), costYuan: usage.reduce((n, c) => n + c.costYuan, 0),
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    runs33: { type: 'string', default: '10' }, runs49: { type: 'string', default: '5' },
    'runs-history': { type: 'string', default: '5' }, remedy: { type: 'string' },
  } })
  const repeats = [values.runs33, values.runs49, values['runs-history']].map(Number)
  if (repeats.some(n => !Number.isSafeInteger(n) || n < 0 || n === 1) || repeats.every(n => !n)) {
    throw new Error('每个题集至少重复两次，填 0 可跳过该题集')
  }
  const remedy = values.remedy
  if (remedy !== undefined && remedy !== 'off' && remedy !== 'split' && remedy !== 'resample') {
    throw new Error('补救方式可选 split、resample 或 off')
  }
  checkSpace()
  const sets: { set: QuestionSet; runs: number }[] = []
  if (repeats[0] || repeats[1]) {
    algebraSets().forEach((set, i) => { if (repeats[i]) sets.push({ set, runs: repeats[i] }) })
  }
  if (repeats[2]) sets.push({ set: await historySet(), runs: repeats[2] })
  const selected = selectModel(process.env.EVAL_PROVIDER, process.env.EVAL_MODEL, sol)
  const { key, base } = liveConnection(selected)
  const cap = process.env.EVAL_BUDGET_YUAN === undefined ? undefined : Number(process.env.EVAL_BUDGET_YUAN)
  if (cap !== undefined && (!Number.isFinite(cap) || cap <= 0)) throw new Error('评测额度须为正数')
  const batch = randomUUID()
  const dir = join(dataDir, batch)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const client = llm.createLlmClient({
    apiKey: key, baseUrl: base.href, provider: selected.provider, defaultModel: selected.model,
    prices: { [selected.model]: livePrice(selected) }, cacheDir: join(dir, 'cache'), budgetYuan: cap,
    fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error' }),
  })
  const version = extract.PROMPT_VERSIONS
  const config = { ...selected, merge: version.merge_points, split: version.merge_split, remedy: remedy ?? 'split' }
  console.log(`实测 ${selected.provider} / ${selected.model}，${config.merge}、${config.split}，补救 ${config.remedy}，明细 .data/m4b/${batch}`)
  let passed = true
  for (const { set, runs } of sets) {
    const rows = []
    for (let run = 1; run <= runs; run++) {
      checkSpace()
      const start = client.usage().length
      let row
      try {
        row = await measureRun(client, set, remedy)
        rows.push(row)
        console.log(`${set.name} 第 ${run}/${runs} 次，${new Set(row.labels).size} 个考点，${row.calls} 次请求，¥${row.costYuan.toFixed(4)}`)
      } finally {
        // 失败也记下实际请求和已计费用。客户端错误可能带原文，只保存数值。
        const usage = client.usage().slice(start).map(({ error: _error, ...counts }) => counts)
        writeFileSync(join(dir, `${set.ids.length}-${run}.json`), JSON.stringify({ config, run, ids: set.ids, gold: set.gold, row, usage }))
        if (!row) console.error(`中断前已记录 ${client.usage().reduce((n, c) => n + c.requests, 0)} 次请求，按用量 ¥${client.spentYuan().toFixed(6)}`)
      }
    }
    const summary = summarize(rows, set.gold)
    writeFileSync(join(dir, `${set.ids.length}-summary.json`), JSON.stringify({ config, name: set.name, ...summary }, null, 2))
    printSummary(set.name, summary)
    passed &&= summary.passed
  }
  console.log(`本次请求按用量合计 ¥${client.spentYuan().toFixed(6)}`)
  if (!passed) process.exitCode = 1
}

if (import.meta.main) {
  try { await main() } catch (error) {
    const status = error instanceof llm.LlmHttpError ? `HTTP ${error.status}` : undefined
    const msg = error instanceof Error ? error.message : '未知错误'
    console.error('评测中断，' + (status ?? llm.maskKey(llm.maskKey(msg, process.env.OPENAI_API_KEY ?? ''), process.env.DEEPSEEK_API_KEY ?? '')))
    process.exitCode = 2
  }
}
