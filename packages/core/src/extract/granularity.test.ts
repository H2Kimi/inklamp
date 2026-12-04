import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ExamPoint, Paper, Question, ResponseType } from '../types.ts'
import { fakeLlm } from './fake-llm.ts'
import { mergePoints, type RawMerge } from './merge.ts'
import { checkGranularity, estimatePointRange, largeQuestionIds, type GranularityQuestion } from './granularity.ts'
import { applySplit, makeSplitValidator, type SplitGroup } from './split.ts'
import { pointIdFor } from './normalize.ts'

/* ------------------------------ 测试卷 ------------------------------ */

function q(id: string, paperId: string, no: number, score: number, response: ResponseType, section: string): Question {
  return {
    id, paperId, section, no, score, displayType: section.slice(2), stimulus: 'none', response,
    stem: `题干${id}`, grading: { strategy: 'step_rubric' }, srcBlockIds: [],
  }
}
function paper(id: string, qs: Question[]): Paper {
  return { id, sourceId: id, year: id, kind: 'final', header: {}, questions: qs, scoreCheck: { expected: 100, actual: 100, ok: true } }
}
/** 一套卷：4 道选择（各 5 分）+ 4 道计算大题（各 20 分） */
function mkPaper(id: string): Paper {
  const qs: Question[] = []
  for (let i = 1; i <= 4; i++) qs.push(q(`${id}c${i}`, id, i, 5, 'choice_single', '一、单项选择题'))
  for (let i = 1; i <= 4; i++) qs.push(q(`${id}m${i}`, id, i, 20, 'math_steps', '二、计算题'))
  return paper(id, qs)
}
const PA = mkPaper('2023')
const PB = mkPaper('2024')
// 首次归并时的编号：q1–q4 = 2023 选择，q5–q8 = 2023 计算；q9–q12 = 2024 选择，q13–q16 = 2024 计算

/** 细粒度的好结果：每类大题一个考点（两套卷的同类题在一起），选择题两两一个考点 → 6 个考点 */
const GOOD: RawMerge = {
  newPoints: [
    { ref: 'N1', name: '行列式的计算', aliases: [] },
    { ref: 'N2', name: '矩阵方程', aliases: [] },
    { ref: 'N3', name: '极大无关组', aliases: [] },
    { ref: 'N4', name: '二次型标准形', aliases: [] },
    { ref: 'N5', name: '矩阵的秩', aliases: [] },
    { ref: 'N6', name: '特征值的性质', aliases: [] },
  ],
  assign: {
    q5: 'N1', q13: 'N1', q6: 'N2', q14: 'N2', q7: 'N3', q15: 'N3', q8: 'N4', q16: 'N4',
    q1: 'N5', q2: 'N5', q9: 'N5', q10: 'N5', q3: 'N6', q4: 'N6', q11: 'N6', q12: 'N6',
  },
  outline: {},
}
/** 粗结果：每套卷的前两道计算题并在「行列式」里（同卷大题撞车），其余同 GOOD */
const COARSE: RawMerge = {
  newPoints: [
    { ref: 'N1', name: '行列式与矩阵方程', aliases: [] },
    { ref: 'N3', name: '极大无关组', aliases: [] },
    { ref: 'N4', name: '二次型标准形', aliases: [] },
    { ref: 'N5', name: '矩阵的秩', aliases: [] },
    { ref: 'N6', name: '特征值的性质', aliases: [] },
  ],
  assign: { ...GOOD.assign, q6: 'N1', q14: 'N1' },
  outline: { N1: 'must' },
}
/** 拆分调用的回复：P1（行列式与矩阵方程）拆回两个考点 */
const SPLIT_OK = {
  newPoints: [{ ref: 'N1', name: '行列式的计算', aliases: [] }, { ref: 'N2', name: '矩阵方程', aliases: ['解矩阵方程'] }],
  assign: { q5: 'N1', q13: 'N1', q6: 'N2', q14: 'N2' },
}

function gq(papers: Paper[]): GranularityQuestion[] {
  const large = largeQuestionIds(papers)
  return papers.flatMap((p) => p.questions).map((x, i) => ({ ref: `q${i + 1}`, paperId: x.paperId, score: x.score, large: large.has(x.id), label: `${x.paperId} ${x.section} 第${x.no}题` }))
}

