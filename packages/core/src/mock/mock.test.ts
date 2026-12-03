import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Paper, Question, ResponseType } from '../types.ts'
import { assembleMock, needOf, sizeFit } from './assemble.ts'
import { blueprintFor, compatible, kindOf, questionCount } from './blueprint.ts'
import { claimMatches, runCheck, stemHasMatrices } from './check.ts'
import { newClock, pauseClock, pauseStats, remainingAt, resumeClock, settleClock, startClock, touchClock } from './clock.ts'
import { answered, gradeItem, isCorrect, matchBlank, matchChoice, scaleRubric, settleRubric, studentScore } from './grade.ts'
import { buildReport, scoreDelta } from './report.ts'
import type { AssembleCandidate, AssemblePoint, ItemKey } from './types.ts'

/* ============================== 卷子结构 ============================== */

function q(section: string, no: number, score: number, response: ResponseType): Question {
  return { id: `${section}${no}`, paperId: 'p', section, no, score, displayType: '', stimulus: 'none', response, stem: '题', grading: { strategy: 'exact' }, srcBlockIds: [] }
}

function linalgPaper(year: string, minutes?: number): Paper {
  const qs: Question[] = []
  for (let i = 1; i <= 5; i++) qs.push(q('一、单项选择题', i, 3, 'choice_single'))
  for (let i = 1; i <= 5; i++) qs.push(q('二、填空题', i, 3, 'blank'))
  for (let i = 1; i <= 4; i++) qs.push(q('三、计算题', i, 10, 'math_steps'))
  for (let i = 1; i <= 2; i++) qs.push(q('四、解答题', i, 15, 'math_steps'))
  return { id: `paper-${year}`, sourceId: 'x', year, kind: 'final', header: { totalScore: 100, ...(minutes ? { minutes } : {}) }, questions: qs, scoreCheck: { expected: 100, actual: 100, ok: true } }
}

test('卷子结构：照最近一套往年卷出，整套 / 半套 / 快速小测按比例缩', () => {
  const old = linalgPaper('2023-2024', 100)
  const latest = linalgPaper('2025-2026')
  latest.questions = latest.questions.filter((x) => x.section !== '四、解答题')
  const full = blueprintFor([latest, old], 'full')
  assert.equal(full.from?.paperId, 'paper-2025-2026', '取年份最新的一套')
  assert.deepEqual(full.sections.map((s) => [s.title, s.response, s.scores.length]), [
    ['一、单项选择题', 'choice_single', 5],
    ['二、填空题', 'blank', 5],
    ['三、计算题', 'math_steps', 4],
  ])
  assert.equal(full.totalScore, 70)
  assert.equal(full.minutes, 120, '卷头没写时长按 120 分钟')

  const b = blueprintFor([linalgPaper('2024-2025', 100)], 'full')
  assert.equal(b.minutes, 100, '卷头写了时长按卷头')
  assert.equal(b.totalScore, 100)
  const half = blueprintFor([linalgPaper('2024-2025')], 'half')
  assert.equal(half.minutes, 60)
  assert.deepEqual(half.sections.map((s) => s.scores.length), [3, 3, 2, 1])
  const quick = blueprintFor([linalgPaper('2024-2025')], 'quick')
  assert.equal(quick.minutes, 20)
  assert.deepEqual(quick.sections.map((s) => [s.title, s.scores.length]), [['一、单项选择题', 2], ['二、填空题', 2], ['三、计算题', 1]])
  assert.equal(quick.totalScore, 22)
  assert.equal(questionCount(quick), 5)
})

test('卷子结构：没有往年卷按考点类型给常见结构，总分 100、120 分钟', () => {
  const math = blueprintFor([], 'full', ['math_steps', 'blank'])
  assert.equal(math.from, null)
  assert.equal(math.totalScore, 100)
  assert.equal(math.minutes, 120)
  assert.deepEqual(math.sections.map((s) => s.response), ['choice_single', 'blank', 'math_steps', 'math_steps'])
  const concept = blueprintFor([], 'full', ['short_text', 'choice_single'])
  assert.deepEqual(concept.sections.map((s) => s.response), ['choice_single', 'blank', 'short_text', 'essay'])
})

