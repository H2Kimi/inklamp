import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { math } from '@exam/core'
import { MIGRATIONS, openDb, schemaVersion } from './db.ts'
import { listAttempts } from './repo.ts'
import { analyzedCourse, setup, tmpDataDir } from './test-helpers.ts'

process.env.TZ = 'Asia/Shanghai'

function clock(iso: string) {
  let t = new Date(iso).getTime()
  return {
    now: () => new Date(t),
    advance: (min: number) => {
      t += min * 60_000
    },
  }
}

const byName = (pts: any[], name: string) => pts.find((x: any) => x.name === name)
const stemHas = (p: any, re: RegExp) => p.questions.find((q: any) => re.test(q.stem))

test('错题本：pending / stuck / fixed 的规则、变式题重新生成题干、跨课程带 courseName', async () => {
  const clk = clock('2027-01-03T10:00:00+08:00')
  const s = await setup({ now: clk.now })
  try {
    const c = s.client
    const { course: la } = await analyzedCourse(c)
    const { course: hm } = await analyzedCourse(c)
    await c.json('PATCH', `/api/courses/${hm.id}`, 200, { json: { name: '高等数学' } })
    const L = `/api/courses/${la.id}`
    const pts = (await c.json('GET', `${L}/points`, 200)).points
    const det = byName(pts, '行列式的计算')
    const eq = byName(pts, '矩阵方程')
    const set = byName(pts, '向量组的极大无关组')
    const eig = byName(pts, '特征值与特征向量')
    const A1 = stemHas(det, /四阶/).id
    const B1 = stemHas(det, /三阶行列式/).id
    const A2 = stemHas(eq, /B \+ X/).id
    const A3 = set.questions[0].id
    const B3 = stemHas(eig, /特征向量/).id
    const V = 'variant:matrix_equation:42'

    const attempt = (base: string, json: Record<string, unknown>) => {
      clk.advance(5)
      return c.json('POST', `${base}/attempts`, 201, { json: { confidence: 'maybe', seconds: 60, ...json } })
    }
    // 矩阵方程 A2：错一次（带原因和我的答案）→ pending
    await attempt(L, { questionId: A2, correct: false, cause: 'calc_slip', input: 'X = (1, 2)' })
    // 极大无关组 A3：错了又对 → fixed
    await attempt(L, { questionId: A3, correct: false })
    await attempt(L, { questionId: A3, correct: true })
    // 行列式 A1：先看讲解（冷做答错不计当天答错），再错三次 → stuck，考点也被暂停到明天
    await c.json('POST', `${L}/points/${det.id}/taught`, 200)
    await attempt(L, { questionId: A1, correct: false })
    await attempt(L, { questionId: A1, correct: false, cause: 'concept_confusion' })
    await attempt(L, { questionId: A1, correct: false })
    const ms = (await c.json('GET', `${L}/mastery`, 200)).states
    assert.equal(ms.find((x: any) => x.pointId === det.id).effectivePhase, 'parked')
    // 行列式 B1：只错一次，但考点暂停中 → stuck
    await attempt(L, { questionId: B1, correct: false })
    // 特征值 B3：只答对过 → 不进错题本
    await attempt(L, { questionId: B3, correct: true })
    // 变式题挂在特征值考点上：错一次 → pending
    await attempt(L, { questionId: V, pointId: eig.id, correct: false, grader: 'exact', input: '1,7;0,11;1,-8' })
    // 另一门课：错一次
    const hpts = (await c.json('GET', `/api/courses/${hm.id}/points`, 200)).points
    const hA2 = stemHas(byName(hpts, '矩阵方程'), /B \+ X/).id
    await attempt(`/api/courses/${hm.id}`, { questionId: hA2, correct: false })

    const allRes = await c.json('GET', '/api/mistakes', 200)
    assert.deepEqual(allRes.counts, { pending: 3, stuck: 2, fixed: 1 })
    assert.equal(allRes.items.length, 6)
    const item = (cid: string, qid: string) => allRes.items.find((x: any) => x.courseId === cid && x.questionId === qid)
    assert.equal(item(la.id, A2).status, 'pending')
    assert.equal(item(la.id, A3).status, 'fixed')
    assert.equal(item(la.id, A1).status, 'stuck')
    assert.equal(item(la.id, B1).status, 'stuck')
    assert.equal(item(la.id, B3), undefined)
    assert.equal(item(la.id, V).status, 'pending')
    assert.equal(item(hm.id, hA2).status, 'pending')
    // 新的在前
    assert.deepEqual(allRes.items.map((x: any) => x.lastAt), [...allRes.items.map((x: any) => x.lastAt)].sort().reverse())
    assert.equal(allRes.items[0].courseId, hm.id)

    // 字段
    const a2 = item(la.id, A2)
    assert.equal(a2.courseName, '线性代数')
    assert.equal(a2.pointId, eq.id)
    assert.equal(a2.pointName, '矩阵方程')
    assert.match(a2.stem, /矩阵方程/)
    assert.equal(a2.year, '2022-2023')
    assert.equal(a2.score, 10)
    assert.equal(a2.variant, undefined)
    assert.equal(a2.wrongCount, 1)
    assert.equal(a2.lastCause, 'calc_slip')
    assert.deepEqual(Object.keys(a2.attempts[0]).sort(), ['at', 'cause', 'confidence', 'correct', 'grader', 'input'])
    assert.equal(a2.attempts[0].input, 'X = (1, 2)')
    const a1 = item(la.id, A1)
    assert.equal(a1.wrongCount, 3)
    assert.equal(a1.lastCause, 'concept_confusion', '最近一次带原因的错')
    assert.equal(a1.attempts.length, 3)
    assert.ok(a1.attempts[0].at > a1.attempts[1].at, '作答新的在前')
    assert.equal(a1.attempts[0].cause, undefined)
    assert.equal(a1.attempts[1].cause, 'concept_confusion')
    const a3 = item(la.id, A3)
    assert.equal(a3.wrongCount, 1)
    assert.deepEqual(a3.attempts.map((x: any) => x.correct), [true, false])
    const v = item(la.id, V)
    assert.deepEqual(v.variant, { family: 'matrix_equation', seed: 42 })
    assert.equal(v.stem, math.variantMatrixEquation(42).stem, '同一 seed 重新生成的题干')
    assert.equal(v.pointId, eig.id)
    assert.equal(v.pointName, '特征值与特征向量')
    assert.equal(v.year, undefined)
    assert.equal(v.score, undefined)
    assert.equal(v.attempts[0].input, '1,7;0,11;1,-8')
    assert.equal(v.attempts[0].grader, 'exact')
    assert.equal(item(hm.id, hA2).courseName, '高等数学')

    // 按课程、按状态过滤；counts 不受 status 影响
    const onlyL = await c.json('GET', `/api/mistakes?courseId=${la.id}`, 200)
    assert.deepEqual(onlyL.counts, { pending: 2, stuck: 2, fixed: 1 })
    assert.ok(onlyL.items.every((x: any) => x.courseId === la.id))
    const stuck = await c.json('GET', `/api/mistakes?courseId=${la.id}&status=stuck`, 200)
    assert.deepEqual(stuck.items.map((x: any) => x.questionId).sort(), [A1, B1].sort())
    assert.deepEqual(stuck.counts, onlyL.counts)
    const fixed = await c.json('GET', '/api/mistakes?status=fixed', 200)
    assert.deepEqual(fixed.items.map((x: any) => x.questionId), [A3])
    assert.equal((await c.json('GET', '/api/mistakes?courseId=&status=', 200)).items.length, 6, '空参数当作没传')
    assert.equal((await c.req('GET', '/api/mistakes?status=bogus')).status, 400)
    assert.equal((await c.req('GET', '/api/mistakes?courseId=nope')).status, 404)

    // 第二天暂停结束：只错过一次的 B1 回到 pending，错过两次的 A1 仍是 stuck
    clk.advance(24 * 60)
    const next = await c.json('GET', `/api/mistakes?courseId=${la.id}`, 200)
    assert.equal(next.items.find((x: any) => x.questionId === B1).status, 'pending')
    assert.equal(next.items.find((x: any) => x.questionId === A1).status, 'stuck')

    // 学生把特征值、矩阵方程都并进行列式：错题跟着生效视图走
    await c.json('POST', `${L}/overrides`, 201, { json: { op: 'merge', from: [eig.id, eq.id], into: det.id } })
    const merged = await c.json('GET', `/api/mistakes?courseId=${la.id}`, 200)
    for (const qid of [A2, V]) {
      const x = merged.items.find((i: any) => i.questionId === qid)
      assert.equal(x.pointId, det.id, qid)
      assert.equal(x.pointName, '行列式的计算')
    }

    // 删掉 2022-2023 卷：它的题不再显示，别的照旧
    const src = (await c.json('GET', `${L}/sources`, 200)).sources.find((x: any) => x.fileName.startsWith('2022-2023'))
    await c.json('DELETE', `${L}/sources/${src.id}`, 200)
    const after = await c.json('GET', `/api/mistakes?courseId=${la.id}`, 200)
    assert.deepEqual(after.items.map((x: any) => x.questionId).sort(), [B1, V].sort())
  } finally {
    await s.cleanup()
  }
})

