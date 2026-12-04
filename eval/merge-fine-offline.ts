/** 只读历史回包。只在同批次内取不重叠的 K 份。新提示词没有历史答案时，只估计复核范围。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { extract, llm, type LlmClient, type LlmJsonRequest } from '@exam/core'
import { findFinePairs, type FinePair } from '../packages/core/src/extract/join.ts'
import { wordPairs } from '../packages/core/src/extract/method-evidence.ts'
import { fineSets, type FineSet } from './merge-fine-inputs.ts'
import { orderedLabels, summarize } from './merge-stability-eval.ts'
import { comparePartitions, mean } from './metrics.ts'

async function loadSamples(set: FineSet, dir: string, old: boolean) {
  const n = set.ids.length
  const refs = set.ids.map((_, i) => 'q' + (i + 1))
  const cache = new llm.FileCache(old ? dir : join(dir, 'cache'))
  const model = old ? 'deepseek-flash' : 'gpt-6.2-sol'
  const connection: llm.CacheConnection = old ? { baseUrl: llm.PROVIDERS.deepseek.baseUrl }
    : { provider: 'openai', baseUrl: llm.PROVIDERS.openai.baseUrl }
  const entries: extract.RawMerge[] = []
  const seen = new Set<string>()
  const batches: { steps: string[]; labels?: string[] }[] = []
  if (old) {
    for (const tag of ['a', 'b']) for (let i = 1; i <= (n === 33 ? 10 : 4); i++) batches.push({ steps: [`merge_points:m1a-${tag}${n}-${i}`] })
  } else {
    for (let i = 1; i <= (n === 33 ? 10 : 5); i++) {
      const record = JSON.parse(readFileSync(join(dir, `${n}-${i}.json`), 'utf8'))
      if (record.ids.join() !== set.ids.join() || record.samples !== 3 || record.usage.length !== 3
          || record.row.degraded || record.row.remedyFailed) throw new Error('历史组的输入或执行路径不符')
      const steps = (record.usage as llm.UsageRecord[]).map(c => {
        if (!c.ok || c.cached || !c.requests) throw new Error('历史组缺少独立请求')
        return c.step
      })
      const first = steps.find(s => !s.includes('#'))!
      batches.push({ steps: [first, first + '#s2', first + '#s3'], labels: record.row.labels })
      if (!batches.at(-1)!.steps.every(s => steps.includes(s))) throw new Error('旧组三次采样编号不全')
    }
  }
  for (const batch of batches) {
    const group: extract.RawMerge[] = []
    for (const step of batch.steps) {
      const reader: LlmClient = { async chatJson<T>(req: LlmJsonRequest<T>) {
        const key = llm.jsonCacheKey(connection, { ...req, step }, model)
        const entry = await cache.get(key)
        if (!entry || entry.step !== step || entry.model !== model || seen.has(key)) throw new Error(`历史请求不匹配 ${step}`)
        seen.add(key)
        group.push(extract.makeMergeValidator(refs, [])(entry.raw))
        return { data: req.validate(entry.raw), usage: entry.usage, cached: true, costYuan: 0 }
      } }
      await extract.mergePoints(reader, set.papers, { firstMergeSamples: 1, granularity: false })
    }
    if (batch.labels) {
      const qs = set.ids.map(id => set.papers.flatMap(p => p.questions).find(q => q.id === id)!)
      const consensus = extract.consensusMerge(group, refs, qs)
      if (comparePartitions(orderedLabels(refs, consensus.assign), batch.labels).ari !== 1) throw new Error('重算分组与原组不符')
    }
    entries.push(...group)
  }
  return entries
}

async function deepseekDefault(set: FineSet, dir: string) {
  const cache = new llm.FileCache(dir)
  const model = 'deepseek-flash'
  const reader: LlmClient = { async chatJson(req) {
    const key = llm.jsonCacheKey({ baseUrl: llm.PROVIDERS.deepseek.baseUrl }, req, model)
    const entry = await cache.get(key)
    if (!entry || entry.step !== req.step || entry.model !== model || entry.promptVersion !== req.promptVersion) throw new Error('默认配置缺少历史回包')
    return { data: req.validate(entry.raw), usage: entry.usage, cached: true, costYuan: 0 }
  } }
  const rows = []
  for (const tag of ['a', 'b']) for (let i = 1; i <= (set.ids.length === 33 ? 10 : 4); i++) {
    const res = await extract.mergePoints(reader, set.papers, { stepSuffix: `m1a-${tag}${set.ids.length}-${i}` })
    if (res.granularity?.error || res.calls.some(c => c.failed)) throw new Error('默认配置缺少完全匹配的拆分')
    rows.push({ labels: orderedLabels(set.ids, res.assignment), calls: res.calls.length, costYuan: 0, triggered: res.calls.some(c => c.kind === 'split') })
  }
  const s = summarize(rows, set.gold)
  console.log(`默认含拆分，${rows.length} 次、${s.triggered} 次拆分，${Math.min(...s.counts)}–${Math.max(...s.counts)} 个考点，最低两两 ${s.minAri.toFixed(3)}，平均金标 ${s.meanGoldAri!.toFixed(3)}`)
}

/** 教学目标批次按原顺序读前三份，只用采样齐全的组估计五次共识。 */
async function studySamples(set: FineSet, dir: string) {
  const cache = new llm.FileCache(join(dir, 'cache'))
  const entries: extract.RawMerge[] = []
  const refs = set.ids.map((_, i) => 'q' + (i + 1))
  const seen = new Set<string>()
  for (let i = 1; i <= (refs.length === 33 ? 10 : 5); i++) {
    const saved = JSON.parse(readFileSync(join(dir, `${refs.length}-无目录-${i}.json`), 'utf8'))
    if (!saved.study || saved.run !== i || saved.ids.join() !== set.ids.join() || seen.has(saved.suffix)) throw new Error('教学目标批次不符')
    seen.add(saved.suffix)
    if (saved.rows['3-原规则-关闭'].degraded) continue
    const group = new Map<string, extract.RawMerge>()
    const reader: LlmClient = { async chatJson(req) {
      const key = llm.jsonCacheKey({ provider: 'openai', baseUrl: llm.PROVIDERS.openai.baseUrl }, req, 'gpt-6.2-sol')
      const entry = await cache.get(key)
      if (!entry || entry.step !== req.step || entry.promptVersion !== req.promptVersion || entry.model !== 'gpt-6.2-sol') throw new Error('教学目标批次缺少原回包')
      group.set(req.step, extract.makeMergeValidator(refs, [])(entry.raw))
      return { data: req.validate(entry.raw), usage: entry.usage, cached: true, costYuan: 0 }
    } }
    await extract.mergePoints(reader, set.papers, { stepSuffix: saved.suffix, firstMergeSamples: 3, firstMergeStudy: true, granularity: false })
    const first = 'merge_points:' + saved.suffix
    if (group.size !== 3) throw new Error('教学目标采样不完整')
    entries.push(group.get(first)!, group.get(first + '#s2')!, group.get(first + '#s3')!)
  }
  return entries
}