test('题型：选择 / 填空 / 计算 / 文字；大题之间可以互相顶，多选只配多选', () => {
  assert.equal(kindOf('choice_multi'), 'choice')
  assert.equal(kindOf('proof'), 'text')
  assert.ok(compatible('math_steps', 'proof'))
  assert.ok(compatible('choice_single', 'true_false'))
  assert.ok(!compatible('choice_single', 'choice_multi'))
  assert.ok(!compatible('blank', 'math_steps'))
})

/* ============================== 组卷 ============================== */

function pt(id: string, tier: AssemblePoint['tier'], types: ResponseType[], o: Partial<AssemblePoint> = {}): AssemblePoint {
  return { id, name: id, tier, w: 5, responseTypes: types, families: [], ...o }
}

const POINTS: AssemblePoint[] = [
  pt('det', 'must', ['math_steps'], { families: ['cofactor_combination'] }),
  pt('mateq', 'must', ['math_steps'], { families: ['matrix_equation'] }),
  pt('indep', 'must', ['math_steps'], { families: ['max_independent_set'] }),
  pt('system', 'must', ['math_steps']),
  pt('quad', 'must', ['math_steps']),
  pt('rank', 'must', ['choice_single', 'blank']),
  pt('eig', 'must', ['blank', 'choice_single']),
  pt('similar', 'must', ['choice_single']),
  pt('ops', 'key', ['choice_single', 'blank']),
  pt('basis', 'key', ['blank']),
  pt('posdef', 'low', ['choice_single']),
  pt('proof', 'low', ['proof']),
  pt('gone', 'none', ['choice_single']),
]

function pastPool(points: AssemblePoint[]): AssembleCandidate[] {
  const out: AssembleCandidate[] = []
  for (const p of points) for (const t of p.responseTypes) for (let i = 0; i < 3; i++) out.push({ id: `${p.id}:${t}:${i}`, pointId: p.id, source: 'past', response: t, done: false })
  return out
}

test('组卷：整套卷覆盖全部必考考点，不考的不出，同一道题不重复', () => {
  const blueprint = blueprintFor([linalgPaper('2025-2026')], 'full')
  const r = assembleMock({ blueprint, points: POINTS, candidates: pastPool(POINTS), recent: new Set(), seed: 7 })
  assert.equal(r.items.length, 16)
  const used = new Set(r.items.map((x) => x.pointId))
  for (const p of POINTS.filter((x) => x.tier === 'must')) assert.ok(used.has(p.id), `必考考点 ${p.id} 要出`)
  assert.ok(!used.has('gone'))
  const qids = r.items.flatMap((x) => (x.questionId ? [x.questionId] : []))
  assert.equal(new Set(qids).size, qids.length)
  // 题型对得上：选择题的考点往年考过选择题
  for (const it of r.items.filter((x) => x.response === 'choice_single')) {
    assert.ok(POINTS.find((p) => p.id === it.pointId)!.responseTypes.some((t) => compatible('choice_single', t)))
  }
  // 母题不重复
  const fams = r.items.flatMap((x) => (x.family ? [x.family] : []))
  assert.equal(new Set(fams).size, fams.length)
  assert.deepEqual(r.generate, [], '现成题够用时不花钱')
})

test('组卷：快速小测先出必考、薄弱的考点；同一个 seed 结果相同，换 seed 会变', () => {
  const blueprint = blueprintFor([linalgPaper('2025-2026')], 'quick')
  const weak = POINTS.map((p) => (p.id === 'rank' ? { ...p, pAtExam: 0.05 } : p.id === 'eig' ? { ...p, pAtExam: 0.97 } : { ...p, pAtExam: 0.5 }))
  const runs = Array.from({ length: 20 }, (_, i) => assembleMock({ blueprint, points: weak, candidates: pastPool(weak), recent: new Set(), seed: i }))
  const rate = (id: string) => runs.filter((r) => r.items.some((x) => x.pointId === id)).length
  assert.ok(rate('rank') > rate('eig'), `薄弱的多出：rank ${rate('rank')} 次，eig ${rate('eig')} 次`)
  assert.ok(rate('rank') >= 15)
  for (const r of runs) for (const it of r.items) assert.notEqual(POINTS.find((p) => p.id === it.pointId)!.tier, 'low', '5 道题轮不到低频')
  assert.deepEqual(assembleMock({ blueprint, points: weak, candidates: pastPool(weak), recent: new Set(), seed: 3 }), runs[3])
  assert.ok(runs.some((r) => JSON.stringify(r.items) !== JSON.stringify(runs[0].items)))
  assert.ok(needOf({ pAtExam: 0 }) > needOf({ pAtExam: 1 }))
})

