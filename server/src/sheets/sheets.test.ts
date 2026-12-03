import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LlmJsonRequest } from '@exam/core'
import { createApp } from '../app.ts'
import { setMeta } from '../repo.ts'
import { solutionKey } from '../solutions.ts'
import { FakeLlm, PAPER_A, PAPER_B, TestClient, analyzedCourse, fakeExtract, setup, testConfig, tmpDataDir } from '../test-helpers.ts'
import { sheetsIdle } from './common.ts'
import { sheetKey } from './store.ts'

/** 没有任何母题的课（M2-I 之后线代的必考、重点点都有母题了）：测「往年题、没有程序答案」那条路 */
const PAPER_ECON = `某大学 2023-2024学年第一学期 微观经济学 期末考试 A卷
一、简答题（每题10分，共20分）
1. 简述需求价格弹性的含义及其影响因素。
2. 说明边际效用递减规律。
`

/** 假模型：自测单、一页纸按提示词里的考点编号各写一份；其余步骤（提取、归并）交给 FakeLlm */
class SheetFake extends FakeLlm {
  gate: Promise<void> | null = null
  async chatJson<T>(req: LlmJsonRequest<T>) {
    if (req.step !== 'self_test' && req.step !== 'one_page') return super.chatJson(req)
    const user = String(req.user)
    this.calls.push({ step: req.step, user })
    if (this.gate) await this.gate
    const refs = [...user.matchAll(/^(P\d+) ([^｜（]+)/gm)].map((m) => ({ ref: m[1], name: m[2].trim() }))
    const raw =
      req.step === 'self_test'
        ? { groups: refs.map((r) => ({ p: r.ref, q: `${r.name}考什么？`, a: `- 要点一 $a_{11}$\n- 要点二` })) }
        : {
            items: refs.flatMap((r, i) => [
              { p: r.ref, k: 'formula', t: `${r.name}的公式 $x^${i}$`, imp: 3 },
              { p: r.ref, k: 'pitfall', t: `${r.name}别算错`, imp: 1 },
              { p: r.ref, k: 'define', t: `${r.name}的定义`, imp: 2 },
            ]),
          }
    return { data: req.validate(raw), usage: { promptTokens: 1000, completionTokens: 500, model: 'fake' }, cached: false, costYuan: 0.002 }
  }
}

async function sheetSetup(o: { llm?: FakeLlm | null; now?: () => Date; dataDir?: string } = {}) {
  const s = await setup({ llm: o.llm === undefined ? new SheetFake() : o.llm, ...(o.now ? { now: o.now } : {}), ...(o.dataDir ? { dataDir: o.dataDir } : {}) })
  const { course } = await analyzedCourse(s.client, [
    ['2022-2023期末A卷.txt', PAPER_A],
    ['2023-2024期末A卷.txt', PAPER_B],
  ])
  const points = (await s.client.json('GET', `/api/courses/${course.id}/points`, 200)).points as any[]
  const byName = (n: string) => points.find((p) => p.name === n)
  return { ...s, course, points, byName, url: (p = '') => `/api/courses/${course.id}${p}` }
}

test('自测单：必考、重点每个一组（低频、不考不进），必考在前；写过就存下，再要不调模型', async () => {
  const s = await sheetSetup()
  try {
    const fake = s.llm as SheetFake
    const g0 = await s.client.json('GET', s.url('/sheet'), 200)
    assert.equal(g0.status, 'missing')
    assert.equal(g0.ready, true)
    assert.equal(g0.needKey, false)
    assert.equal(g0.sheet, null)

    const v = await s.client.json('POST', s.url('/sheet'), 201, { json: {} })
    const tiers = new Map(s.points.map((p) => [p.id, p.tier]))
    const want = s.points.filter((p) => p.tier === 'must' || p.tier === 'key').map((p) => p.id)
    assert.ok(want.length >= 3)
    assert.deepEqual(new Set(v.sheet.groups.map((g: any) => g.pointId)), new Set(want), '必考、重点全覆盖')
    const order = v.sheet.groups.map((g: any) => tiers.get(g.pointId))
    assert.deepEqual(order, [...order].sort((a, b) => (a === 'must' ? 0 : 1) - (b === 'must' ? 0 : 1)), '必考在前')
    for (const g of v.sheet.groups) {
      assert.match(g.q, /考什么？$/)
      assert.equal(g.a, '要点一 $a_{11}$\n要点二')
      assert.equal(g.mark, null)
    }
    assert.equal(v.status, 'ready')
    assert.equal(fake.stepsCalled('self_test'), 1)
    // 提示词：往年题进 <资料> 块
    const user = fake.calls.find((c) => c.step === 'self_test')!.user
    assert.match(user, /<资料 说明=/)
    assert.match(user, /往年题：解矩阵方程/)

    // 再要：200 原样，不调模型
    await s.client.json('POST', s.url('/sheet'), 200, { json: {} })
    const g1 = await s.client.json('GET', s.url('/sheet'), 200)
    assert.equal(g1.status, 'ready')
    assert.equal(fake.stepsCalled('self_test'), 1)

    // 把一个考点降成低频：考点变了（stale），这一组不再显示；重写后只剩必考和重点
    const key = s.points.find((p) => p.tier === 'must')!
    await s.client.json('POST', s.url('/overrides'), 201, { json: { op: 'set_tier', pointId: key.id, tier: 'low' } })
    const st = await s.client.json('GET', s.url('/sheet'), 200)
    assert.equal(st.status, 'stale')
    assert.ok(!st.sheet.groups.some((g: any) => g.pointId === key.id))
    const v2 = await s.client.json('POST', s.url('/sheet'), 201, { json: {} })
    assert.equal(fake.stepsCalled('self_test'), 2, '考点变了才重做')
    assert.equal(v2.status, 'ready')
    assert.ok(!v2.sheet.groups.some((g: any) => g.pointId === key.id))
  } finally {
    await s.cleanup()
  }
})