/* ------------------------------ 纯函数 ------------------------------ */

test('largeQuestionIds：解答/证明类且分值够大才算大题；没有分值时只看作答方式', () => {
  const big = largeQuestionIds([PA])
  assert.deepEqual([...big].sort(), ['2023m1', '2023m2', '2023m3', '2023m4'])
  // 3 分的「计算」不算大题（低于总分 5% 和 4 分）；简答 10 分算
  const P = paper('x', [q('a', 'x', 1, 3, 'math_steps', '二、填空题'), q('b', 'x', 1, 10, 'short_text', '三、简答题'), q('c', 'x', 1, 87, 'essay', '四、论述题')])
  assert.deepEqual([...largeQuestionIds([P])].sort(), ['b', 'c'])
  const noScore = paper('y', [q('d', 'y', 1, 0, 'proof', '一、证明题'), q('e', 'y', 2, 0, 'blank', '二、填空题')])
  assert.deepEqual([...largeQuestionIds([noScore])], ['d'])
})

test('estimatePointRange：按单卷题数推算，重复的题只算一次', () => {
  assert.deepEqual(estimatePointRange([PA, PB]), { lo: 5, hi: 10 }) // 16 题、单卷 8 题：max(4, 4.8→5)–max(7, 8, 9.6→10)
  assert.deepEqual(estimatePointRange([PA, PA]), estimatePointRange([PA])) // 同一套卷传两次
  assert.deepEqual(estimatePointRange([]), { lo: 0, hi: 0 })
  const one = paper('z', [q('z1', 'z', 1, 10, 'math_steps', '一、计算题')])
  assert.deepEqual(estimatePointRange([one]), { lo: 1, hi: 1 })
})

test('checkGranularity：细粒度结果不触发', () => {
  const c = checkGranularity(GOOD, gq([PA, PB]), { scope: 'all', range: estimatePointRange([PA, PB]) })
  assert.equal(c.triggered, false)
  assert.equal(c.pointCount, 6)
  assert.equal(c.collisions, 0)
  assert.equal(c.penalty, 0)
  assert.deepEqual(c.suspects, [])
})

test('checkGranularity：同卷两道大题撞车、分值过重都报出来，可疑考点只列一次', () => {
  const c = checkGranularity(COARSE, gq([PA, PB]), { scope: 'all', range: estimatePointRange([PA, PB]) })
  assert.equal(c.triggered, true)
  assert.equal(c.collisions, 2) // 两套卷各撞 1 次
  const kinds = c.issues.map((x) => x.kind)
  assert.deepEqual(kinds.filter((k) => k === 'large_collision').length, 2)
  // 行列式与矩阵方程：80/200 = 40% > max(0.2, 2/5)
  assert.ok(kinds.includes('score_share') === false) // 2/lo = 0.4，刚好不超
  const c2 = checkGranularity(COARSE, gq([PA, PB]), { scope: 'all', range: { lo: 12, hi: 20 } })
  assert.ok(c2.issues.some((x) => x.kind === 'score_share'))
  assert.deepEqual(c.suspects, ['N1'])
  const first = c.issues.find((x) => x.kind === 'large_collision')!
  assert.match(first.message, /「行列式与矩阵方程」里有同一套卷的 2 道大题：2023 二、计算题 第1题、2023 二、计算题 第2题/)
})

test('checkGranularity：考点太少时把题数偏多的考点也拿去检查（最多 3 个）', () => {
  // 只有 2 个考点：大题一个、小题一个；没有撞车之外的嫌疑也要触发
  const two: RawMerge = {
    newPoints: [{ ref: 'N1', name: '计算', aliases: [] }, { ref: 'N2', name: '概念', aliases: [] }],
    assign: Object.fromEntries(gq([PA, PB]).map((x) => [x.ref, ['q5', 'q6', 'q7', 'q8', 'q13', 'q14', 'q15', 'q16'].includes(x.ref) ? 'N1' : 'N2'])),
    outline: {},
  }
  const c = checkGranularity(two, gq([PA, PB]), { scope: 'all', range: { lo: 5, hi: 10 } })
  const few = c.issues.find((x) => x.kind === 'too_few')
  assert.ok(few && few.kind === 'too_few')
  assert.deepEqual(few.refs, ['N2']) // N1 已经因为撞车可疑，N2（8 题 > 16/5）因为考点太少被拿去检查
  assert.deepEqual(c.suspects.sort(), ['N1', 'N2'])
  assert.equal(c.penalty, 6 + 1 + 1.5) // 撞车 6 + 分值过重 1 + (5-2)×0.5
})

