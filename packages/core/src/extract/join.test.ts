import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LlmClient, Paper, Question } from '../types.ts'
import { fakeLlm } from './fake-llm.ts'
import { findFinePairs, makeJoinValidator } from './join.ts'
import { consensusMerge, mergePoints, type RawMerge } from './merge.ts'

const titles = ['书目版本著录', '书目版本著录核对', '馆藏排架', '借阅期限', '索引排序', '纸张装订']
function paper(responses: Question['response'][]): Paper {
  return { id: '甲卷', sourceId: '甲卷', kind: 'mock', header: {}, scoreCheck: { expected: null, actual: 0, ok: true },
    questions: responses.map((response, i) => ({
      id: 'q' + (i + 1), no: i + 1, section: '练习', displayType: '练习', paperId: '甲卷', response, stimulus: 'none',
      stem: titles[i], score: response === 'math_steps' ? 10 : 1, grading: { strategy: 'self' }, srcBlockIds: [],
    })) }
}
const source = paper(titles.map(() => 'choice_single'))
function partition(names: string[], labels: number[]): RawMerge {
  return { newPoints: names.map((name, i) => ({ ref: 'N' + (i + 1), name, aliases: [] })),
    assign: Object.fromEntries(labels.map((n, i) => ['q' + (i + 1), 'N' + n])), outline: {} }
}
const separated = partition(titles, [1, 2, 3, 4, 5, 6])
const join = { joins: [{ pair: 'P1', name: '书目版本著录方法' }] }

test('定向复核只送疑似重复的两组题，保留划重点、别名、其他考点和全部归属', async () => {
  const raw = structuredClone(separated)
  raw.outline.N1 = raw.outline.N2 = 'must'
  raw.newPoints[1].aliases.push('版本记录')
  const { llm, reqs } = fakeLlm([raw, join])
  const r = await mergePoints(llm, [source], { stepSuffix: '甲', firstMergeFine: true })
  assert.deepEqual(reqs.map(c => c.step), ['merge_points:甲', 'merge_join:甲'])
  assert.equal(reqs[1].promptVersion, 'merge-join-v1')
  assert.match(String(reqs[1].user), /q2 /)
  assert.doesNotMatch(String(reqs[1].user), /q3 |馆藏排架/)
  const f = r.granularity!.fine!
  assert.equal(f.joined, 1)
  assert.ok(f.after < f.before)
  assert.equal(r.granularity!.final.pointCount, 5)
  assert.equal(Object.keys(r.assignment).length, 6)
  assert.equal(r.assignment.q1, r.assignment.q2)
  const p = r.points.find(p => p.id === r.assignment.q1)!
  assert.deepEqual(p.questionIds, ['q1', 'q2'])
  assert.equal(r.outline[p.id], 'must')
  assert.ok(p.aliases.includes('版本记录') && p.aliases.includes(titles[0]))
  assert.equal(r.points.find(p => p.id === r.assignment.q6)!.name, titles[5])
  assert.equal(raw.newPoints.length, 6)
})

test('考点数超过上限也要有方法证据；划重点范围不同不能合并；增量不启动新复核', async () => {
  const distinct = partition(['编目', '装帧', '索引', '校勘', '借阅', '排架'], [1, 2, 3, 4, 5, 6])
  const a = fakeLlm([distinct])
  const two = [0, 3].map(i => ({ ...source, id: String(i), questions: source.questions.slice(i, i + 3) }))
  const r = await mergePoints(a.llm, two, { firstMergeFine: true })
  const f = r.granularity!.fine!
  assert.ok(f.count > f.upper)
  assert.deepEqual(f.pairs, [])
  assert.equal(a.reqs.length, 1)
  const flagged = structuredClone(separated)
  flagged.outline.N1 = 'exclude'
  const b = fakeLlm([flagged])
  const one = await mergePoints(b.llm, [source], { firstMergeFine: true })
  assert.equal(one.granularity?.fine?.pairs.length, 0)
  const inc = fakeLlm([{ ...separated, assign: { q1: 'N1', q2: 'N2', q3: 'N3', q4: 'N4', q5: 'N5' } }])
  const existing = [one.points.find(p => p.id === one.assignment.q6)!]
  const next = await mergePoints(inc.llm, [source], { existing, firstMergeSamples: 5, firstMergeStudy: true, firstMergeFine: true, unanimousConcepts: true })
  assert.equal(next.calls.length, 1)
  assert.equal(inc.reqs[0].promptVersion, 'merge-points-v4')
  assert.equal(next.granularity?.fine, undefined)
  assert.equal(next.assignment.q6, one.assignment.q6)
})

test('越界、重叠、借用第三个考点名和无效中文名均拒绝，失败保留原分组与费用', async () => {
  const validate = makeJoinValidator(separated, [{ left: 'N1', right: 'N2' }, { left: 'N2', right: 'N3' }])
  for (const entries of [
    [{ pair: 'P9', name: '版本著录' }], [...join.joins, { pair: 'P2', name: '新目录' }],
    [{ pair: 'P1', name: titles[3] }], [{ pair: 'P1', name: 'AB' }],
  ]) assert.throws(() => validate({ joins: entries }))
  const f = fakeLlm([separated])
  const client: LlmClient = { async chatJson(req) {
    if (req.step === 'merge_join') throw Object.assign(new Error('网络中断'), { costYuan: 0.02 })
    return f.llm.chatJson(req)
  } }
  const r = await mergePoints(client, [source], { firstMergeFine: true })
  assert.deepEqual(r.calls.map(c => c.kind), ['merge', 'join'])
  assert.equal(r.calls[1].failed, true)
  assert.equal(r.calls[1].costYuan, 0.02)
  assert.ok(r.granularity?.error)
  assert.equal(r.points.length, titles.length)
  assert.equal(r.granularity?.fine?.joined, 0)
})

