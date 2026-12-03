import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PAPER_A, PAPER_B, PAPER_C, analyzedCourse, setup } from './test-helpers.ts'

async function pointsOf(c: any, courseId: string) {
  const r = await c.json('GET', `/api/courses/${courseId}/points`, 200)
  return { ...r, byName: new Map<string, any>(r.points.map((p: any) => [p.name, p])) }
}

test('学生修正：改名、合并、挪题、定层、排除；覆盖层可撤销', async () => {
  const s = await setup()
  const c = s.client
  try {
    const { course } = await analyzedCourse(c)
    const base = `/api/courses/${course.id}`
    const p0 = await pointsOf(c, course.id)
    const det = p0.byName.get('行列式的计算')
    const eq = p0.byName.get('矩阵方程')
    const eig = p0.byName.get('特征值与特征向量')
    const ind = p0.byName.get('向量组的极大无关组')

    // 改名：id 不变，旧名进别名
    const r1 = await c.json('POST', `${base}/overrides`, 201, { json: { op: 'rename', pointId: det.id, name: '行列式计算（含代数余子式）' } })
    assert.equal(r1.seqs.length, 1)
    const renamed = r1.points.find((p: any) => p.id === det.id)
    assert.equal(renamed.name, '行列式计算（含代数余子式）')
    assert.ok(renamed.aliases.includes('行列式的计算'))

    // 合并：矩阵方程并进行列式；题目和统计跟着走
    const r2 = await c.json('POST', `${base}/overrides`, 201, { json: { op: 'merge', from: [eq.id], into: det.id } })
    assert.equal(r2.points.some((p: any) => p.id === eq.id), false)
    const merged = r2.points.find((p: any) => p.id === det.id)
    assert.equal(merged.questions.length, 4)
    assert.equal(merged.stats.totalScore, 40)

    // 挪题 + 定层 + 排除（一次提交多条，按顺序应用）
    const indQ = ind.questions[0].id
    const r3 = await c.json('POST', `${base}/overrides`, 201, {
      json: {
        overrides: [
          { op: 'move_question', questionId: indQ, toPointId: eig.id },
          { op: 'set_tier', pointId: eig.id, tier: 'low' },
          { op: 'exclude', pointId: ind.id },
        ],
      },
    })
    assert.equal(r3.seqs.length, 3)
    const eig3 = r3.points.find((p: any) => p.id === eig.id)
    assert.ok(eig3.questionIds.includes(indQ))
    assert.equal(eig3.tier, 'low', '手动定层优先于考频')
    const ind3 = r3.points.find((p: any) => p.id === ind.id)
    assert.equal(ind3.tier, 'none')
    assert.equal(r3.overrides, 5)

    // 排除的考点 w = 0，不进排程；合并掉的考点不再出现在掌握度里
    const m = await c.json('GET', `${base}/mastery`, 200)
    assert.equal(m.states.find((x: any) => x.pointId === ind.id).w, 0)
    assert.equal(m.states.some((x: any) => x.pointId === eq.id), false)

    // 题目列表按生效归属
    const qs = (await c.json('GET', `${base}/questions?pointId=${eig.id}`, 200)).questions
    assert.ok(qs.some((q: any) => q.id === indQ))
    assert.ok(qs.every((q: any) => q.pointId === eig.id && q.pointName === '特征值与特征向量'))

    // 修正列表、撤销
    const list = (await c.json('GET', `${base}/overrides`, 200)).overrides
    assert.deepEqual(list.map((o: any) => o.op.op), ['rename', 'merge', 'move_question', 'set_tier', 'exclude'])
    const undone = await c.json('DELETE', `${base}/overrides/${list[1].seq}`, 200)
    assert.ok(undone.points.some((p: any) => p.id === eq.id), '撤销合并后矩阵方程回来了')
    await c.json('DELETE', `${base}/overrides/99999`, 404)
  } finally {
    await s.cleanup()
  }
})

