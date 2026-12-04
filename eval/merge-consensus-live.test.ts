import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { llm } from '@exam/core'
import { historySet } from './merge-stability-eval.ts'
import { measureConsensus } from './merge-consensus-live.ts'

test('现场评测用假回包核对三次独立采样、部分失败、重试计费和缓存拒收', async () => {
  const set = await historySet()
  const usage: llm.UsageRecord[] = []
  let cached = false
  const client: Pick<llm.LlmClientExt, 'chatJson' | 'usage'> = {
    usage: () => usage,
    async chatJson(req) {
      const bad = req.step.endsWith('#s2')
      const counts = { model: '模拟模型', promptTokens: 12, completionTokens: 8, cachedPromptTokens: 0 }
      usage.push({ ...counts, step: req.step, at: '', ms: 1, reasoningTokens: 0, ok: !bad,
        costYuan: bad ? 0.02 : 0.01, cached, requests: bad ? 2 : 1 })
      if (bad) throw Object.assign(new Error('模拟校验失败'), { costYuan: 0.02 })
      const points = set.ids.map((_, i) => ({ ref: 'N' + (i + 1), name: '练习考点' + (i + 1) }))
      return { data: req.validate({ newPoints: points, assign: Object.fromEntries(points.map((p, i) => ['q' + (i + 1), p.ref])) }),
        cached, usage: counts, costYuan: 0.01 }
    },
  }
  const row = await measureConsensus(client, set)
  assert.equal(row.degraded, true)
  assert.equal(row.calls, 4)
  assert.equal(row.costYuan, 0.04)
  assert.equal(row.labels.length, set.ids.length)
  cached = true
  await assert.rejects(measureConsensus(client, set), /本地缓存/)
  assert.equal(new Set(usage.map(c => c.step)).size, 6)
})
