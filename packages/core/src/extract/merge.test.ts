import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ExamPoint, Paper, Question } from '../types.ts'
import { fakeLlm } from './fake-llm.ts'
import { mergePoints, makeMergeValidator, consensusMerge } from './merge.ts'
import { pointIdFor } from './normalize.ts'

function q(id: string, paperId: string, score: number, stem = `题干${id}`): Question {
  return {
    id, paperId, section: '三、计算题', no: 1, score, displayType: '计算题', stimulus: 'none',
    response: 'math_steps', stem, grading: { strategy: 'step_rubric' }, srcBlockIds: [],
  }
}
function paper(id: string, qs: Question[]): Paper {
  return { id, sourceId: id, kind: 'final', header: {}, questions: qs, scoreCheck: { expected: null, actual: 0, ok: false } }
}

const P1 = paper('p1', [q('a1', 'p1', 10, '求行列式 $D$'), q('a2', 'p1', 10, '解矩阵方程 $AX=B$')])
const P2 = paper('p2', [q('b1', 'p2', 10, '求 $n$ 阶行列式'), q('b2', 'p2', 15, '解 $AX=B+X$')])
const P3 = paper('p3', [q('c1', 'p3', 10, '计算行列式'), q('c2', 'p3', 5, '求特征值')])

test('mergePoints：首次归并，考点 id 由名字哈希，统计和分层由代码算', async () => {
  const { llm, reqs } = fakeLlm([
    {
      newPoints: [
        { ref: 'N1', name: '行列式的计算', aliases: ['行列式求值'] },
        { ref: 'N2', name: '矩阵方程求解', aliases: [] },
        { ref: 'N3', name: '没用上的考点', aliases: [] },
      ],
      assign: { q1: 'N1', q2: 'N2', q3: 'N1', q4: 'N2' },
      outline: {},
    },
  ])
  const { points, assignment } = await mergePoints(llm, [P1, P2])
  assert.equal(reqs[0].step, 'merge_points')
  assert.equal(reqs[0].thinking, 'disabled')
  assert.match(String(reqs[0].user), /q1 \[p1 三、计算题 第1题 10分 math_steps\] 求行列式 \$D\$/)
  assert.equal(points.length, 2) // 没用上的考点丢掉
  const det = points.find((p) => p.name === '行列式的计算')!
  assert.equal(det.id, pointIdFor('行列式的计算'))
  assert.deepEqual(det.questionIds.sort(), ['a1', 'b1'])
  assert.deepEqual(det.stats, { papersHit: 2, papersTotal: 2, totalScore: 20, avgScorePerPaper: 10, responseTypes: ['math_steps'] })
  assert.equal(det.tier, 'must')
  assert.equal(det.origin, 'model')
  assert.deepEqual(assignment, { a1: det.id, b1: det.id, a2: pointIdFor('矩阵方程求解'), b2: pointIdFor('矩阵方程求解') })
})

