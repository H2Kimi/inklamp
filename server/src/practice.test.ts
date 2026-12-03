import { test } from 'node:test'
import assert from 'node:assert/strict'
import { learner } from '@exam/core'
import { get, run } from './db.ts'
import { matchVariants, mergedInto, mistakeStatus, parseVariantId, summarizeByQuestion, variantStem } from './practice.ts'
import { PAPER_A, PAPER_B, analyzedCourse, setup } from './test-helpers.ts'

process.env.TZ = 'Asia/Shanghai'

/** 和 PAPER_A 第 1 题题干相同（同一道题出现在两套卷里），外加一道代数余子式题 */
const PAPER_D = `某某大学 2024-2025学年第一学期 线性代数 期末考试 A卷
一、计算题（每题10分，共20分）
1. 计算四阶行列式 D 的值，其中 D 的第一行为 1,2,3,4。
2. 计算行列式 D 中第三行各元素代数余子式的组合。
`

/** 非线代的课：没有能换数练的母题 */
const PAPER_ECON = `某大学 2023-2024学年第一学期 微观经济学 期末考试 A卷
一、简答题（每题10分，共20分）
1. 简述需求价格弹性的含义及其影响因素。
2. 说明边际效用递减规律。
`

const byName = (pts: any[], name: string) => {
  const p = pts.find((x: any) => x.name === name)
  assert.ok(p, `没有考点「${name}」`)
  return p
}

test('practice：考点、入口、掌握度、去重后的出处题目（新卷在前）和作答汇总', async () => {
  const s = await setup({ now: () => new Date('2027-01-03T10:00:00+08:00') })
  try {
    const c = s.client
    const { course } = await analyzedCourse(c, [['2022-2023期末A卷.txt', PAPER_A], ['2023-2024期末A卷.txt', PAPER_B], ['2024-2025期末A卷.txt', PAPER_D]])
    const base = `/api/courses/${course.id}`
    const pts = (await c.json('GET', `${base}/points`, 200)).points
    const det = byName(pts, '行列式的计算')

    const r = await c.json('GET', `${base}/points/${det.id}/practice`, 200)
    assert.deepEqual(Object.keys(r.point).sort(), ['aliases', 'id', 'name', 'stats', 'tier'])
    assert.equal(r.point.id, det.id)
    assert.equal(r.point.tier, det.tier)
    assert.deepEqual(r.point.stats, det.stats)
    assert.equal(r.entry, learner.entryFor('zero'))
    assert.ok(r.state)
    assert.equal(r.state.pointId, det.id)
    assert.equal(typeof r.state.effectivePhase, 'string')
    assert.ok(r.state.pAtExam >= 0 && r.state.pAtExam <= 1)

    // 三道题（A1 在 A、D 两套卷里都有，只列一次，出处取最新的 2024-2025）
    assert.equal(r.questions.length, 3)
    assert.equal(det.questions.length, 4, '考点列表里同一道题出现几次列几次')
    const years = r.questions.map((q: any) => q.year)
    assert.deepEqual(years, ['2024-2025', '2024-2025', '2023-2024'], '新卷在前')
    const dup = r.questions[0]
    assert.equal(dup.occurrences, 2)
    assert.match(dup.stem, /四阶行列式/)
    for (const q of r.questions) {
      for (const k of ['id', 'paperId', 'section', 'no', 'score', 'response', 'displayType', 'stem', 'attempts']) assert.ok(k in q, k)
      assert.equal(q.answer, undefined, '往年题没有标准答案')
      assert.deepEqual(q.attempts, { total: 0, wrong: 0 })
    }
    // 考点名「行列式」→ 行列式计算（M2-I 新增，名字命中排前）；题干里有「代数余子式」→ 代数余子式组合
    assert.deepEqual(r.variants, [
      { family: 'determinant', label: '行列式计算' },
      { family: 'cofactor_combination', label: '代数余子式的线性组合' },
    ])

    // 作答汇总：错一次再对一次
    const b1 = r.questions[2]
    await c.json('POST', `${base}/attempts`, 201, { json: { questionId: b1.id, correct: false, confidence: 'maybe', seconds: 60 } })
    await c.json('POST', `${base}/attempts`, 201, { json: { questionId: b1.id, correct: true, confidence: 'sure', seconds: 50 } })
    const r2 = await c.json('GET', `${base}/points/${det.id}/practice`, 200)
    const s2 = r2.questions.find((q: any) => q.id === b1.id).attempts
    assert.equal(s2.total, 2)
    assert.equal(s2.wrong, 1)
    assert.equal(s2.lastCorrect, true)
    assert.ok(s2.lastAt)
  } finally {
    await s.cleanup()
  }
})