test('组卷：题源优先级 换数题 > 没做过的往年原题 > 习题 > 存下的 AI 题 > 做过的旧题 > AI 新出；最近做过的不出', () => {
  const blueprint = {
    length: 'quick' as const,
    minutes: 20,
    totalScore: 13,
    from: null,
    sections: [
      { title: '一、选择题', response: 'choice_single' as const, scores: [3] },
      { title: '二、计算题', response: 'math_steps' as const, scores: [10] },
    ],
  }
  const one = (p: AssemblePoint, cands: AssembleCandidate[], recent: string[] = []) =>
    assembleMock({ blueprint: { ...blueprint, sections: [blueprint.sections[p.responseTypes[0] === 'math_steps' ? 1 : 0]] }, points: [p], candidates: cands, recent: new Set(recent), seed: 1 }).items[0]
  const choice = pt('c', 'must', ['choice_single'])
  const c = (id: string, source: AssembleCandidate['source'], done = false, lastUsedAt?: string): AssembleCandidate => ({ id, pointId: 'c', source, response: 'choice_single', done, ...(lastUsedAt ? { lastUsedAt } : {}) })
  const all = [c('ai1', 'ai'), c('ex1', 'exercise'), c('past-done', 'past', true, '2026-11-01'), c('past1', 'past')]
  assert.equal(one(choice, all).questionId, 'past1')
  assert.equal(one(choice, all.filter((x) => x.id !== 'past1')).questionId, 'ex1')
  assert.equal(one(choice, [c('ai1', 'ai'), c('past-done', 'past', true)]).questionId, 'ai1')
  assert.equal(one(choice, [c('old2', 'past', true, '2026-11-20'), c('old1', 'ai', true, '2026-10-01')]).questionId, 'old1', '都做过：最久没碰的先')
  assert.equal(one(choice, [c('past1', 'past')], ['past1']).source, 'generate', '最近做过的不出，只能新出')
  const gen = assembleMock({ blueprint: { ...blueprint, sections: [blueprint.sections[0]] }, points: [choice], candidates: [], recent: new Set(), seed: 1 })
  assert.deepEqual(gen.generate, [{ pointId: 'c', response: 'choice_single', count: 1, score: 3 }])

  const calc = { ...pt('m', 'must', ['math_steps']), families: ['matrix_equation'] }
  const v = one(calc, [{ id: 'p1', pointId: 'm', source: 'past', response: 'math_steps', done: false }])
  assert.equal(v.source, 'variant')
  assert.equal(v.family, 'matrix_equation')
  assert.ok(Number.isInteger(v.seed))
})

/* ============================== 判分 ============================== */

test('直接比对：选择题字母不计顺序和大小写；填空同义写法能认', () => {
  assert.ok(matchChoice(['A', 'C'], { choice: ['c', 'a'] }).ok)
  assert.ok(!matchChoice(['A'], { choice: ['A', 'B'] }).ok)
  assert.ok(matchChoice(['B'], { text: '选 B' }).ok)
  assert.ok(matchBlank(['1/2'], '$\\frac{1}{2}$').ok)
  assert.ok(matchBlank(['1/2'], '0.5').ok)
  assert.ok(matchBlank(['2'], 'R(A)=2').ok)
  assert.ok(matchBlank(['-282'], '−282。').ok)
  assert.ok(matchBlank(['k\\neq 1'], 'k≠1').ok)
  assert.ok(matchBlank(['a \\leq 2'], 'a<=2').ok)
  assert.ok(matchBlank(['1, 2, 3'], '3，1，2').ok, '几个值不计顺序')
  assert.ok(!matchBlank(['1, 2, 3'], '1，2').ok)
  assert.ok(matchBlank(['正定', '是正定的'], '正定').ok)
  assert.ok(!matchBlank(['3'], '-3').ok)
  assert.ok(!matchBlank(['3'], '').ok)
})