test('合法合并与原结果惩罚同分时保留原案，模型弃权和只检查也保留原案', async () => {
  const five = paper(Array(5).fill('choice_single'))
  const raw = partition(titles.slice(0, 3), [1, 2, 3, 3, 3])
  for (const answer of [join, { joins: [] }]) {
    const f = fakeLlm([raw, answer])
    const r = await mergePoints(f.llm, [five], { firstMergeFine: true })
    const check = r.granularity!.fine!
    assert.equal(f.reqs.length, 2)
    assert.equal(check.before, check.candidate)
    assert.equal(check.joined, 0)
    assert.notEqual(r.assignment.q1, r.assignment.q2)
  }
  const f = fakeLlm([separated])
  const r = await mergePoints(f.llm, [source], { firstMergeFine: true, granularity: { remedy: 'off' } })
  assert.equal(r.granularity?.fine?.pairs.length, 1)
  assert.equal(f.reqs.length, 1)
})

test('先形成共识再拆分，之后只复核仍然可疑的考点对，合并失败也保有已完成的拆分', async () => {
  const mixed = paper(['choice_single', 'choice_single', 'math_steps', 'math_steps', 'blank', 'blank'])
  const coarse = partition([titles[0], titles[1], '印刷工艺', titles[4], titles[5]], [1, 2, 3, 3, 4, 5])
  const split = { newPoints: [{ ref: 'N1', name: '制版' }, { ref: 'N2', name: '配墨' }], assign: { q3: 'N1', q4: 'N2' } }
  for (const answer of [join, {}]) {
    const f = fakeLlm([coarse, coarse, separated, split, answer])
    const r = await mergePoints(f.llm, [mixed], { firstMergeSamples: 3, firstMergeFine: true })
    assert.deepEqual(r.calls.map(c => c.kind), ['merge', 'merge', 'merge', 'split', 'join'])
    assert.doesNotMatch(String(f.reqs.at(-1)!.user), /q3 |q4 /)
    assert.equal(r.granularity!.chosen, 'split')
    assert.equal(r.granularity!.final.collisions, 0)
    assert.notEqual(r.assignment.q3, r.assignment.q4)
    assert.equal(r.assignment.q1 === r.assignment.q2, answer === join)
    assert.equal(Boolean(r.granularity!.error), answer !== join)
  }
})

test('识记阐释跨题型需要至少三份全票，计算或证明仍核对方法词', () => {
  const qs = paper(['choice_single', 'essay', 'math_steps']).questions
  qs[0].stem = '目录编排'
  qs[1].stem = '版本著录'
  qs[2].stem = '页码换算'
  const refs = qs.map(q => q.id)
  const same = partition(['目录编排、版本著录与页码换算'], [1, 1, 1])
  const diff = partition(['目录编排', '版本著录', '页码换算'], [1, 2, 3])
  const full = consensusMerge([same, same, same], refs, qs, true)
  assert.equal(full.assign.q1, full.assign.q2)
  assert.notEqual(full.assign.q1, full.assign.q3)
  for (const votes of [[same, same], [same, same, diff]]) {
    const result = consensusMerge(votes, refs, qs, true)
    assert.notEqual(result.assign.q1, result.assign.q2)
  }
})

test('异名考点的同组票按整组题对求平均，个别边界题全票不足以触发', () => {
  const names = ['编目', '装帧', '排架']
  const original = partition(names, [1, 1, 2, 2, 3, 3])
  const all = partition(names, [1, 1, 1, 1, 3, 3])
  const onePair = partition(titles, [1, 2, 1, 4, 5, 6])
  const qs = source.questions.map(q => ({ ...q, ref: q.id, label: String(q.no), large: false }))
  assert.deepEqual(findFinePairs(original, qs, 3, [all, all, original]), [{ left: 'N1', right: 'N2' }])
  assert.deepEqual(findFinePairs(original, qs, 3, [all, all]), [])
  assert.deepEqual(findFinePairs(original, qs, 3, [onePair, onePair, onePair]), [])
})

test('一批合并即使能降低总分，有一对把跨卷大题的卷面分推得过重也整批保留原案', async () => {
  const subjects = ['活字排印工序', '装帧针脚校验', '纸浆', '墨色', '页码', '藏印',
    '活字排印工序复查', '装帧针脚校验复查', '拓片', '版框', '款识', '年代']
  const papers = [0, 6].map(start => {
    const p = paper(['math_steps', 'choice_single', 'blank', 'blank', 'blank', 'blank'])
    p.id = '卷' + start
    p.questions.forEach((q, i) => {
      q.id = 'q' + (start + i + 1)
      q.paperId = p.id
      q.stem = subjects[start + i]
      q.score = i === 0 ? 50 : 1
    })
    return p
  })
  const first = partition(subjects, subjects.map((_, i) => i + 1))
  const f = fakeLlm([first, { joins: [{ pair: 'P1', name: '活字排印' }, { pair: 'P2', name: '装帧校验' }] }])
  const r = await mergePoints(f.llm, papers, { firstMergeFine: true })
  const review = r.granularity!.fine!
  assert.equal(review.pairs.length, 2)
  assert.ok(review.candidate! < review.before)
  assert.equal(review.joined, 0)
  assert.equal(r.points.length, subjects.length)
})