test('checkGranularity：增量（scope=new）只看新建考点，不看考点数；挂到已有考点的撞车不算', () => {
  const qs = gq([PA])
  const raw: RawMerge = {
    newPoints: [{ ref: 'N1', name: '新考点', aliases: [] }],
    assign: { q1: 'E1', q2: 'E1', q3: 'E1', q4: 'E1', q5: 'E2', q6: 'E2', q7: 'N1', q8: 'E3' },
    outline: {},
  }
  const c = checkGranularity(raw, qs, { scope: 'new', range: { lo: 10, hi: 20 } })
  assert.equal(c.triggered, false)
  const raw2: RawMerge = { ...raw, assign: { ...raw.assign, q8: 'N1' } }
  const c2 = checkGranularity(raw2, qs, { scope: 'new', range: { lo: 10, hi: 20 } })
  assert.equal(c2.triggered, true)
  assert.deepEqual(c2.suspects, ['N1'])
  assert.ok(c2.issues.every((x) => x.kind === 'large_collision'))
})

test('makeSplitValidator：不许把不同原考点的题放进同一个新考点', () => {
  const groups: SplitGroup[] = [
    { ref: 'N1', name: 'A', reasons: [], lines: [], qRefs: ['q1', 'q2'] },
    { ref: 'N4', name: 'B', reasons: [], lines: [], qRefs: ['q3'] },
  ]
  const v = makeSplitValidator(groups)
  assert.throws(
    () => v({ newPoints: [{ ref: 'N1', name: '甲' }], assign: { q1: 'N1', q2: 'N1', q3: 'N1' } }),
    /N1 里混了原考点 P1、P2 的题/,
  )
  assert.throws(() => v({ newPoints: [{ ref: 'N1', name: '甲' }], assign: { q1: 'N1' } }), /没有归到考点：q2, q3/)
  const ok = v({ newPoints: [{ ref: 'N1', name: '甲' }, { ref: 'N2', name: '乙' }, { ref: 'N3', name: '丙' }], assign: { q1: 'N1', q2: 'N2', q3: 'N3' }, outline: { N1: 'must' } })
  assert.deepEqual(ok.outline, {}) // 拆分不改划重点标记
})

test('applySplit：编号接着往后排、和其他考点同名的并过去、划重点标记传给拆出来的考点', () => {
  const groups: SplitGroup[] = [{ ref: 'N1', name: '行列式与矩阵方程', reasons: [], lines: [], qRefs: ['q5', 'q6', 'q13', 'q14'] }]
  const split: RawMerge = {
    newPoints: [{ ref: 'N1', name: '行列式的计算', aliases: [] }, { ref: 'N2', name: '矩阵的 秩', aliases: [] }],
    assign: { q5: 'N1', q13: 'N1', q6: 'N2', q14: 'N2' },
    outline: {},
  }
  const out = applySplit(COARSE, groups, split)
  assert.equal(out.assign.q5, 'N7') // 原来最大是 N6
  assert.equal(out.assign.q6, 'N5') // 「矩阵的 秩」和已有的「矩阵的秩」同名，并过去
  assert.equal(out.newPoints.find((p) => p.ref === 'N1'), undefined)
  assert.equal(out.outline.N7, 'must')
  assert.equal(out.outline.N5, 'must')
  assert.equal(COARSE.assign.q5, 'N1') // 不改入参
})

/* ------------------------------ mergePoints 接上补救 ------------------------------ */

test('首次三份结果先取共识，仅对共识里仍然撞车的考点发送一次拆分', async () => {
  const coarse = fakeLlm([GOOD, COARSE, COARSE, SPLIT_OK])
  const result = await mergePoints(coarse.llm, [PA, PB], { firstMergeSamples: 3 })
  assert.deepEqual(result.calls.map(c => c.kind), ['merge', 'merge', 'merge', 'split'])
  assert.equal(result.granularity!.before.collisions, 2)
  assert.equal(result.granularity!.chosen, 'split')
  assert.equal(result.granularity!.final.collisions, 0)
  assert.equal(result.points.length, 6)
  const good = fakeLlm([COARSE, GOOD, GOOD])
  const fine = await mergePoints(good.llm, [PA, PB], { firstMergeSamples: 3 })
  assert.equal(fine.granularity!.before.triggered, false)
  assert.equal(fine.calls.length, 3)
})

