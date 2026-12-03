import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ExamPoint, ExamPointStats, Paper, Question } from '../types.ts'
import { applyOverrides, computeStats, tierFor } from './stats.ts'

const st = (papersHit: number, papersTotal: number): ExamPointStats => ({
  papersHit, papersTotal, totalScore: 0, avgScorePerPaper: 0, responseTypes: [],
})

test('tierFor：分层规则', () => {
  assert.equal(tierFor(st(3, 3)), 'must')
  assert.equal(tierFor(st(2, 3)), 'key')
  assert.equal(tierFor(st(2, 4)), 'key')
  assert.equal(tierFor(st(1, 3)), 'low')
  assert.equal(tierFor(st(0, 3)), 'none')
  assert.equal(tierFor(st(0, 0)), 'none')
  assert.equal(tierFor(st(3, 3), 'exclude'), 'none')
  assert.equal(tierFor(st(0, 3), 'must'), 'must')
  // 可配置
  assert.equal(tierFor(st(2, 3), undefined, { mustRatio: 0.6 }), 'must')
  assert.equal(tierFor(st(1, 3), undefined, { keyRatio: 0.3 }), 'key')
})

function q(id: string, score: number, response: Question['response'] = 'math_steps'): Question {
  return {
    id, paperId: '', section: 's', no: 1, score, displayType: 'x', stimulus: 'none', response,
    stem: id, grading: { strategy: 'exact' }, srcBlockIds: [],
  }
}
const paper = (id: string, qs: Question[]): Paper => ({
  id, sourceId: id, kind: 'final', header: {}, questions: qs, scoreCheck: { expected: null, actual: 0, ok: false },
})
const pt = (id: string, questionIds: string[], extra: Partial<ExamPoint> = {}): ExamPoint => ({
  id, name: `名${id}`, aliases: [], tier: 'none', stats: st(0, 0), questionIds, slideRefs: [], origin: 'model', ...extra,
})

const PAPERS = [
  paper('p1', [q('x1', 10), q('y1', 3, 'choice_single')]),
  paper('p2', [q('x2', 10), q('z2', 3, 'blank')]),
  paper('p3', [q('x1', 10), q('y3', 3, 'blank')]), // x1 原题重出
]

test('computeStats：出现次数、分值、题型；重出的原题每次都算', () => {
  const [a, b, c] = computeStats([pt('a', ['x1', 'x2']), pt('b', ['y1', 'y3']), pt('c', ['z2'])], PAPERS)
  assert.deepEqual(a.stats, { papersHit: 3, papersTotal: 3, totalScore: 30, avgScorePerPaper: 10, responseTypes: ['math_steps'] })
  assert.equal(a.tier, 'must')
  assert.deepEqual(b.stats.responseTypes, ['choice_single', 'blank'])
  assert.equal(b.stats.papersHit, 2)
  assert.equal(b.tier, 'key')
  assert.equal(c.tier, 'low')
  assert.equal(c.stats.avgScorePerPaper, 1)
})

test('applyOverrides：改名、合并、挪题、定层，传 papers 时重算统计', () => {
  const points = computeStats([pt('a', ['x1', 'x2']), pt('b', ['y1']), pt('c', ['z2', 'y3'])], PAPERS)
  const assignment = { x1: 'a', x2: 'a', y1: 'b', z2: 'c', y3: 'c' }
  const r = applyOverrides(
    points,
    assignment,
    [
      { op: 'rename', pointId: 'a', name: '行列式计算' },
      { op: 'merge', from: ['c', 'nope'], into: 'b' },
      { op: 'move_question', questionId: 'x2', toPointId: 'b' },
      { op: 'set_tier', pointId: 'a', tier: 'low' },
      { op: 'move_question', questionId: 'x1', toPointId: 'ghost' }, // 指向不存在的考点：跳过
    ],
    PAPERS,
  )
  assert.deepEqual(r.points.map((p) => p.id), ['a', 'b'])
  const [a, b] = r.points
  assert.equal(a.name, '行列式计算')
  assert.deepEqual(a.aliases, ['名a'])
  assert.equal(a.tier, 'low') // 手动定层优先
  assert.deepEqual(a.questionIds, ['x1'])
  assert.equal(a.stats.totalScore, 20) // x1 出现两次
  assert.deepEqual(b.questionIds.sort(), ['x2', 'y1', 'y3', 'z2'])
  assert.deepEqual(b.aliases, ['名c'])
  assert.equal(b.stats.totalScore, 19)
  assert.equal(b.tier, 'must')
  assert.deepEqual(r.assignment, { x1: 'a', x2: 'b', y1: 'b', z2: 'b', y3: 'b' })
  // 不改入参
  assert.equal(points.length, 3)
  assert.equal(points[0].name, '名a')
})

test('applyOverrides：exclude 和不传 papers 时的近似', () => {
  const points = computeStats([pt('a', ['x1', 'x2']), pt('b', ['y1'])], PAPERS)
  const r = applyOverrides(points, { x1: 'a', x2: 'a', y1: 'b' }, [
    { op: 'exclude', pointId: 'a' },
    { op: 'merge', from: ['b'], into: 'a' },
  ])
  assert.equal(r.points.length, 1)
  assert.equal(r.points[0].tier, 'none')
  assert.equal(r.points[0].stats.totalScore, 33)
  assert.deepEqual(r.points[0].stats.responseTypes, ['math_steps', 'choice_single'])
  assert.equal(r.assignment.y1, 'a')
})

test('applyOverrides：合并时只继承「必考」，不继承「不考」', () => {
  // y 三套卷都考（must）；x 划重点说不考。把 x 并进 y，y 仍然要考
  const points = computeStats([pt('y', ['x1', 'x2']), pt('x', ['y1'], { outlineFlag: 'exclude' })], PAPERS)
  assert.equal(points[0].tier, 'must')
  assert.equal(points[1].tier, 'none')
  const r = applyOverrides(points, { x1: 'y', x2: 'y', y1: 'x' }, [{ op: 'merge', from: ['x'], into: 'y' }], PAPERS)
  assert.equal(r.points.length, 1)
  assert.equal(r.points[0].outlineFlag, undefined)
  assert.equal(r.points[0].tier, 'must')
  // 反过来：被并进来的点划重点说必考 → 合并后必考
  const p2 = computeStats([pt('c', ['z2']), pt('d', ['y3'], { outlineFlag: 'must' })], PAPERS)
  const r2 = applyOverrides(p2, { z2: 'c', y3: 'd' }, [{ op: 'merge', from: ['d'], into: 'c' }], PAPERS)
  assert.equal(r2.points[0].outlineFlag, 'must')
  assert.equal(r2.points[0].tier, 'must')
})
