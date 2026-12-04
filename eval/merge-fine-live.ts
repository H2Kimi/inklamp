/** 三套题的配对现场试验。同组共用前一、三、五份首轮回包。不同组和目录条件绝不共用回包。 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { extract, llm, type LlmClient, type LlmJsonRequest } from '@exam/core'
import { fineSets, type FineSet } from './merge-fine-inputs.ts'
import { orderedLabels, summarize } from './merge-stability-eval.ts'
import { liveConnection, livePrice, liveRelay, selectModel, sol, worstCharge, type Selection } from './live.ts'

type BatchConnection = Selection & Pick<llm.CacheConnection, 'baseUrl'>
const historicalGpt: BatchConnection = { ...sol, baseUrl: llm.PROVIDERS.openai.baseUrl }
class BatchError extends Error {}

/** 每批单独存缓存。DeepSeek 的产品键兼容旧版，地址由批次约束。旧 GPT 批次只有官方连接。 */
export function fineBatchConnection(dir: string, live?: BatchConnection): BatchConnection {
  const file = join(dir, 'connection.json')
  if (live && !existsSync(file) && !existsSync(join(dir, 'usage.jsonl'))) {
    const { provider, model, baseUrl } = live
    writeFileSync(file, JSON.stringify({ provider, model, baseUrl }), { flag: 'wx', mode: 0o600 })
  }
  const stored: BatchConnection = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : historicalGpt
  if (live && (stored.provider !== live.provider || stored.model !== live.model || stored.baseUrl !== live.baseUrl)) {
    throw new BatchError('续跑的服务商、型号或连接地址与原批次不同')
  }
  return stored
}

function checkSpace(minMb: number) {
  const { bavail, bsize } = statfsSync(import.meta.dirname)
  if (bavail * bsize < minMb * 1024 ** 2) throw new BatchError(`磁盘剩余不足 ${minMb} MB，已停止`)
}

interface Arm {
  k: number
  unanimous: boolean
  fine: boolean
}
const comparisonArms: Arm[] = [
  { k: 5, unanimous: true, fine: true }, { k: 5, unanimous: true, fine: false }, { k: 5, unanimous: false, fine: false },
  { k: 3, unanimous: true, fine: true }, { k: 3, unanimous: true, fine: false },
  { k: 3, unanimous: false, fine: true }, { k: 3, unanimous: false, fine: false },
  { k: 1, unanimous: false, fine: true }, { k: 1, unanimous: false, fine: false },
]
const armName = (a: Arm) => `${a.k}-${a.unanimous ? '全票' : '原规则'}-${a.fine ? '复核' : '关闭'}`
type Receipt = Pick<llm.UsageRecord, 'requests' | 'costYuan' | 'ok'>
interface LiveRow {
  labels: string[]
  triggered: boolean
  remedyFailed: boolean
  degraded: boolean
  calls: number
  costYuan: number
  reviewYuan: number
  suspects: number
  joined: number
}

type BillEntry = Receipt & Pick<llm.UsageRecord, 'step' | 'promptTokens' | 'completionTokens'>
function readBill(dir: string): BillEntry[] {
  const file = join(dir, 'usage.jsonl')
  if (!existsSync(file)) return []
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as BillEntry)
  if (rows.some(r => !Number.isFinite(r.costYuan) || r.costYuan < 0 || !Number.isSafeInteger(r.requests) || r.requests < 0)) {
    throw new Error('请求账本的费用或次数不完整')
  }
  return rows
}

function ledger(dir: string) {
  const rows = readBill(dir)
  return { cost: rows.reduce((n, r) => n + r.costYuan, 0), calls: rows.reduce((n, r) => n + r.requests, 0) }
}

