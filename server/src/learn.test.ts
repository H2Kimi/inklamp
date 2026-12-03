import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzedCourse, setup } from './test-helpers.ts'
import { recentBlock } from './routes/learn.ts'

process.env.TZ = 'Asia/Shanghai'

/** 可拨动的时钟 */
function clock(iso: string) {
  let t = new Date(iso).getTime()
  return {
    now: () => new Date(t),
    advance: (min: number) => {
      t += min * 60_000
    },
  }
}

async function prepared(now: () => Date) {
  const s = await setup({ now })
  const { course } = await analyzedCourse(s.client)
  await s.client.json('PATCH', `/api/courses/${course.id}`, 200, { json: { examAt: '2027-01-10' } })
  const pts = (await s.client.json('GET', `/api/courses/${course.id}/points`, 200)).points
  return { s, c: s.client, course, pts }
}

test('提交作答：更新掌握度、返回跟进动作和新的预计分', async () => {
  const clk = clock('2027-01-03T10:00:00+08:00')
  const { s, c, course, pts } = await prepared(clk.now)
  try {
    const base = `/api/courses/${course.id}`
    const det = pts.find((p: any) => p.name === '行列式的计算')
    const q = det.questions[0]
    const f0 = (await c.json('GET', `${base}/forecast`, 200)).forecast

    // 没讲过：答对且有把握 = 预测试通过，跳过讲解，但仍在学习轮（连对 3 次且隔 2 小时才进复习）
    const r1 = await c.json('POST', `${base}/attempts`, 201, {
      json: { questionId: q.id, correct: true, confidence: 'sure', seconds: 120 },
    })
    assert.equal(r1.attempt.pointId, det.id, 'pointId 按题目归属自动补上')
    assert.equal(r1.attempt.grader, 'self')
    assert.equal(r1.state.phase, 'learning')
    assert.equal(r1.state.streak, 1)
    assert.ok(r1.state.stability > 0)
    assert.deepEqual(r1.followUps, [])
    assert.ok(r1.forecast.expected > f0.expected, '答对后预计分上升')

    // 另一个考点：先看往年题的考法（「看完了，开始练」），再很有把握地答错 → 当天复测
    const eq = pts.find((p: any) => p.name === '矩阵方程')
    const taught = await c.json('POST', `${base}/points/${eq.id}/taught`, 200)
    assert.equal(taught.state.phase, 'learning')
    assert.equal(taught.state.taughtAt, undefined, '只看了考法不算听过课')
    assert.equal((await c.json('GET', `${base}/practice/status`, 200)).memory[eq.id], 'unlearned', '没做过题、没听过课：还是「还没学」，不是「快忘了」')
    clk.advance(30)
    const r2 = await c.json('POST', `${base}/attempts`, 201, {
      json: { questionId: eq.questions[0].id, correct: false, confidence: 'sure', seconds: 300, cause: 'concept_confusion' },
    })
    assert.equal(r2.state.phase, 'learning')
    assert.deepEqual(r2.followUps.map((f: any) => f.kind), ['retest_today'])
    // 当天第二次答错 → 暂停到次日并检查前置
    clk.advance(70)
    const r3 = await c.json('POST', `${base}/attempts`, 201, {
      json: { questionId: eq.questions[0].id, correct: false, confidence: 'maybe', seconds: 300 },
    })
    assert.deepEqual(r3.followUps.map((f: any) => f.kind).sort(), ['check_prereq', 'park'])
    assert.equal(r3.state.wrongToday, 2, 'learner 的扩展字段原样保存')

    // 变式题：题目 id 不在库里，带上 pointId 即可
    const r4 = await c.json('POST', `${base}/attempts`, 201, {
      json: { questionId: 'variant:matrix_equation:42', pointId: det.id, correct: true, confidence: 'sure', seconds: 200, novel: true, grader: 'exact' },
    })
    assert.equal(r4.attempt.novel, true)

    const list = (await c.json('GET', `${base}/attempts?limit=2`, 200)).attempts
    assert.equal(list.length, 2)
    assert.equal(list[0].questionId, 'variant:matrix_equation:42')

    const mastery = await c.json('GET', `${base}/mastery`, 200)
    const st = mastery.states.find((x: any) => x.pointId === eq.id)
    assert.equal(st.effectivePhase, 'parked')
  } finally {
    await s.cleanup()
  }
})