/** 穷举可疑对内所有不重叠的合并。评分端偷看标注所得的上界，只用来判断这一步能改到什么程度。 */
function bestPossible(labels: string[], gold: string[], pairs: FinePair[]) {
  let best = comparePartitions(labels, gold).ari
  const merged = new Map<string, string>()
  function visit(start: number) {
    for (let i = start; i < pairs.length; i++) {
      const { left, right } = pairs[i]
      if (merged.has(left) || merged.has(right)) continue
      merged.set(left, left)
      merged.set(right, left)
      best = Math.max(best, comparePartitions(labels.map(ref => merged.get(ref) ?? ref), gold).ari)
      visit(i + 1)
      merged.delete(left)
      merged.delete(right)
    }
  }
  visit(0)
  return best
}

function describeHistory(set: FineSet, samples: extract.RawMerge[]) {
  if (!set.headings) return
  const refs = set.ids.map((_, i) => 'q' + (i + 1))
  const qs = set.ids.map(id => set.papers.flatMap(p => p.questions).find(q => q.id === id)!)
  const rows = []
  for (let i = 0; i < samples.length; i += 3) {
    const raw = extract.consensusMerge(samples.slice(i, i + 3), refs, qs)
    rows.push(refs.map(q => raw.newPoints.find(p => p.ref === raw.assign[q])!.name))
  }
  const flips: { i: number; j: number; same: number; flips: number }[] = []
  for (let i = 0; i < refs.length; i++) for (let j = i + 1; j < refs.length; j++) {
    const same = rows.filter(row => row[i] === row[j]).length
    if (same && same < rows.length) flips.push({ i: i + 1, j: j + 1, same, flips: same * (rows.length - same) })
  }
  console.log('有分歧的题对（卷面顺序、同组次数、翻转数）', JSON.stringify(flips))
  const headings = set.headings.split('\n').map(wordPairs)
  const names = new Set(samples.flatMap(s => s.newPoints.map(p => p.name)))
  const located = [...names].filter(name => {
    const terms = [...wordPairs(name)]
    const scores = headings.map(h => terms.filter(t => h.has(t)).length).sort((a, b) => b - a)
    return scores[0] >= 2 && scores[0] > scores[1]
  })
  console.log(`目录离线覆盖，${headings.length} 章，${located.length}/${names.size} 个不同的考点名有唯一最高且至少两个共同词片的章标题`)
}