/** 按最终产品代码及原请求指纹逐组核查，完全离线。只显示考点数、得分和费用。 */
export async function verifyFineBatch(dir: string, panels: { set: FineSet; outline?: string }[], arms: Arm[], study: boolean) {
  const connection = fineBatchConnection(dir)
  const cache = new llm.FileCache(join(dir, 'cache'))
  const seen = new Set<string>()
  const failed = new Set(readBill(dir).filter(c => !c.ok).map(c => c.step))
  for (const { set, outline } of panels) {
    const panel = `${set.ids.length}-${outline ? '有目录' : '无目录'}`
    const runs = set.ids.length === 33 ? 10 : 5
    const grouped: Record<string, LiveRow>[] = []
    for (let i = 1; i <= runs || existsSync(join(dir, `${panel}-${i}.json`)); i++) {
      const row = JSON.parse(readFileSync(join(dir, `${panel}-${i}.json`), 'utf8'))
      if (seen.has(row.suffix) || row.panel !== panel || row.run !== i || (row.study ?? false) !== study
          || row.ids.join() !== set.ids.join()) throw new Error('组别、采样或题号不符')
      seen.add(row.suffix)
      let missingReceipt = false
      const reader: LlmClient = { async chatJson<T>(req: LlmJsonRequest<T>) {
        const key = llm.jsonCacheKey(connection, req, connection.model)
        const entry = await cache.get(key)
        if (!entry && (row.failures?.[key] || (req.step.startsWith('merge_points:') && failed.has(req.step)))) throw new Error('复演本次缺失的回复')
        if (!entry || entry.model !== connection.model || entry.step !== req.step || entry.promptVersion !== req.promptVersion) {
          missingReceipt = true
          throw new Error('缺少原回包')
        }
        return { data: req.validate(entry.raw), usage: entry.usage, cached: true, costYuan: 0 }
      } }
      for (const a of arms) {
        const result = await extract.mergePoints(reader, set.papers, { firstMergeSamples: a.k, unanimousConcepts: a.unanimous,
          firstMergeFine: a.fine, firstMergeStudy: study, outlineText: outline, stepSuffix: row.suffix })
        const saved = row.rows[armName(a)] as LiveRow
        if (missingReceipt || result.calls.some(c => c.kind === 'merge' && c.failed) !== saved.degraded
            || Boolean(result.granularity?.error) !== saved.remedyFailed
            || (result.granularity?.fine?.joined ?? 0) !== saved.joined
            || orderedLabels(set.ids, result.assignment).join() !== saved.labels.join()) throw new Error('复算与学生得到的分组不同')
      }
      grouped.push(row.rows)
    }
    console.log(panel + '，配置、考点数、极差、区间内、两两均值/最低、同组对 F1 均值/最低、金标均值、均价、合并对数')
    for (const a of arms) {
      const rs = grouped.slice(0, runs).map(row => row[armName(a)])
      const s = summarize(rs, set.gold)
      s.passed &&= !rs.some(r => r.degraded)
      console.log([armName(a), s.counts.join('、'), s.range, s.inBand, s.meanAri.toFixed(3), s.minAri.toFixed(3),
        s.meanF1.toFixed(3), s.minF1.toFixed(3), s.meanGoldAri!.toFixed(3), s.meanYuan.toFixed(4),
        rs.reduce((n, r) => n + r.joined, 0), s.passed ? '通过' : '未通过'].join('  '))
    }
    if (grouped.length > runs) {
      for (const a of arms) {
        const qualified = grouped.map(row => row[armName(a)]).filter(r => !r.degraded && !r.remedyFailed)
        if (qualified.length < 2) continue
        const s = summarize(qualified, set.gold)
        console.log(`补充对照 ${armName(a)}，有效 ${qualified.length}/${grouped.length} 组，考点 ${s.counts.join('、')}，最低两两 ${s.minAri.toFixed(3)}，平均金标 ${s.meanGoldAri!.toFixed(3)}`)
      }
    }
  }
  const bill = ledger(dir)
  console.log(`本批 ${bill.calls} 次现场请求，按用量 ¥${bill.cost.toFixed(6)}，复算新增 ¥0`)
}