test('自测单：同时来的两个请求只调一次模型', async () => {
  const s = await sheetSetup()
  try {
    const fake = s.llm as SheetFake
    let open!: () => void
    fake.gate = new Promise((r) => (open = r))
    const a = s.client.json('POST', s.url('/sheet'), 201, { json: {} })
    const b = s.client.json('POST', s.url('/sheet'), 201, { json: {} })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal((await s.client.json('GET', s.url('/sheet'), 200)).generating, true)
    open()
    const [ra, rb] = await Promise.all([a, b])
    assert.equal(fake.stepsCalled('self_test'), 1)
    assert.deepEqual(ra.sheet.groups, rb.sheet.groups)
    await sheetsIdle(s.handle.ctx)
  } finally {
    await s.cleanup()
  }
})

test('典型题和答案来源：换数题程序算；往年题用存下的 AI 解答（取答案行）；都没有就不带答案', async () => {
  const s = await sheetSetup()
  try {
    const v = await s.client.json('POST', s.url('/sheet'), 201, { json: {} })
    const group = (name: string) => v.sheet.groups.find((g: any) => g.pointId === s.byName(name).id)
    // 矩阵方程：考点名命中母题 → 换数题，答案由程序算
    const me = group('矩阵方程').example
    assert.equal(me.kind, 'variant')
    assert.match(me.questionId, /^variant:matrix_equation:\d+$/)
    assert.equal(me.answer.by, 'program')
    assert.match(me.answer.text, /^\$X=\\begin\{pmatrix\}/)
    assert.match(me.source, /换数字/)
    // 同一门课再读：同一道换数题（屏幕和打印版对得上）
    const again = await s.client.json('GET', s.url('/sheet'), 200)
    assert.equal(again.sheet.groups.find((g: any) => g.pointId === s.byName('矩阵方程').id).example.questionId, me.questionId)

    // 行列式的计算：M2-I 起有「行列式计算」母题 → 也是换数题、程序算
    const detVar = group('行列式的计算').example
    assert.equal(detVar.kind, 'variant')
    assert.match(detVar.questionId, /^variant:determinant:\d+$/)
    assert.equal(detVar.answer.by, 'program')

    // 没有母题的课：往年题，程序算不出，也没存过解答 → 不带答案
    const { course: econ } = await analyzedCourse(s.client, [['2023-2024期末A卷.txt', PAPER_ECON]])
    const econUrl = (p: string) => `/api/courses/${econ.id}${p}`
    const ev = await s.client.json('POST', econUrl('/sheet'), 201, { json: {} })
    const pastGroup = ev.sheet.groups.find((g: any) => g.example?.kind === 'past')
    assert.ok(pastGroup, '经济学课的考点没有母题、用往年题')
    const det = pastGroup.example
    assert.equal(det.answer, null)
    assert.match(det.source, /卷 · 一、简答题 · 10 分$/)

    // 在练习页存下一份 AI 解答之后：取「答案：」那一行
    setMeta(
      s.handle.ctx.db,
      solutionKey(econ.id, det.questionId),
      JSON.stringify({ v: 1, questionId: det.questionId, text: '1. 按第一行展开。\n2. 算出来。\n\n答案：$D=-282$', model: 'fake', promptVersion: 'past-solution-v1', costYuan: 0.001, createdAt: new Date().toISOString() }),
    )
    const after = await s.client.json('GET', econUrl('/sheet'), 200)
    const det2 = after.sheet.groups.find((g: any) => g.pointId === pastGroup.pointId).example
    assert.equal(det2.questionId, det.questionId)
    assert.deepEqual(det2.answer, { text: '$D=-282$', by: 'model' })
  } finally {
    await s.cleanup()
  }
})