test('mergePoints：结果没问题时不补救，只调一次模型', async () => {
  const { llm, reqs } = fakeLlm([GOOD])
  const r = await mergePoints(llm, [PA, PB])
  assert.equal(reqs.length, 1)
  assert.equal(r.calls.length, 1)
  assert.equal(r.calls[0].kind, 'merge')
  const g = r.granularity!
  assert.equal(g.scope, 'all')
  assert.equal(g.before.triggered, false)
  assert.equal(g.remedy, 'none')
  assert.equal(g.chosen, 'original')
  assert.equal(r.points.length, 6)
})

test('mergePoints：撞车时对可疑考点做一次定向拆分，惩罚分更低就采用', async () => {
  const { llm, reqs } = fakeLlm([COARSE, SPLIT_OK])
  const r = await mergePoints(llm, [PA, PB], { stepSuffix: 'x' })
  assert.deepEqual(reqs.map((x) => x.step), ['merge_points:x', 'merge_split:x'])
  assert.equal(reqs[1].promptVersion, 'merge-split-v1')
  assert.equal(reqs[1].thinking, 'disabled')
  const user = String(reqs[1].user)
  assert.match(user, /### P1 行列式与矩阵方程（4 题）/)
  assert.match(user, /可疑：「行列式与矩阵方程」里有同一套卷的 2 道大题/)
  assert.match(user, /^q6 \[2023 二、计算题 第2题 20分 math_steps\] 题干2023m2$/m)
  assert.match(user, /- 极大无关组/) // 其他考点只列名字
  assert.doesNotMatch(user, /^q1 /m) // 不可疑的考点的题不送
  const g = r.granularity!
  assert.equal(g.remedy, 'split')
  assert.equal(g.chosen, 'split')
  assert.equal(g.final.triggered, false)
  assert.equal(r.calls.map((c) => c.kind).join(','), 'merge,split')
  assert.equal(r.points.length, 6)
  const det = r.points.find((p) => p.name === '行列式的计算')!
  assert.deepEqual(det.questionIds.sort(), ['2023m1', '2024m1'])
  const eq = r.points.find((p) => p.name === '矩阵方程')!
  assert.deepEqual(eq.aliases, ['解矩阵方程'])
  assert.equal(r.assignment['2024m2'], eq.id)
  // 划重点标记跟着拆出来的考点走
  assert.equal(r.outline[det.id], 'must')
  assert.equal(r.outline[eq.id], 'must')
  assert.equal(r.points.some((p) => p.name === '行列式与矩阵方程'), false)
})

test('mergePoints：拆分没有改善（模型认为不用拆）就沿用第一次结果', async () => {
  const same = { newPoints: [{ ref: 'N1', name: '行列式与矩阵方程', aliases: [] }], assign: { q5: 'N1', q6: 'N1', q13: 'N1', q14: 'N1' } }
  const { llm } = fakeLlm([COARSE, same])
  const r = await mergePoints(llm, [PA, PB])
  const g = r.granularity!
  assert.equal(g.remedy, 'split')
  assert.equal(g.chosen, 'original')
  assert.equal(g.candidates[0].tag, 'split')
  assert.equal(g.candidates[0].check.penalty, g.before.penalty)
  assert.equal(r.points.find((p) => p.name === '行列式与矩阵方程')!.questionIds.length, 4)
  assert.equal(r.calls.length, 2)
})

test('mergePoints：拆分调用失败不影响归并，记下原因', async () => {
  // 拆分回复把两个原考点混在一起之外，这里直接漏题：校验不过，假客户端抛错
  const { llm } = fakeLlm([COARSE, { newPoints: [{ ref: 'N1', name: '行列式' }], assign: { q5: 'N1' } }])
  const r = await mergePoints(llm, [PA, PB])
  const g = r.granularity!
  assert.equal(g.chosen, 'original')
  assert.match(g.error!, /没有归到考点/)
  assert.equal(r.points.length, 5)
})

test('mergePoints：resample 按惩罚分挑，同分取先出来的，拿到没问题的结果就停', async () => {
  // 第 2 次还是粗的（同分，不换），第 3 次是好的 → 采用第 3 次；不会再问第 4 次
  const { llm, reqs } = fakeLlm([COARSE, COARSE, GOOD])
  const r = await mergePoints(llm, [PA, PB], { granularity: { remedy: 'resample', maxResamples: 3 } })
  assert.deepEqual(reqs.map((x) => x.step), ['merge_points', 'merge_points#g2', 'merge_points#g3'])
  const g = r.granularity!
  assert.equal(g.remedy, 'resample')
  assert.deepEqual(g.candidates.map((c) => c.tag), ['resample#2', 'resample#3'])
  assert.equal(g.chosen, 'resample#3')
  assert.equal(r.points.length, 6)
  assert.equal(r.calls.filter((c) => c.kind === 'resample').length, 2)

  // 都没改善：沿用第一次
  const f2 = fakeLlm([COARSE, COARSE, COARSE])
  const r2 = await mergePoints(f2.llm, [PA, PB], { granularity: { remedy: 'resample' } })
  assert.equal(r2.granularity!.chosen, 'original')
  assert.equal(f2.reqs.length, 3) // 默认最多重问 2 次
})

test('mergePoints：remedy=off 只检查不补救；granularity=false 不检查', async () => {
  const a = fakeLlm([COARSE])
  const r = await mergePoints(a.llm, [PA, PB], { granularity: { remedy: 'off' } })
  assert.equal(a.reqs.length, 1)
  assert.equal(r.granularity!.before.triggered, true)
  assert.equal(r.granularity!.remedy, 'none')
  const b = fakeLlm([COARSE])
  const r2 = await mergePoints(b.llm, [PA, PB], { granularity: false })
  assert.equal(b.reqs.length, 1)
  assert.equal(r2.granularity, undefined)
  assert.equal(r2.calls.length, 1)
})

test('mergePoints：增量加卷只拆这次新建的考点，旧考点 id 和旧题归属不变', async () => {
  const existing: ExamPoint[] = [
    {
      id: 'kp_old', name: '行列式的计算', aliases: [], tier: 'must',
      stats: { papersHit: 1, papersTotal: 1, totalScore: 20, avgScorePerPaper: 20, responseTypes: ['math_steps'] },
      questionIds: ['2023m1'], slideRefs: [], origin: 'student',
    },
  ]
  // 新题：2024 卷 8 道。q1–q4 选择挂已有考点；两道计算（q5、q6）并成一个新考点（撞车）；另两道各自新建
  const first = {
    newPoints: [{ ref: 'N1', name: '行列式与方程', aliases: [] }, { ref: 'N2', name: '二次型', aliases: [] }, { ref: 'N3', name: '无关组', aliases: [] }],
    assign: { q1: 'E1', q2: 'E1', q3: 'E1', q4: 'E1', q5: 'N1', q6: 'N1', q7: 'N3', q8: 'N2' },
    outline: {},
  }
  const split = { newPoints: [{ ref: 'N1', name: '矩阵方程', aliases: [] }, { ref: 'N2', name: '克拉默法则', aliases: [] }], assign: { q5: 'N1', q6: 'N2' } }
  const { llm, reqs } = fakeLlm([first, split])
  const r = await mergePoints(llm, [PA, PB], { existing: [{ ...existing[0], questionIds: [...PA.questions.map((x) => x.id)] }] })
  assert.equal(r.granularity!.scope, 'new')
  assert.equal(reqs[1].step, 'merge_split')
  assert.match(String(reqs[1].user), /- 行列式的计算/) // 已有考点列在「其他考点」里
  assert.equal(r.granularity!.chosen, 'split')
  assert.equal(r.points[0].id, 'kp_old')
  for (const x of PA.questions) assert.equal(r.assignment[x.id], 'kp_old') // 旧题不动
  for (const x of PB.questions.slice(0, 4)) assert.equal(r.assignment[x.id], 'kp_old')
  assert.equal(r.assignment['2024m1'], pointIdFor('矩阵方程'))
  assert.equal(r.assignment['2024m2'], pointIdFor('克拉默法则'))
})