export async function measureFineGroup(client: Pick<llm.LlmClientExt, 'usage' | 'chatJson'>, set: FineSet, outlineText: string | undefined, dir: string, run: number, arms: Arm[], study: boolean) {
  const connection = fineBatchConnection(dir)
  const panel = `${set.ids.length}-${outlineText ? '有目录' : '无目录'}`
  const file = join(dir, `${panel}-${run}.json`)
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  if (saved && (saved.ids.join() !== set.ids.join() || saved.panel !== panel || saved.run !== run || (saved.study ?? false) !== study)) {
    throw new Error('续跑文件与题集或配置不同')
  }
  const suffix: string = saved?.suffix ?? 'm4d-' + randomUUID()
  const rows: Record<string, LiveRow> = saved?.rows ?? {}
  const receipts = new Map<string, Receipt>()
  const failed = new Map<string, Receipt>(Object.entries(saved?.failures ?? {}))
  const save = () => {
    writeFileSync(file + '.tmp', JSON.stringify({ panel, run, suffix, study, ids: set.ids, rows, failures: Object.fromEntries(failed) }))
    renameSync(file + '.tmp', file)
  }
  if (!saved) save()
  const prior = saved ? readBill(dir).filter(c => c.step.includes(suffix)) : []
  const cache = new llm.FileCache(join(dir, 'cache'))
  for (const arm of arms) {
    if (rows[armName(arm)]) continue
    const charges: (Receipt & { review: boolean })[] = []
    const paired: LlmClient = { async chatJson<T>(req: LlmJsonRequest<T>) {
      const key = llm.jsonCacheKey(connection, req, connection.model)
      const review = req.step.startsWith('merge_join:')
      // 同一组内缺失的首轮也固定下来。后续配置用到这一列时重现失败，不补抽。
      const missing = failed.get(key) ?? prior.find(c => !c.ok && c.step === req.step && req.step.startsWith('merge_points:'))
      if (missing) {
        charges.push({ ...missing, review })
        throw Object.assign(new Error('该组这一份采样未成功'), { costYuan: missing.costYuan })
      }
      if (saved && req.step.startsWith('merge_points:') && prior.some(c => c.ok && c.step === req.step) && !(await cache.get(key))) {
        throw new Error('已付费首轮与当前请求指纹不符')
      }
      const start = client.usage().length
      let result
      try {
        result = await client.chatJson(req)
      } finally {
        const records = client.usage().slice(start).filter(c => c.step === req.step)
        const [actual] = records
        if (records.length !== 1 || (actual.ok && !actual.cached && !actual.requests)) throw new Error('请求与用量账本不符')
        if (!actual.cached) receipts.set(key, actual)
        if (actual.cached && !receipts.has(key) && saved) {
          const entry = await cache.get(key)
          const paid = entry && prior.find(c => c.ok && c.step === req.step && c.costYuan === entry.costYuan
            && c.promptTokens === entry.usage.promptTokens && c.completionTokens === entry.usage.completionTokens)
          if (paid) receipts.set(key, paid)
        }
        const receipt = receipts.get(key)
        if (!receipt) throw new Error('找不到与指纹及用量相符的本组付费请求')
        if (!actual.ok) {
          failed.set(key, { ok: false, requests: receipt.requests, costYuan: receipt.costYuan })
          save()
        }
        charges.push({ ...receipt, review })
      }
      return result
    } }
    const res = await extract.mergePoints(paired, set.papers, { stepSuffix: suffix, firstMergeSamples: arm.k,
      unanimousConcepts: arm.unanimous, firstMergeFine: arm.fine, firstMergeStudy: study, outlineText })
    const first = res.calls.filter(c => c.kind === 'merge')
    if (first.length !== arm.k || res.calls.length !== charges.length || res.calls.filter(c => !c.failed).length !== charges.filter(c => c.ok).length) throw new Error('本组模型用量不全')
    const fine = res.granularity?.fine
    rows[armName(arm)] = { labels: orderedLabels(set.ids, res.assignment), triggered: res.calls.some(c => c.kind !== 'merge'),
      remedyFailed: Boolean(res.granularity?.error), degraded: first.some(c => c.failed),
      calls: charges.reduce((n, c) => n + c.requests, 0), costYuan: charges.reduce((n, c) => n + c.costYuan, 0),
      reviewYuan: charges.filter(c => c.review).reduce((n, c) => n + c.costYuan, 0),
      suspects: fine?.pairs.length ?? 0, joined: fine?.joined ?? 0 }
    save()
  }
  return { panel, rows }
}