test('「不会」写进复习信号：记一次自评答错（把握默认），计划会排它；同一天改标的规则；错题本里没有它', async () => {
  let t = new Date('2027-01-03T10:00:00+08:00')
  const s = await sheetSetup({ now: () => t })
  try {
    const v = await s.client.json('POST', s.url('/sheet'), 201, { json: {} })
    const pid = v.sheet.groups[0].pointId
    // 先在练习里做对一次，让它有记忆
    await s.client.json('POST', s.url('/attempts'), 201, {
      json: { questionId: `variant:matrix_equation:7`, pointId: pid, correct: true, confidence: 'sure', seconds: 120, grader: 'cas' },
    })
    t = new Date('2027-01-05T10:00:00+08:00')
    const before = (await s.client.json('GET', s.url('/mastery'), 200)).states.find((x: any) => x.pointId === pid)

    const r = await s.client.json('POST', s.url('/sheet/marks'), 200, { json: { pointId: pid, mark: 'dontknow', seconds: 40 } })
    assert.equal(r.recorded, true)
    assert.deepEqual(r.mark.mark, 'dontknow')
    assert.equal(r.mark.today, true)
    assert.equal(r.counts.markedToday, 1)
    assert.equal(r.counts.dontKnowToday, 1)

    const attempts = (await s.client.json('GET', s.url('/attempts'), 200)).attempts
    const a = attempts[0]
    assert.equal(a.questionId, `sheet:${pid}`)
    assert.equal(a.pointId, pid)
    assert.equal(a.correct, false)
    assert.equal(a.grader, 'self')
    assert.equal(a.confidence, 'maybe')
    assert.equal(a.confidenceDefault, true)
    assert.equal(a.seconds, 40)

    const after = (await s.client.json('GET', s.url('/mastery'), 200)).states.find((x: any) => x.pointId === pid)
    assert.equal(after.streak, 0, '答错清零连对')
    assert.ok(after.stability <= before.stability, '记忆强度不升')
    assert.equal(after.wrongToday, 1)
    // 计划：这个考点今天要练（复习信号进了计划）
    const { plan } = await s.client.json('GET', `/api/plan?courseId=${s.course.id}&budgetMin=240&bedtime=23:30`, 200)
    assert.ok(plan.items.some((it: any) => it.pointId === pid), '计划里有这个考点')

    // 同一天：一样的不再记；改成「会」只改显示，不撤回；再改成「不会」又记一次
    const n0 = attempts.length
    assert.equal((await s.client.json('POST', s.url('/sheet/marks'), 200, { json: { pointId: pid, mark: 'dontknow' } })).recorded, false)
    const k = await s.client.json('POST', s.url('/sheet/marks'), 200, { json: { pointId: pid, mark: 'know' } })
    assert.equal(k.recorded, false)
    assert.equal(k.mark.mark, 'know')
    assert.equal((await s.client.json('GET', s.url('/attempts'), 200)).attempts.length, n0)
    assert.equal((await s.client.json('POST', s.url('/sheet/marks'), 200, { json: { pointId: pid, mark: 'dontknow' } })).recorded, true)
    assert.equal((await s.client.json('GET', s.url('/attempts'), 200)).attempts.length, n0 + 1)

    // 「会」：弱证据（答对但没把握）
    const other = v.sheet.groups[1].pointId
    const kn = await s.client.json('POST', s.url('/sheet/marks'), 200, { json: { pointId: other, mark: 'know' } })
    assert.equal(kn.recorded, true)
    const ka = (await s.client.json('GET', s.url('/attempts'), 200)).attempts[0]
    assert.equal(ka.correct, true)
    assert.equal(ka.confidence, 'maybe')

    // 错题本只收有题干的题：自测单的自评不进去
    const m = await s.client.json('GET', `/api/mistakes?courseId=${s.course.id}`, 200)
    assert.ok(!m.items.some((x: any) => String(x.questionId).startsWith('sheet:')))

    // 第二天：显示上次标的，但不算今天的
    t = new Date('2027-01-06T09:00:00+08:00')
    const next = await s.client.json('GET', s.url('/sheet'), 200)
    const g = next.sheet.groups.find((x: any) => x.pointId === pid)
    assert.equal(g.mark.mark, 'dontknow')
    assert.equal(g.mark.today, false)
    assert.equal(next.counts.markedToday, 0)
    const st = await s.client.json('GET', s.url('/sheet/status'), 200)
    assert.equal(st.groups, v.sheet.groups.length)
    assert.equal(st.markedToday, 0)

    // 不在自测单里的考点、参数不对
    await s.client.json('POST', s.url('/sheet/marks'), 404, { json: { pointId: 'nope', mark: 'know' } })
    await s.client.json('POST', s.url('/sheet/marks'), 400, { json: { pointId: pid, mark: 'maybe' } })
  } finally {
    await s.cleanup()
  }
})

