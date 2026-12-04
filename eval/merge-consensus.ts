/** 从 12 月 1 日的独立回包复算。仅使用文件读取器，缺少匹配回包即停止。 */
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, statfsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { extract, llm, type LlmClient, type LlmJsonRequest, type Paper } from '@exam/core'
import { orderedLabels, summarize } from './merge-stability-eval.ts'
import { comparePartitions, mean, uniqueIds } from './metrics.ts'

export const dataDir = resolve(import.meta.dirname, '../.data/m4c')
const model = 'deepseek-flash'
const connection = { baseUrl: llm.PROVIDERS.deepseek.baseUrl }
const paperIds = ['2023-2024-1A', '2024-2025-1B', '2025-2026-1B']

export function checkSpace() {
  const { bavail, bsize } = statfsSync('/')
  if (bavail * bsize < 300 * 1024 ** 2) throw new Error('磁盘剩余不足 300 MB，已停止')
}

function copyInput(source: string, target: string) {
  if (existsSync(target)) return
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  copyFileSync(source, target, constants.COPYFILE_EXCL)
}

/** 原卷位置只用于对齐评分标注。模型始终只收到产品根据 papers 生成的请求。 */
export function algebraInputs(source?: string) {
  if (source) {
    copyInput(join(source, '.data/eval/m0-extract.json'), join(dataDir, 'm0-extract.json'))
    copyInput(join(source, 'fixtures/private/linear-algebra/gold-points.json'), join(dataDir, 'gold-points.json'))
  }
  const { extracted } = JSON.parse(readFileSync(join(dataDir, 'm0-extract.json'), 'utf8')) as { extracted: Paper[] }
  const { gold } = JSON.parse(readFileSync(join(dataDir, 'gold-points.json'), 'utf8')) as { gold: Record<string, Record<string, string[]>> }
  const byId: Record<string, string> = {}
  const papers = paperIds.map(id => {
    const paper = extracted.find(p => p.id === id)
    if (!paper || !gold[id]) throw new Error('缺少原评测的线代卷或标注')
    for (const [section, labels] of Object.entries(gold[id])) {
      const qs = paper.questions.filter(q => q.section === section)
      if (qs.length !== labels.length || new Set(qs.map(q => q.no)).size !== qs.length) throw new Error('标注与卷面位置不符')
      for (const q of qs) {
        if (!labels[q.no - 1]) throw new Error('题号超出标注范围')
        byId[q.id] = labels[q.no - 1]
      }
    }
    return paper
  })
  return [papers.slice(0, 2), papers].map((ps, i) => {
    const ids = uniqueIds(ps)
    if (ids.length !== [33, 49][i] || !ids.every(id => byId[id])) throw new Error('题集或标注覆盖已变化')
    return { name: `线代 ${ids.length} 题`, papers: ps, ids, gold: ids.map(id => byId[id]) }
  })
}

type QuestionSet = ReturnType<typeof algebraInputs>[number]
type Row = Parameters<typeof summarize>[0][number]
interface Sample {
  entry: llm.CacheEntry
  split?: llm.CacheEntry
  rawLabels: string[]
  names: string[]
  baseline: Row
}

/** 12 月 1 日峰时每百万 token 的输入、输出分别为 2 元和 8 元。 */
function historicalPrice(usage: { promptTokens: number; completionTokens: number }) {
  return (2 * usage.promptTokens + 8 * usage.completionTokens) / 1_000_000
}

function row(set: QuestionSet, result: extract.MergeResult): Row {
  if (result.granularity?.error || result.calls.some(c => c.failed)) throw new Error('缺少完全匹配的采样或拆分回包')
  return { labels: orderedLabels(set.ids, result.assignment), calls: result.calls.length,
    triggered: result.granularity!.before.triggered, costYuan: result.calls.reduce((sum, c) => sum + historicalPrice(c.usage), 0) }
}