function compare(set: FineSet, samples: extract.RawMerge[]) {
  const large = extract.largeQuestionIds(set.papers)
  const qs = set.ids.map((id, i) => {
    const paper = set.papers.find(p => p.questions.some(q => q.id === id))!
    return { ...paper.questions.find(q => q.id === id)!, paperId: paper.id, ref: 'q' + (i + 1), large: large.has(id), label: String(i + 1) }
  })
  const refs = qs.map(q => q.ref)
  const range = extract.estimatePointRange(set.papers)
  // 新提示词无旧答案。用只拆开识记与步骤任务的机械近似衡量方向，同时观测过细的代价。
  const procedural = new Set(['math_steps', 'proof', 'code', 'structure', 'table', 'translation'])
  const proxy = samples.map(raw => ({ labels: qs.map(q => raw.assign[q.ref] + (procedural.has(q.response) ? '/步骤' : '/识记阐释')),
    calls: 1, costYuan: 0, triggered: false }))
  const proxyScore = summarize(proxy, set.gold)
  console.log(`教学目标提示词的离线近似，首轮金标均值 ${mean(samples.map(raw => comparePartitions(orderedLabels(refs, raw.assign), set.gold).ari)).toFixed(3)}，按任务分开后 ${proxyScore.meanGoldAri!.toFixed(3)}，考点 ${Math.min(...proxyScore.counts)}–${Math.max(...proxyScore.counts)}`)
  for (const k of [1, 3, 5]) {
    for (const method of k === 1 ? ['单次'] : ['词面', '同组投票', '识记阐释全票']) {
      const rows = []
      let candidates = 0, triggered = 0, coarse = 0, same = 0, upperGold = 0
      for (let i = 0; i + k <= samples.length; i += k) {
        const group = samples.slice(i, i + k)
        const raw = k === 1 ? group[0] : extract.consensusMerge(group, refs, method === '同组投票' ? undefined : qs, method === '识记阐释全票')
        const labels = orderedLabels(refs, raw.assign)
        if (extract.checkGranularity(raw, qs, { scope: 'all', range }).triggered) coarse++
        const pairs = findFinePairs(raw, qs, range.hi, group)
        if (pairs.length) triggered++
        candidates += pairs.length
        upperGold += bestPossible(labels, set.gold, pairs)
        // 仅在评分侧看金标。两整组都属于同一参考考点时记一对，无现场复核答案的行不冒充最终分组。
        same += pairs.filter(pair => new Set(set.gold.filter((_, j) => labels[j] === pair.left || labels[j] === pair.right)).size === 1).length
        rows.push({ labels, calls: k, costYuan: 0, triggered: false })
      }
      if (rows.length < 2) continue
      const s = summarize(rows, set.gold)
      console.log([qs.length, k, method, rows.length, `${Math.min(...s.counts)}–${Math.max(...s.counts)}`,
        s.meanAri.toFixed(3), s.minAri.toFixed(3), s.meanGoldAri!.toFixed(3), s.inBand,
        coarse, triggered, same + '/' + candidates, (upperGold / rows.length).toFixed(3)].join('\t'))
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { input: { type: 'string' }, batch: { type: 'string' }, deepseekCache: { type: 'string' }, studyBatch: { type: 'string' } } })
  if (!values.input || (!values.batch && !values.studyBatch)) throw new Error('请指定题集及回包的只读目录')
  for (const set of await fineSets(values.input)) {
    if (values.studyBatch) {
      console.log('从教学目标批次的前三份独立回复估计五次共识')
      compare(set, await studySamples(set, values.studyBatch))
    }
    if (!values.batch) continue
    console.log('GPT：题数、K、共识、组数、考点数、两两均值、最低、金标均值、区间内、需拆分、需合并复核、同金标候选/全部候选、金标最优上界')
    const samples = await loadSamples(set, values.batch, false)
    describeHistory(set, samples)
    compare(set, samples)
    if (values.deepseekCache && !set.headings) {
      console.log('DeepSeek 离线首轮（补救前）')
      compare(set, await loadSamples(set, values.deepseekCache, true))
      await deepseekDefault(set, values.deepseekCache)
    }
  }
}