test('一页纸：必考在前分段、考点内按定义 → 公式 → 方法 → 易错，每条带删减名次；考点变了才重做', async () => {
  const s = await sheetSetup()
  try {
    const fake = s.llm as SheetFake
    const v = await s.client.json('POST', s.url('/onepage'), 201, { json: {} })
    const sections = v.onepage.sections
    assert.equal(sections[0].tier, 'must')
    assert.equal(sections[0].label, '必考')
    const tiers = sections.map((x: any) => x.tier)
    assert.deepEqual(tiers, [...new Set(tiers)], '每个分层一段')
    const first = sections[0].points[0]
    assert.deepEqual(first.items.map((i: any) => i.kind), ['define', 'formula', 'pitfall'])
    const all = sections.flatMap((x: any) => x.points.flatMap((p: any) => p.items))
    assert.equal(v.onepage.total, all.length)
    assert.deepEqual(all.map((i: any) => i.rank).sort((a: number, b: number) => a - b), all.map((_: unknown, i: number) => i), '名次 0…n-1 各一个')
    // 必考考点 imp 3 的公式排在最前（最后删）；imp 1 的易错点比它先删
    assert.ok(first.items.find((i: any) => i.kind === 'formula').rank < first.items.find((i: any) => i.kind === 'pitfall').rank)

    // 没有卷头考试形式：让学生选；开卷才有索引，没有课件就没有索引块
    assert.deepEqual(v.form, { value: null, source: null })
    assert.equal(v.index, null)

    await s.client.json('POST', s.url('/onepage'), 200, { json: {} })
    assert.equal(fake.stepsCalled('one_page'), 1)
    await s.client.json('POST', s.url('/overrides'), 201, { json: { op: 'rename', pointId: s.byName('矩阵方程').id, name: '解矩阵方程' } })
    assert.equal((await s.client.json('GET', s.url('/onepage'), 200)).status, 'stale')
    await s.client.json('POST', s.url('/onepage'), 201, { json: {} })
    assert.equal(fake.stepsCalled('one_page'), 2)
  } finally {
    await s.cleanup()
  }
})

test('一页纸：考试形式读卷头，读不到学生选一次；开卷时有课件页码索引', async () => {
  const s = await sheetSetup()
  try {
    await s.client.json('POST', s.url('/onepage'), 201, { json: {} })
    // 课件（笔记类资料）里提到矩阵方程
    const up = await s.client.upload(s.course.id, [{ name: '第三章笔记.txt', data: '第三章 矩阵方程\n解矩阵方程 AX=B 用初等行变换' }], 'notes')
    assert.equal(up.status, 201)
    const closed = await s.client.json('PUT', s.url('/onepage/form'), 200, { json: { form: 'closed' } })
    assert.deepEqual(closed.form, { value: 'closed', source: 'chosen' })
    assert.equal((await s.client.json('GET', s.url('/onepage'), 200)).index, null, '闭卷不显示索引')
    await s.client.json('PUT', s.url('/onepage/form'), 200, { json: { form: 'open' } })
    const v = await s.client.json('GET', s.url('/onepage'), 200)
    assert.equal(v.form.value, 'open')
    assert.equal(v.index.length, 1)
    assert.equal(v.index[0].pointId, s.byName('矩阵方程').id)
    assert.deepEqual(v.index[0].refs.map((r: any) => [r.name, r.pages]), [['第三章笔记', [1]]])
    // 教材（M2-D 的新类型）也进开卷索引
    assert.equal((await s.client.upload(s.course.id, [{ name: '线性代数教材.txt', data: '第三章 矩阵\n3.4 矩阵方程 AX=B 的解法' }], 'textbook')).status, 201)
    const withBook = await s.client.json('GET', s.url('/onepage'), 200)
    assert.deepEqual(withBook.index[0].refs.map((r: any) => r.name).sort(), ['第三章笔记', '线性代数教材'].sort())
    await s.client.json('PUT', s.url('/onepage/form'), 400, { json: { form: 'book' } })
  } finally {
    await s.cleanup()
  }
})