test('practice 的母题匹配：考点名命中、题干命中、不命中（含非线代的课）', async () => {
  const s = await setup()
  try {
    const c = s.client
    const { course } = await analyzedCourse(c)
    const base = `/api/courses/${course.id}`
    const pts = (await c.json('GET', `${base}/points`, 200)).points
    const practice = async (name: string) => (await c.json('GET', `${base}/points/${byName(pts, name).id}/practice`, 200)).variants
    assert.deepEqual(await practice('矩阵方程'), [{ family: 'matrix_equation', label: '矩阵方程' }])
    assert.deepEqual(await practice('向量组的极大无关组'), [{ family: 'max_independent_set', label: '向量组的极大无关组' }])
    assert.deepEqual(await practice('行列式的计算'), [{ family: 'determinant', label: '行列式计算' }], '两套卷的行列式题都不涉及代数余子式，只有行列式计算')
    assert.deepEqual(await practice('特征值与特征向量'), [{ family: 'eigenpairs', label: '特征值与特征向量' }])

    // 学生把考点改名、题目挪走后，按生效视图匹配
    const eig = byName(pts, '特征值与特征向量')
    await c.json('POST', `${base}/overrides`, 201, { json: { op: 'rename', pointId: eig.id, name: '解矩阵方程（二）' } })
    // 改名后多出矩阵方程；原名留在别名里，题干也还是特征值题，所以特征值与特征向量仍在（命中的题干多，排前面）
    assert.deepEqual((await c.json('GET', `${base}/points/${eig.id}/practice`, 200)).variants.map((v: any) => v.family), ['eigenpairs', 'matrix_equation'])

    // 别的课：考点和题干都不像任何母题 → 空数组
    const { course: econ } = await analyzedCourse(c, [['2023-2024期末A卷.txt', PAPER_ECON]])
    const epts = (await c.json('GET', `/api/courses/${econ.id}/points`, 200)).points
    assert.ok(epts.length > 0)
    for (const p of epts) {
      const r = await c.json('GET', `/api/courses/${econ.id}/points/${p.id}/practice`, 200)
      assert.deepEqual(r.variants, [])
      assert.ok(r.questions.length > 0)
    }
  } finally {
    await s.cleanup()
  }
})

test('practice：排除的考点照常返回（tier = none）；被合并掉的 404 带 mergedInto；不存在 404；GET 不建状态', async () => {
  const s = await setup()
  try {
    const c = s.client
    const { course } = await analyzedCourse(c)
    const base = `/api/courses/${course.id}`
    const pts = (await c.json('GET', `${base}/points`, 200)).points
    const det = byName(pts, '行列式的计算')
    const eig = byName(pts, '特征值与特征向量')
    const set = byName(pts, '向量组的极大无关组')

    await c.json('POST', `${base}/overrides`, 201, { json: { op: 'exclude', pointId: set.id } })
    const ex = await c.json('GET', `${base}/points/${set.id}/practice`, 200)
    assert.equal(ex.point.tier, 'none')
    assert.equal(ex.state.w, 0, '排除的考点期望分值记 0')
    assert.equal(ex.questions.length, 1)
    assert.deepEqual(ex.variants.map((v: any) => v.family), ['max_independent_set'])

    await c.json('POST', `${base}/overrides`, 201, { json: { op: 'merge', from: [eig.id], into: det.id } })
    const gone = await c.req('GET', `${base}/points/${eig.id}/practice`)
    assert.equal(gone.status, 404)
    const body = await gone.json()
    assert.equal(body.mergedInto, det.id)
    assert.match(body.error, /合并到「行列式的计算」/)
    // 合并后，并入的考点带上了原来的题
    const merged = await c.json('GET', `${base}/points/${det.id}/practice`, 200)
    assert.equal(merged.questions.length, 4)

    const none = await c.req('GET', `${base}/points/nope/practice`)
    assert.equal(none.status, 404)
    const nb = await none.json()
    assert.equal(nb.error, '考点不存在')
    assert.equal(nb.mergedInto, undefined)
    assert.equal((await c.req('GET', `/api/courses/nope/points/${det.id}/practice`)).status, 404)

    // 没有掌握度状态 → state: null，GET 不在库里建
    run(s.handle.ctx.db, 'DELETE FROM mastery WHERE course_id = ? AND point_id = ?', course.id, det.id)
    const r = await c.json('GET', `${base}/points/${det.id}/practice`, 200)
    assert.equal(r.state, null)
    assert.equal(get(s.handle.ctx.db, 'SELECT 1 AS x FROM mastery WHERE course_id = ? AND point_id = ?', course.id, det.id), undefined)
  } finally {
    await s.cleanup()
  }
})

