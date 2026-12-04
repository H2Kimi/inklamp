import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { llm } from '@exam/core'
import { historySet, measureRun, orderedLabels, summarize } from './merge-stability-eval.ts'
import { okRange, pairwiseAgreement } from './metrics.ts'
import { livePrice, sol } from './live.ts'

const row = (labels: string[]) => ({ labels, triggered: false, calls: 1, costYuan: 0.01 })

test('三次独立归并只比三对，改名无损，交叉分组的负 ARI 计入最低和均值', () => {
  const r = pairwiseAgreement([['甲', '甲', '乙', '乙'], ['丙', '丙', '丁', '丁'], ['甲', '乙', '甲', '乙']])
  assert.deepEqual(r.pairs.map(p => [p.first, p.second]), [[1, 2], [1, 3], [2, 3]])
  assert.ok(Math.abs(r.minAri + 0.5) < 1e-12)
  assert.ok(Math.abs(r.meanAri) < 1e-12)
  assert.equal(r.minF1, 0)
  assert.equal(r.meanF1, 1 / 3)
  assert.throws(() => pairwiseAgreement([['甲']]), /至少/)
  assert.throws(() => pairwiseAgreement([['甲'], []]), /长度/)
})

test('按相同题号对齐，缺题、多题或重复题号均拒绝', () => {
  assert.deepEqual(orderedLabels(['b', 'a'], { a: '甲', b: '乙' }), ['乙', '甲'])
  for (const labels of [{ a: '甲' }, { a: '甲', c: '乙' }, { a: '甲', b: '' }, { a: '甲', b: '乙', c: '丁' }]) {
    assert.throws(() => orderedLabels(['a', 'b'], labels as Record<string, string>), /覆盖/)
  }
  assert.throws(() => orderedLabels(['a', 'a'], { a: '甲', c: '乙' }), /覆盖/)
})

test('有金标时另计逐次准确度、整数区间、补救及实际费用，无金标时只判重复分组', () => {
  const rows = [row(['甲', '甲', '乙', '乙']), { ...row(['丙', '丙', '丁', '丁']), triggered: true, calls: 3, costYuan: 0.03 }]
  const s = summarize(rows, ['一', '一', '二', '二'])
  assert.equal(s.passed, true)
  assert.deepEqual(s.goldAris, [1, 1])
  assert.equal(s.inBand, 2)
  assert.equal(s.triggered, 1)
  assert.equal(s.meanCalls, 2)
  assert.equal(s.meanYuan, 0.02)
  assert.deepEqual(okRange(17), [13, 21])
  const wrong = summarize(rows, ['一', '二', '一', '二'])
  assert.equal(wrong.inBand, 2)
  assert.equal(wrong.minAri, 1)
  assert.equal(wrong.passed, false)
  const noGold = summarize(rows)
  assert.equal(noGold.inBand, null)
  assert.equal(noGold.goldAris, null)
  assert.equal(noGold.passed, true)
})

test('考点数极差和最差一对各自把关，补救请求失败时保留降级结果并标记', () => {
  const common = Array<string>(30).fill('甲')
  const two = row([...common, ...Array<string>(5).fill('乙')])
  const six = row([...common, '乙', '丙', '丁', '戊', '己'])
  const s = summarize([two, six])
  assert.ok(s.minAri > 0.8)
  assert.equal(s.range, 4)
  assert.equal(s.passed, false)
  const base = row(['甲', '甲', '乙', '乙'])
  const outlier = row(['甲', '乙', '甲', '乙'])
  const unstable = summarize([...Array(20).fill(base), outlier])
  assert.ok(unstable.meanAri >= 0.8)
  assert.equal(unstable.passed, false)
  assert.equal(summarize([base, { ...base, triggered: true, remedyFailed: true }]).passed, false)
})

test('文科实测走两份完整公开模拟卷，两次同输入均发请求，逐次账本含重试和失败补救', async t => {
  const set = await historySet()
  assert.deepEqual(set.papers.map(p => p.questions.length), [21, 21])
  assert.equal(set.ids.length, 42)
  assert.equal(new Set(set.gold).size, 20)
  const parent = join(import.meta.dirname, '../.data/m4b')
  await mkdir(parent, { recursive: true })
  const cacheDir = await mkdtemp(join(parent, 'test-'))
  t.after(() => rm(cacheDir, { recursive: true, force: true }))
  const marker = '仅供阅卷的答案标记'
  set.papers[0].questions[0].answer = { content: marker, source: 'teacher', confidence: 1 }
  let requests = 0
  const groups = { newPoints: [{ ref: 'N1', name: '历史事件' }],
    assign: Object.fromEntries(set.ids.map((_, i) => ['q' + (i + 1), 'N1'])) }
  const client = llm.createLlmClient({
    apiKey: '单元测试', baseUrl: 'https://example.invalid', provider: sol.provider, defaultModel: sol.model,
    cacheDir, prices: { [sol.model]: livePrice(sol) }, maxHttpRetries: 0, maxValidationRetries: 1,
    fetchImpl: async (_url, init) => {
      const body = String(init?.body)
      assert.ok(!body.includes(marker))
      assert.ok(set.gold!.every(label => !body.includes(label)))
      requests++
      if (requests === 4) return Response.json({ error: { message: '测试补救失败' } }, { status: 400 })
      return Response.json({ model: sol.model, choices: [{ message: { content: JSON.stringify(requests === 1 ? {} : groups) } }],
        usage: { prompt_tokens: 3000, completion_tokens: 250 } })
    },
  })
  const first = await measureRun(client, set, 'off')
  const second = await measureRun(client, set)
  assert.equal(requests, 4)
  assert.equal(first.calls, 2)
  assert.equal(second.calls, 2)
  assert.equal(first.triggered, false)
  assert.equal(second.triggered, true)
  assert.equal(second.remedyFailed, true)
  assert.equal(second.chosen, 'original')
  assert.deepEqual(first.labels, second.labels)
  assert.equal(first.costYuan, 2 * second.costYuan)
  assert.ok(second.costYuan > 0)
  const ledger = client.usage()
  assert.notEqual(ledger[0].step, ledger[1].step)
  assert.ok(ledger.every(c => !c.cached))
})