test('卷头写了开卷：直接用，不用学生选；学生选过以选的为准', async () => {
  /** 提取时卷头读出「开卷」 */
  class OpenBook extends SheetFake {
    async chatJson<T>(req: LlmJsonRequest<T>) {
      if (!req.step.startsWith('extract_paper')) return super.chatJson(req)
      const user = String(req.user)
      this.calls.push({ step: req.step, user })
      const raw = fakeExtract(user) as Record<string, unknown>
      raw.header = { form: '开卷' }
      return { data: req.validate(raw), usage: { promptTokens: 100, completionTokens: 100, model: 'fake' }, cached: false, costYuan: 0.001 }
    }
  }
  const s = await setup({ llm: new OpenBook() })
  try {
    const { course } = await analyzedCourse(s.client, [['2022-2023期末A卷.txt', PAPER_A]])
    const url = `/api/courses/${course.id}/onepage`
    const v = await s.client.json('GET', url, 200)
    assert.deepEqual(v.form, { value: 'open', source: 'paper', paperText: '开卷' })
    const c = await s.client.json('PUT', `${url}/form`, 200, { json: { form: 'half' } })
    assert.deepEqual(c.form, { value: 'half', source: 'chosen', paperText: '开卷' })
  } finally {
    await s.cleanup()
  }
})

test('没接上 AI：能看不能写（503 needKey）；没分析的课 409；删掉的课的内容下次启动清掉', async () => {
  const dataDir = tmpDataDir()
  const s = await sheetSetup({ dataDir })
  try {
    await s.client.json('POST', s.url('/sheet'), 201, { json: {} })
    await s.client.json('PUT', s.url('/onepage/form'), 200, { json: { form: 'half' } })
    // 没 Key：已有的照常看；要重写时 needKey
    s.handle.ctx.setLlm(null)
    const g = await s.client.json('GET', s.url('/sheet'), 200)
    assert.equal(g.status, 'ready')
    assert.equal(g.needKey, false)
    const o = await s.client.json('GET', s.url('/onepage'), 200)
    assert.equal(o.status, 'missing')
    assert.equal(o.needKey, true)
    const e = await s.client.json('POST', s.url('/onepage'), 503, { json: {} })
    assert.equal(e.needKey, true)
    // 必考、重点都改成低频：说清楚没有必考和重点（不是「还没分析」）
    s.handle.ctx.setLlm(new SheetFake())
    for (const p of s.points.filter((x) => x.tier === 'must' || x.tier === 'key')) {
      await s.client.json('POST', s.url('/overrides'), 201, { json: { op: 'set_tier', pointId: p.id, tier: 'low' } })
    }
    const lowOnly = await s.client.json('GET', s.url('/sheet'), 200)
    assert.equal(lowOnly.ready, false)
    assert.match(lowOnly.notReadyReason, /没有必考和重点/)
    await s.client.json('POST', s.url('/sheet'), 409, { json: {} })
    s.handle.ctx.setLlm(null)
    // 没分析的课
    const empty = await s.client.createCourse('空课')
    const ev = await s.client.json('GET', `/api/courses/${empty.id}/sheet`, 200)
    assert.equal(ev.ready, false)
    assert.match(ev.notReadyReason, /开始分析/)
    s.handle.ctx.setLlm(new SheetFake())
    await s.client.json('POST', `/api/courses/${empty.id}/sheet`, 409, { json: {} })
    await s.client.json('GET', '/api/courses/nope/sheet', 404)

    // 删课：meta 里的自测单、考试形式随删课一起删（启动时的清理兜底，见下）
    const keyOf = (k: 'selftest' | 'form') => sheetKey(k, s.course.id)
    const has = (db: any, k: string) => !!db.prepare('SELECT 1 FROM meta WHERE key = ?').get(k)
    assert.ok(has(s.handle.ctx.db, keyOf('selftest')))
    await s.client.json('DELETE', s.url(''), 200)
    assert.ok(!has(s.handle.ctx.db, keyOf('selftest')), '删课时自测单一起删')
    assert.ok(!has(s.handle.ctx.db, keyOf('form')))
    s.handle.close()
    const h2 = createApp({ config: testConfig({ dataDir }), llm: null })
    try {
      assert.ok(!has(h2.ctx.db, keyOf('selftest')))
      assert.ok(!has(h2.ctx.db, keyOf('form')))
      const c2 = await new TestClient(h2).init()
      await c2.json('GET', '/api/courses', 200)
    } finally {
      h2.close()
    }
  } finally {
    await s.cleanup()
  }
})