test('mergePoints：增量加卷，已有考点 id 不变、旧题不再送模型、新题可挂已有考点', async () => {
  const existing: ExamPoint[] = [
    {
      id: 'kp_old_det', name: '行列式的计算', aliases: [], tier: 'must',
      stats: { papersHit: 2, papersTotal: 2, totalScore: 20, avgScorePerPaper: 10, responseTypes: ['math_steps'] },
      questionIds: ['a1', 'b1'], slideRefs: [], origin: 'student',
    },
    {
      id: 'kp_old_eq', name: '矩阵方程求解', aliases: [], tier: 'must',
      stats: { papersHit: 2, papersTotal: 2, totalScore: 25, avgScorePerPaper: 12.5, responseTypes: ['math_steps'] },
      questionIds: ['a2', 'b2'], slideRefs: [], origin: 'model',
    },
  ]
  const { llm, reqs } = fakeLlm([
    {
      // 模型新建了一个和已有考点同名的考点 → 代码并到已有考点
      newPoints: [{ ref: 'N1', name: '特征值与特征向量', aliases: [] }, { ref: 'N2', name: '行列式的 计算', aliases: [] }],
      assign: { q1: 'N2', q2: 'N1' },
      outline: { N1: 'must' },
    },
  ])
  const { points, assignment } = await mergePoints(llm, [P1, P2, P3], { existing, stepSuffix: 'inc', firstMergeSamples: 5 })
  assert.equal(reqs.length, 1)
  const user = String(reqs[0].user)
  assert.equal(reqs[0].step, 'merge_points:inc')
  assert.match(user, /E1 行列式的计算 已有 2 题，例题：求行列式 \$D\$ ／ 求 \$n\$ 阶行列式/)
  assert.doesNotMatch(user, /q\d+ \[p[12] /) // 旧题不再送
  assert.match(user, /这次要归类的题有 2 道/)
  assert.deepEqual(points.map((p) => p.id).slice(0, 2), ['kp_old_det', 'kp_old_eq'])
  assert.equal(points[0].origin, 'student')
  assert.equal(assignment.c1, 'kp_old_det')
  assert.equal(assignment.a2, 'kp_old_eq')
  const eig = points.find((p) => p.name === '特征值与特征向量')!
  assert.equal(assignment.c2, eig.id)
  assert.equal(eig.outlineFlag, 'must')
  assert.equal(eig.tier, 'must') // 划重点必考
  assert.equal(points[0].stats.papersHit, 3)
  assert.equal(points[1].tier, 'key') // 3 套里出现 2 套
  assert.equal(existing[0].questionIds.length, 2) // 不改入参
})

test('mergePoints：全部题都已归类时不调用模型', async () => {
  const { llm, reqs } = fakeLlm([])
  const existing: ExamPoint[] = [
    {
      id: 'kp_x', name: '全部', aliases: [], tier: 'none',
      stats: { papersHit: 0, papersTotal: 0, totalScore: 0, avgScorePerPaper: 0, responseTypes: [] },
      questionIds: ['a1', 'a2'], slideRefs: [], origin: 'model',
    },
  ]
  const { points } = await mergePoints(llm, [P1], { existing })
  assert.equal(reqs.length, 0)
  assert.equal(points[0].stats.totalScore, 20)
})

test('makeMergeValidator：漏题、多题、错编号、非中文名都报出来', () => {
  const v = makeMergeValidator(['q1', 'q2', 'q3'], ['E1'])
  assert.throws(
    () => v({ newPoints: [{ ref: 'N1', name: 'Rank' }], assign: { q1: 'E1', q2: 'N9', q7: 'E1' } }),
    (e: Error) => {
      assert.match(e.message, /要用中文/)
      assert.match(e.message, /没有归到考点：q3/)
      assert.match(e.message, /不存在的题号：q7/)
      assert.match(e.message, /q2→N9/)
      return true
    },
  )
  const ok = v({ newPoints: [{ ref: 'N1', name: '矩阵的秩' }], assign: { q1: 'E1', q2: 'N1', q3: 'N1' }, outline: { N1: 'must', N2: 'must', E1: 'maybe' } })
  assert.deepEqual(ok.outline, { N1: 'must' })
  assert.deepEqual(ok.newPoints[0].aliases, [])
})

test('consensusMerge：过半数同组才合并，考点名取多数票，其余名字做别名', () => {
  const qRefs = ['q1', 'q2', 'q3', 'q4', 'q5']
  const s1 = { newPoints: [{ ref: 'N1', name: '行列式计算', aliases: [] }, { ref: 'N2', name: '矩阵方程', aliases: [] }], assign: { q1: 'N1', q2: 'N1', q3: 'N2', q4: 'N2', q5: 'E1' }, outline: {} }
  const s2 = { newPoints: [{ ref: 'N1', name: '行列式的计算', aliases: ['行列式求值'] }, { ref: 'N2', name: '矩阵方程', aliases: [] }], assign: { q1: 'N1', q2: 'N1', q3: 'N2', q4: 'N2', q5: 'N2' }, outline: { N2: 'must' as const } }
  // 第三次把 q2 和 q3 并在一起（少数意见）
  const s3 = { newPoints: [{ ref: 'N1', name: '行列式计算', aliases: [] }, { ref: 'N2', name: '矩阵方程', aliases: [] }], assign: { q1: 'N1', q2: 'N2', q3: 'N2', q4: 'N2', q5: 'E1' }, outline: { N2: 'must' as const } }
  const r = consensusMerge([s1, s2, s3], qRefs)
  const refOf = (q: string) => r.assign[q]
  assert.equal(refOf('q1'), refOf('q2'))
  assert.equal(refOf('q3'), refOf('q4'))
  assert.notEqual(refOf('q2'), refOf('q3'))
  assert.equal(refOf('q5'), 'E1') // 2/3 次挂已有考点
  const det = r.newPoints.find((p) => p.ref === refOf('q1'))!
  assert.equal(det.name, '行列式计算')
  assert.deepEqual(det.aliases.sort(), ['行列式求值', '行列式的计算'].sort())
  assert.equal(r.outline[refOf('q3')], 'must')
  // 结果能通过同一个校验器
  makeMergeValidator(qRefs, ['E1'])(r)
})

test('mergePoints：samples=3 时发 3 次请求（第 1 次沿用不采样的缓存键）并取共识', async () => {
  const mk = (q2: string) => ({
    newPoints: [{ ref: 'N1', name: '行列式的计算', aliases: [] }, { ref: 'N2', name: '矩阵方程求解', aliases: [] }],
    assign: { q1: 'N1', q2, q3: 'N1', q4: 'N2' },
    outline: {},
  })
  const { llm, reqs } = fakeLlm([mk('N2'), mk('N1'), mk('N2')])
  const { assignment } = await mergePoints(llm, [P1, P2], { samples: 3, stepSuffix: 'x' })
  assert.deepEqual(reqs.map((r) => r.step), ['merge_points:x', 'merge_points:x#s2', 'merge_points:x#s3'])
  assert.equal(assignment.a2, pointIdFor('矩阵方程求解'))
  assert.equal(assignment.b2, pointIdFor('矩阵方程求解'))
})