test('作答校验：缺字段、未知考点、没有归属又没给 pointId、未来时间', async () => {
  const clk = clock('2027-01-03T10:00:00+08:00')
  const { s, c, course, pts } = await prepared(clk.now)
  try {
    const base = `/api/courses/${course.id}/attempts`
    await c.json('POST', base, 400, { json: { questionId: pts[0].questions[0].id, correct: true } })
    await c.json('POST', base, 400, { json: { questionId: 'x', correct: true, confidence: 'certain', seconds: 1 } })
    assert.match((await c.json('POST', base, 400, { json: { questionId: 'x', correct: true, confidence: 'sure', seconds: 1 } })).error, /pointId/)
    await c.json('POST', base, 404, { json: { questionId: 'x', pointId: 'kp_nope', correct: true, confidence: 'sure', seconds: 1 } })
    assert.match(
      (await c.json('POST', base, 400, {
        json: { questionId: 'x', pointId: pts[0].id, correct: true, confidence: 'sure', seconds: 1, at: '2027-02-01T10:00:00+08:00' },
      })).error,
      /晚于现在/,
    )
    await c.json('POST', `/api/courses/${course.id}/points/kp_nope/taught`, 404)
  } finally {
    await s.cleanup()
  }
})

test('预计卷面分与当天计划', async () => {
  const clk = clock('2027-01-03T09:00:00+08:00')
  const { s, c, course, pts } = await prepared(clk.now)
  try {
    const fc = await c.json('GET', `/api/courses/${course.id}/forecast`, 200)
    assert.equal(fc.examAt, '2027-01-10')
    assert.equal(fc.forecast.courseId, course.id)
    assert.ok(fc.forecast.low <= fc.forecast.expected && fc.forecast.expected <= fc.forecast.high)
    assert.ok(fc.forecast.expected >= 0 && fc.forecast.high <= 100)
    assert.equal(fc.points.length, pts.length)
    assert.ok(fc.points.every((p: any) => p.pAtExam > 0 && p.pAtExam < 1 && p.phase === 'unseen'))

    const { plan } = await c.json('GET', `/api/plan?budgetMin=120&bedtime=23:30`, 200)
    assert.equal(plan.date, '2027-01-03')
    assert.equal(plan.budgetMin, 120)
    assert.ok(plan.items.length > 0)
    const used = plan.items.reduce((a: number, it: any) => a + it.minutes, 0)
    assert.ok(used <= 120)
    for (const it of plan.items) {
      assert.equal(it.courseId, course.id)
      assert.equal(it.courseName, '线性代数')
      assert.ok(pts.some((p: any) => p.id === it.pointId && p.name === it.pointName))
      assert.match(it.start, /^\d{2}:\d{2}$/)
    }
    assert.equal(plan.horizons[course.id], 'mid')

    // 只排某一门课、预算为 0、参数错误
    const only = await c.json('GET', `/api/plan?courseId=${course.id}&date=2027-01-04&budgetMin=0`, 200)
    assert.equal(only.plan.items.length, 0)
    await c.json('GET', '/api/plan?courseId=nope', 404)
    await c.json('GET', '/api/plan?date=2027/01/04', 400)
    await c.json('GET', '/api/plan?budgetMin=-5', 400)
    await c.json('GET', '/api/plan?bedtime=25:00', 400)

    // 考试已过：不再排
    const late = await c.json('GET', '/api/plan?date=2027-01-11', 200)
    assert.equal(late.plan.items.length, 0)
  } finally {
    await s.cleanup()
  }
})

