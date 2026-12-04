/** 用 M1-A 的真实回包补算重复一致度。只读指定的旧缓存，缺一条就停止。 */
import { resolve } from 'node:path'
import { extract, llm, type LlmClient } from '@exam/core'
import { algebraSets, orderedLabels, printSummary, summarize } from './merge-stability-eval.ts'

export async function replayM1a(cacheDir: string) {
  const cache = new llm.FileCache(cacheDir)
  const model = 'deepseek-flash'
  const connection = { baseUrl: llm.PROVIDERS.deepseek.baseUrl }
  const reader: LlmClient = {
    async chatJson(req) {
      const key = llm.jsonCacheKey(connection, req, model)
      const entry = await cache.get(key)
      if (!entry || entry.model !== model || entry.step !== req.step || entry.promptVersion !== req.promptVersion) {
        throw new Error(`缺少与原始请求匹配的 M1-A 回包，${req.step}`)
      }
      return { data: req.validate(entry.raw), usage: entry.usage, cached: true, costYuan: 0 }
    },
  }
  console.log('复算 12 月 1 日 DeepSeek 实测，费用按当时峰时价折算，本次新增请求和费用均为 0')
  for (const set of algebraSets()) {
    const rows = []
    const repeats = set.ids.length === 33 ? 10 : 4
    // a 是原报告的独立新调用，b 是另一批独立首轮加对应的定向拆分。
    // 每个首轮只取一种补救配置，避免原报告配对试验共用的首轮被重复计入。
    for (const tag of ['a', 'b']) {
      for (let run = 1; run <= repeats; run++) {
        const stepSuffix = `m1a-${tag}${set.ids.length}-${run}`
        const result = await extract.mergePoints(reader, set.papers, { stepSuffix })
        if (result.granularity?.error) throw new Error(`${stepSuffix} 的补救回包不完整`)
        // 沿用原报告的峰时价，按全部输入和输出用量折算。
        const costYuan = result.calls.reduce((n, c) => n + llm.costYuan({
          promptTokens: c.usage.promptTokens, completionTokens: c.usage.completionTokens,
        }, llm.DEFAULT_PRICES[model]), 0)
        rows.push({ labels: orderedLabels(set.ids, result.assignment), triggered: (result.granularity?.remedy ?? 'none') !== 'none',
          calls: result.calls.length, costYuan })
      }
      const cohort = tag === 'a' ? '原报告新调用' : '合入第二批独立首轮'
      printSummary(`${set.name}（${cohort}）`, summarize(rows, set.gold))
    }
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('请指定 M1-A 的本地缓存目录')
  await replayM1a(resolve(process.argv[2]))
}
