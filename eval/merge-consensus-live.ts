/** 有可用凭证后再运行。三套题集分别从产品入口独立首次归并，每组 3 次。 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { extract, llm, type Paper } from '@exam/core'
import { algebraInputs, checkSpace, dataDir } from './merge-consensus.ts'
import { liveConnection, livePrice, selectModel, sol } from './live.ts'
import { historySet, orderedLabels, printSummary, summarize } from './merge-stability-eval.ts'

export async function measureConsensus(client: Pick<llm.LlmClientExt, 'chatJson' | 'usage'>, set: { papers: Paper[]; ids: string[] }) {
  const suffix = 'm4c-' + randomUUID()
  const result = await extract.mergePoints(client, set.papers, { firstMergeSamples: 3, stepSuffix: suffix })
  const usage = client.usage().filter(c => c.step.includes(suffix))
  if (usage.length !== result.calls.length || result.calls.some(c => c.cached) || usage.some(c => c.cached || (c.ok && !c.requests))
    || !result.calls.every(call => usage.some(c => c.step === call.step && c.ok === !call.failed))) {
    throw new Error('本组用量不全或命中本地缓存')
  }
  const first = result.calls.filter(c => c.kind === 'merge')
  if (first.length !== 3) throw new Error('本组未走三次首次归并')
  return { labels: orderedLabels(set.ids, result.assignment),
    triggered: result.granularity!.before.triggered, remedyFailed: Boolean(result.granularity?.error),
    degraded: first.some(c => c.failed), calls: usage.reduce((n, c) => n + c.requests, 0),
    costYuan: usage.reduce((n, c) => n + c.costYuan, 0) }
}

async function main() {
  const { values } = parseArgs({ options: { source: { type: 'string' } } })
  checkSpace()
  const sets = [...algebraInputs(values.source), await historySet()]
  const selected = selectModel(process.env.EVAL_PROVIDER, process.env.EVAL_MODEL, sol)
  const { base, key } = liveConnection(selected)
  const cap = process.env.EVAL_BUDGET_YUAN === undefined ? undefined : Number(process.env.EVAL_BUDGET_YUAN)
  if (cap !== undefined && (!Number.isFinite(cap) || cap <= 0)) throw new Error('评测额度须为正数')
  const dir = join(dataDir, 'live-' + randomUUID())
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const client = llm.createLlmClient({ apiKey: key, baseUrl: base.href, provider: selected.provider, defaultModel: selected.model,
    cacheDir: join(dir, 'cache'), prices: { [selected.model]: livePrice(selected) }, budgetYuan: cap })
  let passed = true
  console.log(`实测 ${selected.provider} / ${selected.model}，每组 3 次首次归并，批次 ${dir}`)
  try {
    for (const [index, set] of sets.entries()) {
      const rows = []
      for (let i = 1; i <= [10, 5, 5][index]; i++) {
        checkSpace()
        const start = client.usage().length
        let row
        try {
          row = await measureConsensus(client, set)
          rows.push(row)
          console.log(`${set.name} 第 ${i} 组，${row.calls} 次请求，¥${row.costYuan.toFixed(4)}${row.degraded ? '，部分回复失败' : ''}`)
        } finally {
          const usage = client.usage().slice(start).map(({ step, requests, ok, cached, costYuan, promptTokens, completionTokens }) =>
            ({ step, requests, ok, cached, costYuan, promptTokens, completionTokens }))
          writeFileSync(join(dir, `${set.ids.length}-${i}.json`), JSON.stringify({ ...selected, ids: set.ids, samples: 3,
            merge: extract.PROMPT_VERSIONS.merge_points, split: extract.PROMPT_VERSIONS.merge_split, row, usage }))
        }
      }
      const summary = summarize(rows, set.gold)
      const degraded = rows.filter(r => r.degraded).length
      summary.passed &&= degraded === 0
      printSummary(set.name, summary)
      console.log(`部分采样失败 ${degraded} 组`)
      writeFileSync(join(dir, `${set.ids.length}-summary.json`), JSON.stringify({ ...summary, degraded }))
      passed &&= summary.passed
    }
    if (!passed) process.exitCode = 1
  } finally {
    console.log(`本次共 ${client.usage().reduce((n, c) => n + c.requests, 0)} 次请求，按用量合计 ¥${client.spentYuan().toFixed(6)}`)
  }
}

if (import.meta.main) {
  try { await main() } catch (error) {
    // 模型输出或第三方错误可能包含题面。终端使用固定说明。
    let reason = '请核对本地输入、模型凭证和评测配置'
    if (error instanceof llm.LlmHttpError) reason = `模型服务返回 HTTP ${error.status}`
    if (error instanceof llm.LlmValidationError) reason = '模型回复未通过归并校验'
    if (error instanceof llm.BudgetExceededError) reason = '评测额度不足'
    console.error(`评测中断，${reason}`)
    process.exitCode = 2
  }
}
