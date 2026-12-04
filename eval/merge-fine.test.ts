import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { llm, type LlmJsonRequest, type Paper } from '@exam/core'
import { livePrice } from './live.ts'
import { fineBatchConnection, measureFineGroup, verifyFineBatch } from './merge-fine-live.ts'
import { fakeLlm } from '../packages/core/src/extract/fake-llm.ts'
import { setup } from '../server/src/test-helpers.ts'

test('分析接口保存首次复核选项，定向合并后的练习归属、考点数和步骤记录一致', async t => {
  const s = await setup()
  t.after(() => s.cleanup())
  const course = await s.client.createCourse('书目学')
  const names = ['书目版本著录', '书目版本著录核对', '馆藏排架', '索引排序']
  const paper = ['书目学练习甲卷', '一、填空题（每题1分，共4分）', ...names.map((n, i) => `${i + 1}. 请说明${n}。`)].join('\n')
  await s.client.upload(course.id, [{ name: '甲卷.txt', data: paper }], 'past_paper')
  const points = names.map((name, i) => ({ ref: 'N' + (i + 1), name }))
  const separate = { newPoints: points, assign: Object.fromEntries(points.map((p, i) => ['q' + (i + 1), p.ref])) }
  const fake = fakeLlm([separate, separate, separate, { joins: [{ pair: 'P1', name: names[0] }] }])
  s.handle.ctx.setLlm({ chatJson(req) {
    return req.step.startsWith('extract_paper') ? s.llm.chatJson(req) : fake.llm.chatJson(req)
  } })
  const path = `/api/courses/${course.id}/analyze`
  await s.client.json('POST', path, 400, { json: { firstMergeFine: '是' } })
  const { job } = await s.client.json('POST', path, 202, { json: {
    firstMergeSamples: 3, firstMergeStudy: true, firstMergeFine: true, unanimousConcepts: true,
  } })
  const done = await s.client.waitJob(job.id)
  assert.equal(done.status, 'done')
  assert.equal(done.options.firstMergeFine, true)
  assert.equal(done.options.firstMergeStudy, true)
  assert.deepEqual(fake.reqs.slice(0, 3).map(r => r.promptVersion), Array(3).fill('merge-points-study-v1'))
  assert.equal(done.options.unanimousConcepts, true)
  assert.deepEqual(fake.reqs.map(r => r.step), ['merge_points', 'merge_points#s2', 'merge_points#s3', 'merge_join'])
  const merge = done.steps.find((step: { key: string }) => step.key === 'merge').result.granularity[0]
  assert.deepEqual([merge.chosen, merge.before, merge.after], ['join', 4, 3])
  const list = await s.client.json('GET', `/api/courses/${course.id}/points`, 200)
  assert.equal(list.points.length, 3)
  assert.equal(list.unassignedQuestions, 0)
  assert.equal(list.points.find((p: { name: string }) => p.name === names[0]).questions.length, 2)
})

