import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LlmClient, Paper, Question } from '../types.ts'
import { fakeLlm } from './fake-llm.ts'
import { consensusMerge, makeMergeValidator, mergePoints, type RawMerge } from './merge.ts'

function sample(names: string[], labels: number[]): RawMerge {
  return { newPoints: names.map((name, i) => ({ ref: 'N' + (i + 1), name, aliases: [] })),
    assign: Object.fromEntries(labels.map((n, i) => ['q' + (i + 1), 'N' + n])), outline: {} }
}

function question(no: number, response: Question['response'], stem: string, options?: string[]): Question {
  return { id: 'q' + no, no, response, stem, options, section: '目录学', paperId: '甲卷', score: 1,
    displayType: '自编练习', stimulus: 'none', grading: { strategy: 'self' }, srcBlockIds: [] }
}

const paper: Paper = { id: '甲卷', sourceId: '甲卷', header: {}, kind: 'mock',
  scoreCheck: { expected: 4, actual: 4, ok: true }, questions: [
    question(1, 'choice_single', '选择操作', ['目录校对', '页面编排']),
    question(2, 'blank', '目录校对'), question(3, 'essay', '字符排序'), question(4, 'essay', '异文辨析'),
  ] }
const topics = ['目录校对与字符排序', '异文辨析']
const together = sample(topics, [1, 1, 1, 2])
const apart = sample(['目录校对', '字符排序', '异文辨析'], [1, 1, 2, 3])
const refs = paper.questions.map(q => q.id)

test('相同最高共现率按最早卷面位置合并，平均恰好一半停下，采样顺序不影响结果', () => {
  const all = sample(['词义'], [1, 1, 1])
  const ab = sample(['词义', '辨音'], [1, 1, 2])
  const bc = sample(['字源', '辨音'], [1, 2, 2])
  const qs = refs.slice(0, 3)
  const first = consensusMerge([all, ab, bc], qs)
  assert.equal(first.assign.q1, first.assign.q2)
  assert.notEqual(first.assign.q2, first.assign.q3)
  assert.deepEqual(consensusMerge([bc, ab, all], qs), first)
})

test('跨题型由题干和选项中的方法词佐证，同章不同方法分开，整批缺少词面证据时沿用投票', async () => {
  const { llm } = fakeLlm([together, apart, together])
  const r = await mergePoints(llm, [paper], { firstMergeSamples: 3, granularity: false })
  assert.equal(r.assignment.q1, r.assignment.q2)
  assert.notEqual(r.assignment.q2, r.assignment.q3)
  assert.notEqual(r.assignment.q3, r.assignment.q4)
  const formulaOnly = paper.questions.map(q => ({ ...q, stem: 'x + y', options: [] }))
  const votes = consensusMerge([together, apart, together], refs, formulaOnly)
  assert.equal(votes.assign.q1, votes.assign.q3)
})

test('考点名按成员票数选择，同票和同名写法按固定字符序，别名和划重点不随回包顺序变化', () => {
  const a = sample(['校 对', '辨音'], [1, 1, 2])
  const b = sample(['校对', '读音'], [1, 1, 2])
  const c = sample(['勘误', '辨音'], [1, 1, 2])
  a.newPoints[0].aliases = ['订正']
  b.newPoints[0].aliases = ['校勘']
  a.outline.N1 = b.outline.N1 = 'must'
  const r = consensusMerge([a, b, c], refs.slice(0, 3))
  assert.equal(r.newPoints[0].name, '校 对')
  assert.deepEqual(r.newPoints[0].aliases, ['勘误', '校勘', '订正'])
  assert.deepEqual(r.outline, { N1: 'must' })
  assert.deepEqual(consensusMerge([c, b, a], refs.slice(0, 3)), r)
  const tied = consensusMerge([a, b], refs.slice(0, 3))
  assert.equal(tied.newPoints[1].name, ['辨音', '读音'].sort()[0])
})

test('同名考点被拆开也保留两组，真实名字含井号或序号时仍能通过校验', () => {
  const names = ['目录校对与字符排序#甲', '目录校对与字符排序#甲（2）']
  const same = sample(names, [1, 1, 1, 2])
  const r = consensusMerge([same, same], refs, paper.questions)
  makeMergeValidator(refs, [])(r)
  assert.equal(new Set(Object.values(r.assign)).size, 3)
  assert.deepEqual(new Set(r.newPoints.map(p => p.name)), new Set([...names, names[0] + '（3）']))
})

test('部分采样失败只用有效回复投票，失败费用、缓存和调用次序可核对', async () => {
  const errored = Object.assign(new Error('回复未通过校验'), { costYuan: 0.02, llmModel: '模拟模型' })
  const client: LlmClient = { async chatJson(req) {
    if (req.step.endsWith('#s2')) throw errored
    const cached = req.step.endsWith('#s3')
    if (!cached) await new Promise(r => setTimeout(r, 5))
    return { data: req.validate(cached ? apart : together), cached, costYuan: cached ? 0 : 0.01,
      usage: { promptTokens: 8, completionTokens: 4, model: '模拟模型' } }
  } }
  const r = await mergePoints(client, [paper], { firstMergeSamples: 3, stepSuffix: '测试', granularity: false })
  assert.deepEqual(r.calls.map(c => [c.step, c.failed ?? false, c.cached, c.costYuan]), [
    ['merge_points:测试', false, false, 0.01], ['merge_points:测试#s2', true, false, 0.02], ['merge_points:测试#s3', false, true, 0],
  ])
  assert.equal(r.calls[1].usage.model, '模拟模型')
  assert.equal(r.assignment.q1, r.assignment.q2)
  assert.notEqual(r.assignment.q2, r.assignment.q3)
  const two = fakeLlm([{}, together, {}, apart, {}])
  const onlyTwo = await mergePoints(two.llm, [paper], { firstMergeSamples: 5, granularity: false })
  assert.equal(onlyTwo.calls.filter(c => c.failed).length, 3)
  assert.equal(onlyTwo.assignment.q1, onlyTwo.assignment.q2)
})

test('仅一份成功时原样采用，全部失败时抛出首个调用的原错误', async () => {
  const one = fakeLlm([{}, together, {}])
  const r = await mergePoints(one.llm, [paper], { firstMergeSamples: 3, granularity: false })
  assert.equal(r.assignment.q1, r.assignment.q3)
  assert.equal(r.calls.filter(c => c.failed).length, 2)
  const firstError = new Error('第一份回复出错')
  let called = 0
  const none: LlmClient = { async chatJson() {
    called++
    if (called === 1) throw firstError
    throw new Error('其他回复出错')
  } }
  await assert.rejects(mergePoints(none, [paper], { firstMergeSamples: 3 }), e => e === firstError)
  assert.equal(called, 3)
})