test('改考试日期和基础会同步到掌握度', async () => {
  const clk = clock('2027-01-03T09:00:00+08:00')
  const { s, c, course } = await prepared(clk.now)
  try {
    const m0 = await c.json('GET', `/api/courses/${course.id}/mastery`, 200)
    assert.ok(m0.states.every((x: any) => x.examAt === '2027-01-10' && x.base === 'zero'))
    await c.json('PATCH', `/api/courses/${course.id}`, 200, { json: { examAt: '2027-01-15T14:00', base: 'reviewed' } })
    const m1 = await c.json('GET', `/api/courses/${course.id}/mastery`, 200)
    assert.equal(m1.entry, 'pretest_first')
    assert.ok(m1.states.every((x: any) => x.examAt === '2027-01-15T14:00' && x.base === 'reviewed'))
  } finally {
    await s.cleanup()
  }
})

test('当天重排：上午新学过的计入上限；刚连续学了多久从作答记录接着算', async () => {
  const clk = clock('2027-01-03T08:00:00+08:00')
  const { s, c, course, pts } = await prepared(clk.now)
  try {
    const base = `/api/courses/${course.id}`
    // 0 基础每天新学上限 4：上午把 4 个考点都讲了
    for (const p of pts) await c.json('POST', `${base}/points/${p.id}/taught`, 200)
    clk.advance(5 * 60)
    const { plan } = await c.json('GET', `/api/plan?budgetMin=300&bedtime=23:30`, 200)
    assert.equal(plan.items.filter((it: any) => it.action === 'teach' || it.action === 'pretest').length, 0, '重排后不再新学')

    // 刚连续做了 48 分钟题（同一门课），2 分钟后重排：第一项要等休息之后
    const det = pts.find((p: any) => p.name === '行列式的计算')
    for (let i = 0; i < 4; i++) {
      clk.advance(12)
      await c.json('POST', `${base}/attempts`, 201, { json: { questionId: det.questions[0].id, correct: true, confidence: 'maybe', seconds: 12 * 60 } })
    }
    clk.advance(2)
    const again = (await c.json('GET', `/api/plan?budgetMin=300&bedtime=23:30`, 200)).plan
    assert.ok(again.items.length > 0)
    const first = again.items[0].start
    const nowHm = `${String(clk.now().getHours()).padStart(2, '0')}:${String(clk.now().getMinutes()).padStart(2, '0')}`
    assert.ok(first > nowHm || again.items[0].minutes <= 2, `第一项 ${first} 应在休息之后（现在 ${nowHm}）`)
  } finally {
    await s.cleanup()
  }
})

test('recentBlock：同一门课、间隔不到 10 分钟的作答连成一段', () => {
  const now = new Date('2027-01-03T10:00:00Z')
  const row = (courseId: string, hm: string, seconds: number) => ({ courseId, at: `2027-01-03T${hm}:00Z`, seconds })
  // 09:10–09:30（20 分钟题）、09:32–09:58（26 分钟题）→ 一段 48 分钟
  assert.deepEqual(recentBlock([row('A', '09:30', 1200), row('A', '09:58', 1560)], now), { courseId: 'A', minutes: 48, endAt: '2027-01-03T09:58:00.000Z' })
  // 中间隔了 ≥ 10 分钟：只算最后一段
  assert.equal(recentBlock([row('A', '09:20', 600), row('A', '09:55', 600)], now)?.minutes, 10)
  // 换了课：只算最后那门课
  assert.equal(recentBlock([row('B', '09:45', 600), row('A', '09:55', 600)], now)?.courseId, 'A')
  assert.equal(recentBlock([row('B', '09:45', 600), row('A', '09:55', 600)], now)?.minutes, 10)
  // 最后一次作答已经过去 ≥ 10 分钟：休息过了
  assert.equal(recentBlock([row('A', '09:40', 600)], now), undefined)
  assert.equal(recentBlock([], now), undefined)
})

test('及格线和预计分按卷面总分算：150 分的卷不会被截到 100', async () => {
  const { learner } = await import('@exam/core')
  const st = (id: string, w: number) => ({ ...learner.initMastery({ pointId: id, courseId: 'x', w, examAt: '2027-01-10', base: 'reviewed' }), prior: 0.95 })
  const f = learner.forecast('x', [st('a', 80), st('b', 70)], { totalScore: 150 })
  assert.ok(f.expected > 100 && f.high <= 150)
})