test('修正校验：指向不存在的考点 / 题目、合并进自己、格式错误 → 400', async () => {
  const s = await setup()
  const c = s.client
  try {
    const { course } = await analyzedCourse(c)
    const base = `/api/courses/${course.id}/overrides`
    const pts = await pointsOf(c, course.id)
    const a = pts.points[0]
    const b = pts.points[1]
    assert.match((await c.json('POST', base, 400, { json: { op: 'rename', pointId: 'kp_nope', name: 'x' } })).error, /不存在/)
    assert.match((await c.json('POST', base, 400, { json: { op: 'merge', from: [a.id], into: a.id } })).error, /自己/)
    await c.json('POST', base, 400, { json: { op: 'move_question', questionId: 'nope', toPointId: a.id } })
    await c.json('POST', base, 400, { json: { op: 'set_tier', pointId: a.id, tier: 'super' } })
    await c.json('POST', base, 400, { json: { op: 'delete', pointId: a.id } })
    await c.json('POST', base, 400, { json: { op: 'rename', pointId: a.id, name: '' } })
    // 批内后一条引用前一条合并掉的考点 → 整批拒绝、不落库
    const inBatch = await c.json('POST', base, 400, {
      json: { overrides: [{ op: 'merge', from: [b.id], into: a.id }, { op: 'rename', pointId: b.id, name: 'x' }] },
    })
    assert.equal(inBatch.error, `这个考点已经合并到「${a.name}」，刷新后再改`)
    assert.equal((await c.json('GET', base, 200)).overrides.length, 0)
    // 已经合并掉的考点（例如另一个标签页里合并的）：报错说合并到哪了，不带内部 id
    await c.json('POST', base, 201, { json: { op: 'merge', from: [b.id], into: a.id } })
    const stale = await c.json('POST', base, 400, { json: { op: 'exclude', pointId: b.id } })
    assert.equal(stale.error, `这个考点已经合并到「${a.name}」，刷新后再改`)
    assert.doesNotMatch(stale.error, /kp_/)
    const gone = await c.json('POST', base, 400, { json: { op: 'rename', pointId: 'kp_nope', name: 'x' } })
    assert.doesNotMatch(gone.error, /kp_/)
  } finally {
    await s.cleanup()
  }
})

test('重跑分析不会冲掉学生修正', async () => {
  const s = await setup()
  const c = s.client
  try {
    const { course } = await analyzedCourse(c)
    const pts = await pointsOf(c, course.id)
    const det = pts.byName.get('行列式的计算')
    await c.json('POST', `/api/courses/${course.id}/overrides`, 201, { json: { op: 'rename', pointId: det.id, name: '行列式' } })
    await c.upload(course.id, [{ name: 'C.txt', data: PAPER_C }], 'past_paper')
    const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202)
    assert.equal((await c.waitJob(job.id)).status, 'done')
    // 模型看到的是学生改过的名字
    const mergeUser = s.llm.calls.filter((x) => x.step === 'merge_points').at(-1)!.user
    assert.match(mergeUser, /^E\d+ 行列式（又称：行列式的计算）/m)
    const after = await pointsOf(c, course.id)
    const p = after.points.find((x: any) => x.id === det.id)
    assert.equal(p.name, '行列式')
    // 假模型按旧名「行列式的计算」新建考点；后端发现它是已有考点的别名，并回已有考点，不产生重复考点
    assert.equal(after.points.length, 4)
    assert.equal(p.stats.papersHit, 3)
    assert.equal(after.unassignedQuestions, 0)
  } finally {
    await s.cleanup()
  }
})

test('合并修正继承的划重点标记不会在重跑分析时漏进基础层；撤销合并后恢复', async () => {
  const s = await setup()
  const c = s.client
  try {
    const course = await c.createCourse('线性代数')
    const base = `/api/courses/${course.id}`
    await c.upload(course.id, [{ name: '2022-2023期末A卷.txt', data: PAPER_A }], 'past_paper')
    await c.upload(course.id, [{ name: '2023-2024期末A卷.txt', data: PAPER_B }], 'past_paper')
    await c.upload(course.id, [{ name: '复习重点.txt', data: '必考：特征值' }], 'outline')
    const j1 = await c.json('POST', `${base}/analyze`, 202, { json: {} })
    assert.equal((await c.waitJob(j1.job.id)).status, 'done')
    const p0 = await pointsOf(c, course.id)
    const eig = p0.byName.get('特征值与特征向量')
    const ind = p0.byName.get('向量组的极大无关组')
    assert.equal(eig.outlineFlag, 'must')
    assert.equal(ind.outlineFlag, undefined)
    assert.equal(ind.tier, 'key') // 2 套里出现 1 套

    // 把「特征值」并进「极大无关组」：生效视图里继承必考
    const r = await c.json('POST', `${base}/overrides`, 201, { json: { op: 'merge', from: [eig.id], into: ind.id } })
    assert.equal(r.points.find((p: any) => p.id === ind.id).tier, 'must')

    // 加一套新卷重跑分析（归并时已有考点取自生效视图）
    await c.upload(course.id, [{ name: '2024-2025期末B卷.txt', data: PAPER_C }], 'past_paper')
    const j2 = await c.json('POST', `${base}/analyze`, 202)
    assert.equal((await c.waitJob(j2.job.id)).status, 'done')

    // 撤销合并：极大无关组回到按考频分层（3 套里出现 2 套 → key），没有被写进必考
    const list = (await c.json('GET', `${base}/overrides`, 200)).overrides
    const undone = await c.json('DELETE', `${base}/overrides/${list[0].seq}`, 200)
    const ind2 = undone.points.find((p: any) => p.id === ind.id)
    assert.equal(ind2.outlineFlag, undefined)
    assert.equal(ind2.tier, 'key')
    assert.equal(undone.points.find((p: any) => p.id === eig.id).outlineFlag, 'must')
  } finally {
    await s.cleanup()
  }
})