/* ------------------------------ 纯函数 ------------------------------ */

test('matchVariants：考点名、别名命中的排前面，再按命中的题干数', () => {
  assert.deepEqual(matchVariants({ name: '需求弹性', aliases: [] }, ['简述需求价格弹性']), [])
  assert.deepEqual(
    matchVariants({ name: '行列式', aliases: ['代数余子式'] }, ['求极大无关组', '求极大无关组', '解矩阵方程 AX=B']).map((v) => v.family),
    ['cofactor_combination', 'determinant', 'max_independent_set', 'matrix_equation'],
  )
  assert.deepEqual(matchVariants({ name: '矩阵', aliases: [] }, ['$AX=B+2X$']).map((v) => v.family), ['matrix_equation'])
})

test('parseVariantId / variantStem：只认清单里的母题和合法 seed', () => {
  assert.deepEqual(parseVariantId('variant:matrix_equation:42'), { family: 'matrix_equation', seed: 42 })
  assert.deepEqual(parseVariantId('variant:cofactor_combination:0'), { family: 'cofactor_combination', seed: 0 })
  for (const bad of ['variant:constructor:1', 'variant:matrix_equation:-1', 'variant:matrix_equation:2147483648', 'variant:matrix_equation:1.5', 'variant:matrix_equation', 'q-123', 'variant:matrix_equation:42:x'])
    assert.equal(parseVariantId(bad), null, bad)
  const a = variantStem('matrix_equation', 42)
  assert.ok(a && a === variantStem('matrix_equation', 42))
})

test('mergedInto：顺着合并修正找到还在的考点', () => {
  const ops = [
    { op: 'merge' as const, from: ['a'], into: 'b' },
    { op: 'merge' as const, from: ['b', 'x'], into: 'c' },
    { op: 'merge' as const, from: ['p'], into: 'q' },
    { op: 'merge' as const, from: ['q'], into: 'p' },
  ]
  const live = new Set(['c', 'z'])
  assert.equal(mergedInto(ops, 'a', live), 'c')
  assert.equal(mergedInto(ops, 'x', live), 'c')
  assert.equal(mergedInto(ops, 'c', live), null, '还在的考点不算被合并')
  assert.equal(mergedInto(ops, 'nope', live), null)
  assert.equal(mergedInto(ops, 'p', live), null, '成环不死循环')
})

test('mistakeStatus：没错过不进错题本；最近答对 fixed；最近答错 pending，错 ≥ 2 次或考点暂停 stuck', () => {
  const A = (...xs: boolean[]) => xs.map((correct) => ({ correct })) // 新的在前
  assert.equal(mistakeStatus(A(true, true), false), null)
  assert.equal(mistakeStatus(A(false), false), 'pending')
  assert.equal(mistakeStatus(A(false, true), false), 'pending')
  assert.equal(mistakeStatus(A(false), true), 'stuck')
  assert.equal(mistakeStatus(A(false, false), false), 'stuck')
  assert.equal(mistakeStatus(A(false, true, false), false), 'stuck')
  assert.equal(mistakeStatus(A(true, false), false), 'fixed')
  assert.equal(mistakeStatus(A(true, false, false), true), 'fixed', '已经改对了，考点暂停也算 fixed')
})

test('summarizeByQuestion：按题汇总', () => {
  const m = summarizeByQuestion([
    { questionId: 'a', correct: false, at: '2027-01-01T00:00:00.000Z' },
    { questionId: 'b', correct: true, at: '2027-01-01T00:01:00.000Z' },
    { questionId: 'a', correct: true, at: '2027-01-01T00:02:00.000Z' },
  ] as any)
  assert.deepEqual(m.get('a'), { total: 2, wrong: 1, lastAt: '2027-01-01T00:02:00.000Z', lastCorrect: true })
  assert.deepEqual(m.get('b'), { total: 1, wrong: 0, lastAt: '2027-01-01T00:01:00.000Z', lastCorrect: true })
})