test('判一道题：程序核对、直接比对当场定分；按要点的等 AI 或自评；没答 0 分不判', () => {
  const prog: ItemKey = { gradeBy: 'program', spec: { type: 'matrix', rows: [['1', '7'], ['0', '11'], ['1', '-8']] }, keyFrom: 'program' }
  const ok = gradeItem(prog, 'calc', { cells: [['1', '7'], ['0', '11'], ['1', '-8']] }, 10)
  assert.deepEqual([ok.status, ok.score, ok.correct, ok.by], ['final', 10, true, 'program'])
  const bad = gradeItem(prog, 'calc', { cells: [['1', '7'], ['0', '11'], ['1', '8']] }, 10)
  assert.deepEqual([bad.score, bad.correct], [0, false])
  assert.match(bad.reason ?? '', /第 3 行第 2 列/)
  const scalar = gradeItem({ gradeBy: 'program', spec: { type: 'scalar', value: '-282' }, keyFrom: 'program' }, 'blank', { text: 'D = -282' }, 3)
  assert.equal(scalar.score, 3)

  const ch = gradeItem({ gradeBy: 'match', match: { choice: ['D'] }, keyFrom: 'ai' }, 'choice', { choice: ['D'] }, 3)
  assert.deepEqual([ch.score, ch.by], [3, 'match'])
  const none = gradeItem({ gradeBy: 'match', match: { choice: ['D'] }, keyFrom: 'ai' }, 'choice', { choice: [] }, 3)
  assert.deepEqual([none.answered, none.score, none.by], [false, 0, 'none'])

  const rub: ItemKey = { gradeBy: 'rubric', rubric: [{ text: '写出增广矩阵', score: 4 }, { text: '讨论 λ', score: 6 }], keyFrom: 'ai' }
  assert.equal(gradeItem(rub, 'text', { text: '我的解答' }, 10, { aiReady: true }).status, 'pending_ai')
  assert.equal(gradeItem(rub, 'text', { text: '我的解答' }, 10, { aiReady: false }).status, 'pending_self', '没接 AI 自评')
  assert.equal(gradeItem(rub, 'text', { text: '我的解答' }, 10, { aiReady: true, selfGrade: true }).status, 'pending_self')
  assert.equal(gradeItem(rub, 'text', { paper: true }, 10, { aiReady: true }).status, 'pending_self', '在纸上做的自评')
  assert.ok(answered({ paper: true }))
  assert.ok(!answered({ cells: [['', ' ']] }))
})

test('按要点：证据必须是学生原文，分数夹在范围里；学生改分保留 AI 原分', () => {
  const rubric = [{ text: '写出增广矩阵', score: 4 }, { text: '讨论 λ=1', score: 6 }]
  const student = '增广矩阵是 (A|b)，化成阶梯形后看秩。'
  const r = settleRubric(rubric, [{ got: 9, evidence: '增广矩阵是 (A|b)' }, { got: 5, evidence: 'λ=1 时有无穷多解' }], student, 10)
  assert.deepEqual(r.points.map((p) => p.got), [4, 0], '超出要点分值的夹住；证据不在原文里的归零')
  assert.equal(r.score, 4)
  assert.equal(r.points[1].evidence, null)
  assert.deepEqual(scaleRubric([{ text: 'a', score: 1 }, { text: 'b', score: 1 }], 15).map((x) => x.score), [7.5, 7.5])
  assert.deepEqual(scaleRubric([{ text: 'a', score: 2 }, { text: 'b', score: 3 }], 10).map((x) => x.score), [4, 6])

  const g = { status: 'ai' as const, score: 4, max: 10, correct: false, answered: true, by: 'ai' as const }
  const changed = studentScore(g, 9)
  assert.deepEqual([changed.status, changed.score, changed.aiScore, changed.changed, changed.correct], ['final', 9, 4, true, true])
  const same = studentScore(g, 4)
  assert.equal(same.changed, undefined)
  const self = studentScore({ ...g, status: 'pending_self', by: 'self', score: 0 }, 12)
  assert.deepEqual([self.score, self.by, self.aiScore], [10, 'self', undefined])
  assert.ok(isCorrect(8, 10))
  assert.ok(!isCorrect(7.5, 10))
})

/* ============================== 程序核对 AI 出的题 ============================== */