async function readSamples(set: QuestionSet, source?: string): Promise<Sample[]> {
  const local = new llm.FileCache(join(dataDir, 'cache'))
  const original = source && new llm.FileCache(join(source, '.data/cache/llm'))
  const samples: Sample[] = []
  const seen = new Set<string>()
  for (const tag of ['a', 'b']) {
    for (let i = 1; i <= (set.ids.length === 33 ? 10 : 4); i++) {
      const stepSuffix = `m1a-${tag}${set.ids.length}-${i}`
      let first: llm.CacheEntry | undefined
      let split: llm.CacheEntry | undefined
      const reader: LlmClient = { async chatJson(req) {
        const key = llm.jsonCacheKey(connection, req, model)
        if (original) copyInput(original.pathFor(key), local.pathFor(key))
        const entry = await local.get(key)
        if (!entry || entry.model !== model || entry.step !== req.step || entry.promptVersion !== req.promptVersion) {
          throw new Error(`缺少与原请求指纹匹配的回包，${req.step}`)
        }
        if (req.step === 'merge_points:' + stepSuffix) first = entry
        if (req.step === 'merge_split:' + stepSuffix) split = entry
        return { data: req.validate(entry.raw), usage: entry.usage, cached: true, costYuan: 0 }
      } }
      const result = await extract.mergePoints(reader, set.papers, { stepSuffix, firstMergeSamples: 1 })
      const baseline = row(set, result)
      if (!first || seen.has(first.key)) throw new Error('独立首轮缺失或被重复计入')
      seen.add(first.key)
      const refs = set.ids.map((_, j) => 'q' + (j + 1))
      const raw = extract.makeMergeValidator(refs, [])(first.raw)
      const rawNames = new Map(raw.newPoints.map(p => [p.ref, extract.normalizePointName(p.name)]))
      const names = new Map(result.points.map(p => [p.id, p.name]))
      samples.push({ entry: first, split, baseline, rawLabels: refs.map(q => rawNames.get(raw.assign[q])!),
        names: baseline.labels.map(id => names.get(id)!) })
    }
  }
  return samples
}

type Method = '代表回包' | '同组投票' | '作答方式与方法词'
class MissingConsensusSplit extends Error {}

/** 只把步骤名映回相应的独立调用。提示词、题面或配置有变化，完整指纹也会不同。 */
async function runGroup(set: QuestionSet, group: Sample[], method: Method): Promise<Row> {
  const k = group.length
  if (method === '代表回包') {
    const scores = group.map(a => mean(group.map(b => comparePartitions(a.rawLabels, b.rawLabels).ari)))
    const chosen = group[scores.indexOf(Math.max(...scores))]
    const others = group.filter(s => s !== chosen)
    return { ...chosen.baseline, calls: chosen.baseline.calls + others.length,
      costYuan: chosen.baseline.costYuan + others.reduce((sum, s) => sum + historicalPrice(s.entry.usage), 0) }
  }
  const entries = new Map(group.map((s, i) => ['merge_points' + (i ? '#s' + (i + 1) : ''), s.entry]))
  let missingSplit = false
  const reader: LlmClient = { async chatJson<T>(req: LlmJsonRequest<T>) {
    const matches = (e: llm.CacheEntry) => llm.jsonCacheKey(connection, { ...req, step: e.step }, model) === e.key
    const entry = req.step === 'merge_split'
      ? group.flatMap(s => s.split ? [s.split] : []).find(matches) : entries.get(req.step)
    if (!entry || !matches(entry)) {
      if (req.step === 'merge_split') missingSplit = true
      throw new Error('共识请求没有相同输入的历史回包')
    }
    entries.delete(req.step)
    return { data: req.validate(entry.raw), usage: entry.usage, cached: true, costYuan: 0 }
  } }
  const result = await extract.mergePoints(reader, set.papers, method === '同组投票' ? { samples: k } : { firstMergeSamples: k })
  if (entries.size || result.calls.filter(c => c.kind === 'merge' && !c.failed).length !== k) throw new Error('历史独立回包不全')
  if (missingSplit) throw new MissingConsensusSplit('共识后需要拆分，组内没有相同请求的历史回包')
  return row(set, result)
}

function describeDisagreement(set: QuestionSet, samples: Sample[]) {
  const questions = new Map(set.papers.flatMap(p => p.questions.map(q => [q.id, q] as const)))
  const kind = set.ids.map(id => {
    const response = questions.get(id)!.response
    return response === 'blank' ? '填空' : response.startsWith('choice') ? '选择' : '大题'
  })
  const byType = new Map<string, { pairs: number; flips: number }>()
  const flips = set.ids.map(() => 0)
  const contested = []
  for (let i = 0; i < set.ids.length; i++) {
    for (let j = i + 1; j < set.ids.length; j++) {
      const n = samples.filter(s => s.baseline.labels[i] === s.baseline.labels[j]).length
      const changes = n * (samples.length - n)
      if (!changes) continue
      flips[i] += changes
      flips[j] += changes
      const type = [kind[i], kind[j]].sort().join('与')
      const count = byType.get(type) ?? { pairs: 0, flips: 0 }
      count.pairs++
      count.flips += changes
      byType.set(type, count)
      contested.push({ i: i + 1, j: j + 1, together: n, changes })
    }
  }
  console.log('分歧题对与翻转次数', Object.fromEntries(byType))
  console.log('最常翻转的题对', contested.sort((a, b) => b.changes - a.changes).slice(0, 8))
  for (const { i, count } of flips.map((count, i) => ({ i, count })).sort((a, b) => b.count - a.count).slice(0, 5)) {
    const names = new Map<string, number>()
    for (const s of samples) names.set(s.names[i], (names.get(s.names[i]) ?? 0) + 1)
    console.log(`第 ${i + 1} 题，${kind[i]}，翻转 ${count} 次`, [...names].sort((a, b) => b[1] - a[1]).slice(0, 3))
  }
}