async function main() {
  const { values } = parseArgs({ options: { input: { type: 'string' }, verify: { type: 'string' }, resume: { type: 'string' }, prior: { type: 'string' }, study: { type: 'boolean', default: false }, five: { type: 'boolean', default: false } } })
  if (!values.input) throw new Error('请指定只读的 --input 目录')
  if (values.five && !(values.study && (values.resume || values.verify))) throw new Error('请用 --study 和已完成的教学目标批次补齐五次采样')
  const sets = await fineSets(values.input)
  const panels = sets.map(set => ({ set, outline: undefined as string | undefined }))
  if (!values.study) panels.push({ set: sets[2], outline: sets[2].headings })
  const arms = values.study && !values.five ? comparisonArms.filter(a => a.k !== 5) : comparisonArms
  if (values.verify) return verifyFineBatch(values.verify, panels, arms, values.study)
  const selected = selectModel(process.env.EVAL_PROVIDER, process.env.EVAL_MODEL, sol)
  const deepseek = selected.provider === 'deepseek'
  if (!deepseek && selected.model !== sol.model) throw new BatchError('GPT 复测请使用原批次的型号')
  if (deepseek && !liveRelay()) throw new BatchError('DeepSeek 复测需要中转站连接')
  const maxBudget = deepseek ? 8 : 27
  const cap = Number(process.env.EVAL_BUDGET_YUAN ?? maxBudget)
  if (!Number.isFinite(cap) || cap <= 0 || cap > maxBudget) throw new BatchError(`现场额度须大于零且不超过 ${maxBudget} 元`)
  const root = resolve(import.meta.dirname, deepseek ? '../.data/m4h' : '../.data/m4d')
  const dir = values.resume ? resolve(values.resume) : join(root, (values.study ? 'study-' : 'live-') + randomUUID())
  if (dirname(dir) !== root || (values.resume && !existsSync(join(dir, 'usage.jsonl')))) throw new Error('请指定本地已运行的评测批次')
  if (values.five) {
    for (const { set } of panels) {
      const expected = set.ids.length === 33 ? 10 : 5
      for (let i = 1; i <= expected; i++) {
        const file = join(dir, `${set.ids.length}-无目录-${i}.json`)
        if (!existsSync(file) || !JSON.parse(readFileSync(file, 'utf8')).rows?.['3-原规则-关闭']) {
          throw new Error('补采样前请先完成各题集规定的三次对照')
        }
      }
    }
  }
  const minDiskMb = deepseek ? 400 : 300
  checkSpace(minDiskMb)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (values.prior && (resolve(values.prior) === dir || !existsSync(join(values.prior, 'usage.jsonl')))) {
    throw new Error('请指定另一批已经产生用量的账本')
  }
  const prior = values.prior ? ledger(values.prior).cost : 0
  const budget = llm.createLlmBudget(cap, prior + ledger(dir).cost)
  // 按各自单价预留，连校验重试也在发送前核对完整请求的费用上界。
  const perRequest = deepseek ? 0.25 : 1.8
  const { base, key } = liveConnection(selected)
  const connection = fineBatchConnection(dir, { ...selected, baseUrl: base.href.replace(/\/+$/, '') })
  const client = llm.createLlmClient({ provider: connection.provider, defaultModel: connection.model, baseUrl: connection.baseUrl, apiKey: key,
    prices: { [selected.model]: livePrice(selected) }, cacheDir: join(dir, 'cache'),
    // 每个在途请求按整段输出上限预留。收到用量后结算，连同校验重试都入账。
    budget: { ...budget, reserve() {
      checkSpace(minDiskMb)
      return budget.reserve(perRequest)
    } }, maxHttpRetries: 2,
    fetchImpl(url, init) {
      if (worstCharge(String(init?.body), selected, 16384) > perRequest) throw new Error('单次请求超过预留额度')
      return fetch(url, init)
    },
    onUsage({ step, ok, cached, requests, promptTokens, completionTokens, cachedPromptTokens, costYuan }) {
      if (!cached) appendFileSync(join(dir, 'usage.jsonl'), JSON.stringify({ step, ok, requests, promptTokens, completionTokens, cachedPromptTokens, costYuan }) + '\n')
    },
  })
  // 五次补测只新增两份回复。余额不足以同时预留本组的新采样时，按原请求逐份结算。
  let queue = Promise.resolve()
  const freshSamples = values.five ? 2 : values.study ? 3 : 5
  const pairedClient = { usage: client.usage, chatJson<T>(req: LlmJsonRequest<T>) {
    if ((!values.five && !deepseek) || cap - budget.spentYuan() > freshSamples * perRequest + 0.5) return client.chatJson(req)
    const answer = queue.then(() => client.chatJson(req))
    queue = answer.then(() => {}, () => {})
    return answer
  } }
  console.log(`现场批次 ${dir}，累计额度 ¥${cap}，前批 ¥${prior.toFixed(4)}，同组前缀配对`)
  const results = new Map<string, Record<string, LiveRow>[]>()
  const measure = async ({ set, outline }: typeof panels[number], run: number) => {
    checkSpace(minDiskMb)
    const { panel, rows } = await measureFineGroup(pairedClient, set, outline, dir, run, arms, values.study)
    const collected = results.get(panel) ?? []
    collected.push(rows)
    results.set(panel, collected)
    console.log(`${panel} 第 ${run} 组完成，累计 ¥${client.spentYuan().toFixed(4)}`)
    if (collected.length < 2) return
    const summaries = Object.fromEntries(arms.map(a => {
      const rs = collected.map(g => g[armName(a)])
      const summary = summarize(rs, set.gold)
      const degraded = rs.filter(r => r.degraded).length
      return [armName(a), { ...summary, degraded, passed: summary.passed && !degraded }]
    }))
    writeFileSync(join(dir, panel + '-summary.json'), JSON.stringify(summaries))
  }
  try {
    for (let run = 1; run <= 10; run++) {
      const pending = panels.filter(p => run <= 5 || p.set.ids.length === 33)
      while (pending.length) {
        // 两组并行时给各组的新采样及补救预留额度；原 GPT 批次仍按组顺序采样五次。
        const samplesPerGroup = values.study ? 3 : 5
        const width = (values.study || deepseek) && cap - budget.spentYuan() > (2 * samplesPerGroup + 1) * perRequest ? 2 : 1
        const finished = await Promise.allSettled(pending.splice(0, width).map(p => measure(p, run)))
        for (const state of finished) if (state.status === 'rejected') throw state.reason
      }
    }
    // 首轮降级或补救失败仍进入上述主分析。另起等量独立补充组，便于比较采样齐全时的表现。
    for (const { set, outline } of panels) {
      const panel = `${set.ids.length}-${outline ? '有目录' : '无目录'}`
      const mainRows = results.get(panel)!
      const misses = mainRows.filter(row => Object.values(row).some(r => r.degraded || r.remedyFailed)).length
      for (let i = 1; i <= misses; i++) {
        checkSpace(minDiskMb)
        const ordered = [...arms].sort((a, b) => a.k - b.k)
        await measureFineGroup(pairedClient, set, outline, dir, mainRows.length + i, ordered, values.study)
        console.log(`${panel} 独立补充第 ${i} 组，累计 ¥${client.spentYuan().toFixed(4)}`)
      }
    }
  } finally {
    const bill = ledger(dir)
    console.log(`累计 ${bill.calls} 次现场请求，本批按用量 ¥${bill.cost.toFixed(6)}`)
  }
}

if (import.meta.main) {
  try { await main() } catch (e) {
    const reason = e instanceof llm.LlmHttpError ? `HTTP ${e.status}` : e instanceof llm.BudgetExceededError ? '额度不足'
      : e instanceof llm.LlmValidationError ? '回复校验失败' : e instanceof BatchError ? e.message : '输入或执行记录不完整'
    console.error('现场评测中断，' + reason)
    process.exitCode = 2
  }
}