test('程序核对：算得出、对得上、题干里写着这些矩阵才收', () => {
  const A = [[1, 2], [3, 4]]
  const det = runCheck({ kind: 'det', A })!
  assert.equal(det.spec?.type, 'scalar')
  assert.ok(claimMatches(det, '-2'))
  assert.ok(!claimMatches(det, '2'))
  const inv = runCheck({ kind: 'inverse', A })!
  assert.ok(claimMatches(inv, '\\begin{pmatrix}-2&1\\\\3/2&-1/2\\end{pmatrix}'))
  assert.equal(runCheck({ kind: 'inverse', A: [[1, 2], [2, 4]] }), null, '不可逆不收')
  const solve = runCheck({ kind: 'solve', A: [[1, 0], [0, 2]], B: [[1], [4]] })!
  assert.ok(claimMatches(solve, '1; 2'))
  const ev = runCheck({ kind: 'eigenvalues', A: [[2, 0], [0, 3]] })!
  assert.ok(claimMatches(ev, '3, 2'))
  assert.equal(runCheck({ kind: 'eigenvalues', A: [[0, -1], [1, 0]] }), null, '特征值不是有理数不收')
  const ns = runCheck({ kind: 'nullspace', A: [[1, 1], [2, 2]] })!
  assert.ok(claimMatches(ns, '(1, -1)'))
  assert.equal(runCheck({ kind: 'det', A: [[1, 2, 3]] }), null)
  assert.equal(runCheck({ kind: 'det', A: [['x', 1], [1, 1]] }), null)

  const stem = '设 $A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}$，求 $|A|$。'
  assert.ok(stemHasMatrices(stem, { kind: 'det', A }))
  assert.ok(!stemHasMatrices(stem, { kind: 'det', A: [[1, 2], [3, 5]] }))
  assert.ok(stemHasMatrices('$\\begin{vmatrix}1&2\\\\3&4\\end{vmatrix}$', { kind: 'det', A }), '行列式写成 vmatrix 也认')
})

/* ============================== 计时 ============================== */

const T = (min: number, sec = 0) => new Date(Date.UTC(2026, 11, 2, 10, min, sec)).toISOString()

test('计时：暂停时不走，暂停次数和时长记下', () => {
  let c = startClock(newClock(20 * 60), T(0))
  assert.equal(remainingAt(c, T(5)), 15 * 60)
  c = pauseClock(c, T(5))
  assert.equal(remainingAt(c, T(9)), 15 * 60, '暂停时不走')
  c = resumeClock(c, T(9))
  assert.equal(remainingAt(c, T(10)), 14 * 60)
  assert.deepEqual(pauseStats(c, T(10)), { count: 1, sec: 240, awayCount: 0, awaySec: 0 })
})

test('计时：时间到自动交卷（按到点那一刻算用时）；页面关了很久算自动暂停', () => {
  let c = startClock(newClock(20 * 60), T(0))
  for (let m = 1; m <= 21; m++) c = touchClock(c, T(m))
  const timeout = settleClock(c, T(21))
  assert.equal(timeout.event, 'timeout')
  assert.equal(timeout.clock.usedSec, 20 * 60)
  assert.equal(timeout.clock.runningSince, null)

  // 第 5 分钟最后一次保存，之后页面关了：第 30 分钟回来，只算到第 5 分钟，记一次自动暂停
  let d = startClock(newClock(20 * 60), T(0))
  d = touchClock(d, T(5))
  const back = settleClock(d, T(30))
  assert.equal(back.event, 'auto_pause')
  assert.equal(back.clock.usedSec, 5 * 60)
  assert.equal(back.clock.pauses[0].auto, true)
  const again = resumeClock(back.clock, T(30))
  assert.equal(remainingAt(again, T(31)), 14 * 60)
  assert.deepEqual(pauseStats(again, T(31)), { count: 1, sec: 25 * 60, awayCount: 1, awaySec: 25 * 60 })

  // 关着的时候本来就到点了：时间到
  let e = startClock(newClock(10 * 60), T(0))
  e = touchClock(e, T(9, 50))
  assert.equal(settleClock(e, T(40)).event, 'auto_pause', '最后一次保存时还剩 10 秒：只算到那时，回来接着做')
  e = touchClock(startClock(newClock(10 * 60), T(0)), T(10, 30))
  assert.equal(settleClock(e, T(40)).event, 'timeout')
  assert.equal(settleClock(startClock(newClock(600), T(0)), T(1)).event, 'none')
})