const relay = { provider: 'deepseek', model: 'deepseek-v4.1-flash-1017', baseUrl: 'https://relay.example/v1' } as const
const official = { provider: 'openai', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1' } as const

for (const connection of [official, relay]) {
  const isRelay = connection.provider === 'deepseek'
  test(`${isRelay ? 'DeepSeek 中转站' : '无连接记录的旧 GPT 批次'}能配对续跑和离线复算，保留失败及原费用`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'm4d-paired-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    if (isRelay) fineBatchConnection(dir, connection)
    const scope = new AsyncLocalStorage<string>()
    let sends = 0
    const bodies: { url: string; model: string; thinking?: unknown; reasoning_effort?: unknown }[] = []
    const physical = llm.createLlmClient({ provider: connection.provider, defaultModel: connection.model, apiKey: '模拟模型',
      baseUrl: connection.baseUrl, cacheDir: join(dir, 'cache'), prices: { [connection.model]: isRelay ? llm.DEFAULT_PRICES['deepseek-flash'] : livePrice(official) },
      maxHttpRetries: 0, maxValidationRetries: 0, onUsage(c) {
        if (!c.cached) appendFileSync(join(dir, 'usage.jsonl'), JSON.stringify(c) + '\n')
      },
      fetchImpl: async (url, init) => {
        sends++
        const { model, thinking, reasoning_effort } = JSON.parse(String(init?.body))
        bodies.push({ url: String(url), model, thinking, reasoning_effort })
        if (scope.getStore()?.endsWith('#s3')) return Response.json({}, { status: 400 })
        const content = JSON.stringify({ newPoints: [{ ref: 'N1', name: '书目著录' }, { ref: 'N2', name: '古籍排架' }],
          assign: { q1: 'N1', q2: 'N2' }, outline: {} })
        return Response.json({ model: connection.model, choices: [{ message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 80 } })
      },
    })
    const wrapped = { usage: physical.usage, chatJson<T>(req: LlmJsonRequest<T>) { return scope.run(req.step, () => physical.chatJson(req)) } }
    const papers: Paper[] = [{ id: '甲', sourceId: '自编', header: {}, kind: 'mock', scoreCheck: { expected: 2, actual: 2, ok: true },
      questions: ['著录', '排架'].map((stem, i) => ({ stem, id: 'q' + (i + 1), paperId: '甲', section: '练习', no: i + 1,
        displayType: '填空', response: 'blank', stimulus: 'none', score: 1, grading: { strategy: 'self' }, srcBlockIds: [] })) }]
    const set = { name: '书目学', ids: ['q1', 'q2'], papers, gold: ['甲', '乙'] }
    const firstArm = { k: 3, unanimous: false, fine: false }
    const first = await measureFineGroup(wrapped, set, undefined, dir, 1, [firstArm], false)
    const original = first.rows['3-原规则-关闭']
    assert.equal(sends, 3)
    assert.equal(original.degraded, true)
    const more = await measureFineGroup(wrapped, set, undefined, dir, 1, [firstArm,
      { ...firstArm, unanimous: true }, { ...firstArm, k: 1 }], false)
    assert.equal(sends, 3)
    assert.deepEqual(more.rows['3-全票-关闭'], original)
    assert.equal(more.rows['1-原规则-关闭'].degraded, false)
    assert.equal(more.rows['1-原规则-关闭'].calls, 1)
    assert.ok(original.costYuan > 0)
    assert.equal(original.costYuan, 2 * more.rows['1-原规则-关闭'].costYuan)
    const five = await measureFineGroup(wrapped, set, undefined, dir, 1, [{ ...firstArm, k: 5 }], false)
    assert.equal(sends, 5)
    assert.equal(five.rows['5-原规则-关闭'].degraded, true)
    assert.equal(five.rows['5-原规则-关闭'].calls, 5)
    for (let run = 2; run <= 5; run++) await measureFineGroup(wrapped, set, undefined, dir, run, [firstArm], false)
    const bill = () => readFileSync(join(dir, 'usage.jsonl'), 'utf8')
    const paid = bill()
    await verifyFineBatch(dir, [{ set }], [firstArm], false)
    assert.equal(bill(), paid)
    assert.equal(existsSync(join(dir, 'connection.json')), isRelay)
    assert.deepEqual(fineBatchConnection(dir, connection), connection)
    assert.ok(bodies.length > 0)
    for (const body of bodies) {
      assert.equal(body.url, connection.baseUrl + '/chat/completions')
      assert.equal(body.model, connection.model)
      assert.deepEqual(body.thinking, isRelay ? { type: 'disabled' } : undefined)
      assert.equal(body.reasoning_effort, undefined)
    }
  })
}

test('续跑逐项核对服务商、型号和实际中转站地址，连接记录只含三个公开字段', t => {
  const dir = mkdtempSync(join(tmpdir(), 'm4h-connection-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const live = { ...relay, key: '模拟凭据' }
  fineBatchConnection(dir, live)
  for (const change of [{ provider: 'openai' } as const, { model: 'deepseek-flash' }, { baseUrl: 'https://other.example/v1' }]) {
    assert.throws(() => fineBatchConnection(dir, { ...relay, ...change }), /与原批次不同/)
  }
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'connection.json'), 'utf8')), relay)
})