function printRows(name: string, rows: Row[], gold: string[]) {
  const fixed = (n: number) => n.toFixed(3)
  console.log(name, '逐组考点数', rows.map(r => new Set(r.labels).size).join('、'),
    '金标 ARI', rows.map(r => fixed(comparePartitions(r.labels, gold).ari)).join('、'),
    '粒度触发', rows.filter(r => r.triggered).length, '原价均值 ¥' + mean(rows.map(r => r.costYuan)).toFixed(4))
  if (rows.length < 2) { console.log('只有一组，无法计算重复稳定性'); return }
  const s = summarize(rows, gold)
  console.log(`${s.pairs.length} 对，极差 ${s.range}，两两 ARI 均值/最低 ${fixed(s.meanAri)}/${fixed(s.minAri)}，` +
    `平均金标 ARI ${fixed(s.meanGoldAri!)}，数量区间内 ${s.inBand}/${rows.length}，${s.passed ? '达标' : '未达标'}`)
}

/** 每个对照中的两组三次调用全部独立。不同对照会复用回包，仅用于查分组次序的敏感度。 */
async function allDisjointTriples(set: QuestionSet, samples: Sample[]) {
  const triples: { mask: number; row: Row }[] = []
  let missing = 0
  for (let i = 0; i < samples.length; i++) for (let j = i + 1; j < samples.length; j++) for (let k = j + 1; k < samples.length; k++) {
    try {
      triples.push({ mask: (1 << i) | (1 << j) | (1 << k),
        row: await runGroup(set, [samples[i], samples[j], samples[k]], '作答方式与方法词') })
    } catch (e) {
      if (!(e instanceof MissingConsensusSplit)) throw e
      missing++
    }
  }
  const pairs = triples.flatMap((a, i) => triples.slice(i + 1).filter(b => !(a.mask & b.mask)).map(b => summarize([a.row, b.row], set.gold)))
  console.log(`穷举 ${triples.length + missing} 个三元组，其中 ${missing} 组缺拆分回包。${pairs.length} 种不重叠对照可完整评分，全部门槛通过 ${pairs.filter(p => p.passed).length} 种，` +
    `最低两两 ARI ${Math.min(...pairs.map(p => p.minAri)).toFixed(3)}，低于 0.80 有 ${pairs.filter(p => p.minAri < 0.8).length} 种，` +
    `最低两组金标均值 ${Math.min(...pairs.map(p => p.meanGoldAri!)).toFixed(3)}，低于 0.65 有 ${pairs.filter(p => p.meanGoldAri! < 0.65).length} 种`)
}

async function main() {
  const { values } = parseArgs({ options: { source: { type: 'string' } } })
  checkSpace()
  for (const set of algebraInputs(values.source)) {
    const samples = await readSamples(set, values.source)
    console.log(set.name, `共 ${samples.length} 个独立回包`)
    describeDisagreement(set, samples)
    printRows('单次含定向拆分', samples.map(s => s.baseline), set.gold)
    const usedByTriples = samples.slice(0, samples.length - samples.length % 3)
    printRows('K=3 主比较所用回包的单次基线', usedByTriples.map(s => s.baseline), set.gold)
    const half = samples.length / 2
    const interleaved = samples.slice(0, half).flatMap((s, i) => [s, samples[i + half]])
    for (const [order, sequence] of [['原序', samples], ['交错', interleaved]] as const) {
      for (const method of ['代表回包', '同组投票', '作答方式与方法词'] as const) {
        if (order === '交错' && method !== '作答方式与方法词') continue
        for (const k of [3, 5]) {
          const rows = []
          for (let i = 0; i + k <= sequence.length; i += k) rows.push(await runGroup(set, sequence.slice(i, i + k), method))
          printRows(`${order} ${method} K=${k}，余 ${sequence.length % k} 次`, rows, set.gold)
        }
      }
    }
    if (set.ids.length === 49) await allDisjointTriples(set, samples)
  }
  console.log('本次新增真实模型调用 0 次，花费 ¥0')
}

if (import.meta.main) await main()