/* ============================== 成绩单 ============================== */

test('成绩单：总分、各大题、各考点；没定分的不算；最该补的按丢分和分层排', () => {
  const blueprint = blueprintFor([linalgPaper('2025-2026')], 'quick')
  const G = (score: number, max: number, status: 'final' | 'ai' | 'pending_ai' = 'final') => ({ status, score, max, correct: isCorrect(score, max), answered: true, by: 'program' as const })
  const items = [
    { section: 0, pointId: 'a', grade: G(3, 3) },
    { section: 0, pointId: 'b', grade: G(0, 3) },
    { section: 1, pointId: 'c', grade: G(0, 3) },
    { section: 1, pointId: 'b', grade: G(3, 3, 'ai') },
    { section: 2, pointId: 'd', grade: G(0, 10, 'pending_ai') },
  ]
  const clock = { limitSec: 1200, usedSec: 900, runningSince: null, lastSeenAt: null, pauses: [{ from: T(5), to: T(7) }] }
  const r = buildReport(blueprint, items, clock, T(30), new Map([['b', 'low'], ['c', 'must']]))
  assert.equal(r.score, 6)
  assert.equal(r.total, 22)
  assert.equal(r.passLine, 13.2)
  assert.deepEqual(r.sections.map((s) => [s.score, s.total]), [[3, 6], [3, 6], [0, 10]])
  assert.deepEqual(r.pending, { ai: 1, self: 0, unconfirmed: 1 })
  assert.deepEqual(r.weakest.map((w) => w.pointId), ['c', 'b'], '丢分一样时必考的排前面；没定分的 d 不算丢分')
  assert.deepEqual(r.pauses, { count: 1, sec: 120, awayCount: 0, awaySec: 0 })
  assert.equal(scoreDelta({ score: 60, total: 100 }, { score: 11, total: 22 }), 10)
  assert.equal(scoreDelta({ score: 60, total: 100 }, null), null)
})

test('组卷：大题位落到往年考大题的考点上（分值相近）', () => {
  const blueprint = { length: 'full' as const, minutes: 120, totalScore: 25, from: null, sections: [{ title: '三、计算题', response: 'math_steps' as const, scores: [10] }, { title: '四、解答题', response: 'math_steps' as const, scores: [15] }] }
  const big = pt('big', 'must', ['math_steps'], { scores: [{ response: 'math_steps', score: 15 }, { response: 'math_steps', score: 15 }] })
  const mid = pt('mid', 'must', ['math_steps'], { families: ['matrix_equation'], scores: [{ response: 'math_steps', score: 10 }] })
  for (let seed = 0; seed < 10; seed++) {
    const r = assembleMock({ blueprint, points: [mid, big], candidates: pastPool([big]), recent: new Set(), seed })
    assert.equal(r.items[1].pointId, 'big', `15 分的题位给往年考 15 分的考点（seed ${seed}）`)
    assert.equal(r.items[0].pointId, 'mid')
  }
  assert.equal(sizeFit({ scores: [] }, 'blank', 3), 1)
  assert.ok(sizeFit({ scores: [{ response: 'blank', score: 3 }] }, 'blank', 3) > sizeFit({ scores: [{ response: 'blank', score: 3 }] }, 'blank', 15))
})

test('程序核对：基础解系里有几个向量（nullity）；填空写「2 个」也认', () => {
  const r = runCheck({ kind: 'nullity', A: [[1, 2, 0, 1], [0, 1, 1, 2], [1, 3, 1, 3], [2, 5, 1, 4]] })!
  assert.ok(claimMatches(r, '2'))
  const g = gradeItem({ gradeBy: 'program', spec: r.spec, keyFrom: 'program' }, 'blank', { text: '2 个' }, 3)
  assert.equal(g.score, 3)
  assert.equal(gradeItem({ gradeBy: 'program', spec: r.spec, keyFrom: 'program' }, 'blank', { text: '3个' }, 3).score, 0)
})