test('错题本：没有作答时为空；没有课程时为空', async () => {
  const s = await setup()
  try {
    assert.deepEqual(await s.client.json('GET', '/api/mistakes', 200), { items: [], counts: { pending: 0, stuck: 0, fixed: 0 } })
    const { course } = await analyzedCourse(s.client)
    assert.deepEqual((await s.client.json('GET', `/api/mistakes?courseId=${course.id}`, 200)).items, [])
  } finally {
    await s.cleanup()
  }
})

test('作答 input：存进新列，GET attempts 返回；空串当没写；超过 2000 字 400', async () => {
  const s = await setup()
  try {
    const c = s.client
    const { course } = await analyzedCourse(c)
    const base = `/api/courses/${course.id}`
    const pts = (await c.json('GET', `${base}/points`, 200)).points
    const q = pts[0].questions[0].id
    const body = (input?: string) => ({ questionId: q, correct: false, confidence: 'guess', seconds: 10, ...(input === undefined ? {} : { input }) })

    const long = await c.req('POST', `${base}/attempts`, { json: body('答'.repeat(2001)) })
    assert.equal(long.status, 400)
    assert.match((await long.json()).error, /input/)
    const r1 = await c.json('POST', `${base}/attempts`, 201, { json: body('答'.repeat(2000)) })
    assert.equal(r1.attempt.input.length, 2000)
    const r2 = await c.json('POST', `${base}/attempts`, 201, { json: body('\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix}\n第二行') })
    const r3 = await c.json('POST', `${base}/attempts`, 201, { json: body('') })
    assert.equal(r3.attempt.input, undefined)
    const r4 = await c.json('POST', `${base}/attempts`, 201, { json: body() })
    assert.equal(r4.attempt.input, undefined)
    assert.equal((await c.req('POST', `${base}/attempts`, { json: { ...body(), input: 123 } })).status, 400)

    const list = (await c.json('GET', `${base}/attempts`, 200)).attempts
    const byId = new Map(list.map((a: any) => [a.id, a]))
    assert.equal((byId.get(r1.attempt.id) as any).input, '答'.repeat(2000))
    assert.equal((byId.get(r2.attempt.id) as any).input, '\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix}\n第二行')
    assert.equal('input' in (byId.get(r3.attempt.id) as any), false)
    assert.equal('input' in (byId.get(r4.attempt.id) as any), false)
    // 不在 data_json 里重复存
    const raw = s.handle.ctx.db.prepare('SELECT data_json, input FROM attempts WHERE id = ?').get(r2.attempt.id) as { data_json: string; input: string }
    assert.equal(JSON.parse(raw.data_json).input, undefined)
    assert.equal(raw.input, r2.attempt.input)
    // 错题本里也有
    const m = await c.json('GET', `/api/mistakes?courseId=${course.id}`, 200)
    assert.equal(m.items[0].attempts.length, 4)
    assert.equal(m.items[0].attempts[2].input, r2.attempt.input)
  } finally {
    await s.cleanup()
  }
})

test('迁移只追加：老库（第 1 版）升级后旧作答照常读，input 为空', () => {
  const dir = tmpDataDir()
  try {
    const file = join(dir, 'app.db')
    const old = new DatabaseSync(file)
    old.exec(MIGRATIONS[0])
    old.exec('PRAGMA user_version = 1')
    old.exec(`INSERT INTO courses (id, name, base, created_at, updated_at) VALUES ('c1', '线代', 'zero', '2027-01-01', '2027-01-01')`)
    old.prepare('INSERT INTO attempts (id, course_id, point_id, question_id, at, correct, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'a1', 'c1', 'p1', 'q1', '2027-01-01T00:00:00.000Z', 0,
      JSON.stringify({ id: 'a1', pointId: 'p1', questionId: 'q1', at: '2027-01-01T00:00:00.000Z', correct: false, confidence: 'sure', hints: 0, seconds: 1, novel: false, grader: 'self' }),
    )
    old.close()
    const db = openDb(file)
    assert.equal(schemaVersion(db), MIGRATIONS.length)
    const list = listAttempts(db, 'c1', 10)
    assert.equal(list.length, 1)
    assert.equal(list[0].id, 'a1')
    assert.equal('input' in list[0], false)
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'login_codes'").get())
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