test('判分：矩阵答案的填空按数值比，集合式的补集写法都认；程序比不了、读不懂写法的交给学生自评，不直接记 0 分', () => {
  const matKey: ItemKey = { gradeBy: 'match', match: { blank: [String.raw`$A^3=\begin{pmatrix}1&6\\0&1\end{pmatrix}$`] }, keyFrom: 'ai' }
  for (const text of ['[[1,6],[0,1]]', '1 6\n0 1', '(1,6;0,1)']) assert.equal(gradeItem(matKey, 'blank', { text }, 3).correct, true, text)
  assert.equal(gradeItem(matKey, 'blank', { cells: [['1', '6'], ['0', '1']] }, 3).correct, true, '矩阵格子')
  assert.deepEqual(pick(gradeItem(matKey, 'blank', { text: '[[1,6],[0,2]]' }, 3)), ['final', 0, 'match'])
  assert.deepEqual(pick(gradeItem(matKey, 'blank', { text: '不会' }, 3)), ['pending_self', 0, 'self'])

  const setKey: ItemKey = { gradeBy: 'match', match: { blank: ['A^cB^c∪C^c'] }, keyFrom: 'ai' }
  for (const text of ['ĀB̄∪C̄', String.raw`\overline{A}\,\overline{B}\cup\overline{C}`, 'A^c∩B^c∪C^c', 'A^{c}B^{c} ∪ C^{c}']) {
    assert.equal(gradeItem(setKey, 'blank', { text }, 4).correct, true, text)
  }
  // 德摩根律变形过的写法程序比不了：自评
  assert.deepEqual(pick(gradeItem(setKey, 'blank', { text: String.raw`\overline{A\cup B}\cup\bar C` }, 4)), ['pending_self', 0, 'self'])
  // 普通的数照旧直接比对
  assert.deepEqual(pick(gradeItem({ gradeBy: 'match', match: { blank: ['2'] }, keyFrom: 'ai' }, 'blank', { text: '3' }, 3)), ['final', 0, 'match'])

  // 程序核对的文字答案：EX、DX 的写法认；读不懂写法的转自评
  const dist: ItemKey = { gradeBy: 'program', keyFrom: 'program', spec: { type: 'text', value: String.raw`分布列：$P(X=-1)=\frac{1}{2}$，$P(X=0)=\frac{1}{10}$，$P(X=4)=\frac{2}{5}$；$E(X)=\frac{11}{10}$；$D(X)=\frac{569}{100}$。` } }
  assert.equal(gradeItem(dist, 'calc', { text: '分布列 -1:0.5, 0:0.1, 4:0.4；EX=1.1，DX=5.69' }, 10).correct, true)
  assert.deepEqual(pick(gradeItem(dist, 'calc', { text: '-1:0.5, 0:0.1, 4:0.4；EX=1.2，DX=5.69' }, 10)), ['final', 0, 'program'], '期望算错：0 分')
  assert.deepEqual(pick(gradeItem(dist, 'calc', { text: '我觉得是 1.1' }, 10)), ['pending_self', 0, 'self'], '看不懂写法：自评')
  const eig: ItemKey = { gradeBy: 'program', keyFrom: 'program', spec: { type: 'text', value: String.raw`特征值与特征向量：$\lambda=-\frac{1}{2}$：$(1,1,0)^\top$；$\lambda=1$：$(1,1,1)^\top$；$\lambda=\frac{3}{2}$：$(1,0,1)^\top$。` } }
  assert.equal(gradeItem(eig, 'calc', { text: '特征值 -1/2, 1, 3/2，对应特征向量 (1,1,0), (1,1,1), (1,0,1)' }, 10).correct, true)
  const sys: ItemKey = { gradeBy: 'program', keyFrom: 'program', spec: { type: 'text', value: String.raw`线性方程组：无穷多解，$x=(-\frac{3}{2},1,0,0)^\top+t_{1}(-5,4,2,0)^\top+t_{2}(-1,1,0,1)^\top$，$t_{1},t_{2}\in\mathbb{R}$。` } }
  for (const text of ['有无穷多解 通解 x = (-3/2,1,0,0)^T + c1(-5,4,2,0)^T + c2(-1,1,0,1)^T', 'x = (-3/2,1,0,0)^T + k_1(-5,4,2,0)^T + k_2(-1,1,0,1)^T，k1,k2为任意常数']) {
    assert.equal(gradeItem(sys, 'calc', { text }, 10).correct, true, text)
  }
})

function pick(g: { status: string; score: number; by: string }) {
  return [g.status, g.score, g.by]
}
