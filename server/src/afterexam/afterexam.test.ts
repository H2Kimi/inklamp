// 固定时区：考试日期按本地 09:00 开考、「今天」都按上海时间
process.env.TZ = 'Asia/Shanghai'

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { LlmJsonRequest } from '@exam/core'
import JSZip from 'jszip'
import { MIGRATIONS, migrate, schemaVersion } from '../db.ts'
import { FakeLlm, PAPER_A, PAPER_B, type Setup, analyzedCourse, setup } from '../test-helpers.ts'

/** 假模型：补充文字按关键词对考点（「施密特」对不上），照片识别回一段固定文字；其余交给分析用的假模型 */
class FakeRecall extends FakeLlm {
  override async chatJson<T>(req: LlmJsonRequest<T>) {
    if (req.step === 'recall_match') {
      const user = typeof req.user === 'string' ? req.user : ''
      this.calls.push({ step: req.step, user })
      const refs = new Map<string, string>()
      for (const m of user.matchAll(/^(P\d+) (\S+)/gm)) refs.set(m[2], m[1])
      const notes = /<回忆>\n([\s\S]*)\n<\/回忆>/.exec(user)?.[1] ?? ''
      const items: unknown[] = []
      for (const line of notes.split('\n').map((l) => l.trim()).filter(Boolean)) {
        if (/施密特/.test(line)) items.push({ text: line, point: null, name: '施密特正交化' })
        else if (/AX|矩阵方程/.test(line)) items.push({ text: line, point: refs.get('矩阵方程') })
        else if (/行列式/.test(line)) items.push({ text: line, point: refs.get('行列式的计算') })
      }
      return { data: req.validate({ items }), usage: { promptTokens: 300, completionTokens: 80, model: 'fake' }, cached: false, costYuan: 0.0004 }
    }
    if (req.step === 'vision_page') {
      this.calls.push({ step: req.step, user: '' })
      return { data: req.validate({ text: '三、计算题\n1. 解矩阵方程 AX=B\n2. 施密特正交化', header: {} }), usage: { promptTokens: 800, completionTokens: 60, model: 'fake' }, cached: false, costYuan: 0.002 }
    }
    return super.chatJson(req)
  }
}

const clock = { now: new Date('2026-12-10T10:00:00+08:00') }
const at = (s: string) => {
  clock.now = new Date(s)
}

async function course(s: Setup, examAt: string | null = '2026-12-20') {
  const { course } = await analyzedCourse(s.client, [['2022-2023期末A卷.txt', PAPER_A], ['2023-2024期末A卷.txt', PAPER_B]])
  await s.client.json('PATCH', `/api/courses/${course.id}`, 200, { json: { examAt, base: 'some' } })
  const { points } = await s.client.json('GET', `/api/courses/${course.id}/points`, 200)
  const id = (name: string) => points.find((p: { name: string }) => p.name === name)?.id as string
  return { id: course.id as string, points, pid: id }
}

const brief = async (s: Setup, courseId: string) =>
  ((await s.client.json('GET', '/api/afterexam', 200)).courses as { courseId: string }[]).find((x) => x.courseId === courseId) as any

function jpeg(width = 1000, height = 1400): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([255, 216, 255, 192, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 17, 7, 255, 217])
}

test('考完了？考试日期前不出现、考完后出现；点「以后再说」或记好了就不再提示；没定日期的课不提示但能进', async (t) => {
  at('2026-12-10T10:00:00+08:00')
  const s = await setup({ llm: new FakeRecall(), now: () => clock.now })
  t.after(s.cleanup)
  const c = await course(s)
  assert.equal((await brief(s, c.id)).due, false, '考试前')
  at('2026-12-20T10:30:00+08:00')
  assert.equal((await brief(s, c.id)).due, false, '考试还没结束')
  at('2026-12-20T15:00:00+08:00')
  const b = await brief(s, c.id)
  assert.equal(b.due, true, '考完了')
  assert.equal(b.recall, null)
  assert.equal(b.makeup, null)

  // 草稿不算记过；「以后再说」算
  await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { marks: { [c.pid('矩阵方程')]: 'hit' } } })
  assert.equal((await brief(s, c.id)).due, true)
  const skipped = await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { status: 'skipped' } })
  assert.equal(skipped.due, false)
  assert.equal((await brief(s, c.id)).recall.status, 'skipped')

  // 没定日期的课：不提示，但页面能进、能记
  const { course: other } = await analyzedCourse(s.client)
  assert.equal((await brief(s, other.id)).due, false)
  const v = await s.client.json('GET', `/api/courses/${other.id}/afterexam`, 200)
  assert.equal(v.target.examAt, null)
  assert.equal(v.recall, null)
  assert.ok(v.points.length > 0)
  const saved = await s.client.json('PUT', `/api/courses/${other.id}/afterexam/recall`, 200, { json: { marks: { [v.points[0].id]: 'unsure' }, status: 'done' } })
  assert.equal(saved.recall.status, 'done')
  assert.equal(saved.recall.examAt, null)
})

test('三种标记和命中率：按回忆时的分层算，记不清不算；分数不能超过卷面；过期的考点 id 忽略', async (t) => {
  at('2026-12-21T09:00:00+08:00')
  const s = await setup({ llm: new FakeRecall(), now: () => clock.now })
  t.after(s.cleanup)
  const c = await course(s)
  const must = c.points.filter((p: { tier: string }) => p.tier === 'must')
  assert.ok(must.length >= 3, '两套卷都出现的是必考')
  const marks: Record<string, string> = { [must[0].id]: 'hit', [must[1].id]: 'miss', [must[2].id]: 'unsure', 'kp_已经没了': 'hit' }
  const v = await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { marks, score: 20 } })
  assert.equal(v.recall.marks[must[0].id], 'hit')
  assert.equal(v.recall.marks['kp_已经没了'], undefined)
  assert.equal(v.recall.rate.must.predicted, must.length)
  assert.equal(v.recall.rate.must.hit, 1)
  assert.equal(v.recall.rate.must.miss, 1)
  assert.equal(v.recall.rate.must.unsure, 1)
  assert.match(v.recall.rateText, new RegExp(`^预测的必考 ${must.length} 个，考了 1 个`))
  assert.equal(v.recall.score, 20)
  assert.equal(v.passLine, 24, '卷面总分 40 × 0.6')
  assert.equal(v.recall.term, '2026–2027 学年第一学期')
  // 清掉一个标记
  const cleared = await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { marks: { [must[1].id]: null } } })
  assert.equal(cleared.recall.rate.must.miss, 0)
  await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 400, { json: { score: 41 } })
  await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 400, { json: { marks: { [must[0].id]: 'maybe' } } })
})

test('补充文字对到考点（假模型）：对上的记成考了，对不上的列成新考点，确认后加进考点（设为重点），不用的再对一次也记得', async (t) => {
  at('2026-12-21T09:00:00+08:00')
  const fake = new FakeRecall()
  const s = await setup({ llm: fake, now: () => clock.now })
  t.after(s.cleanup)
  const c = await course(s)
  const notes = '最后一道大题考了 AX=B\n还有施密特正交化'
  const v = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 200, { json: { notes } })
  assert.equal(fake.stepsCalled('recall_match'), 1)
  assert.equal(v.costYuan, 0.0004)
  assert.equal(v.recall.notes, notes)
  assert.deepEqual(v.recall.items.map((i: { status: string }) => i.status), ['matched', 'new'])
  assert.equal(v.recall.items[0].pointId, c.pid('矩阵方程'))
  assert.equal(v.recall.marks[c.pid('矩阵方程')], 'hit')
  assert.deepEqual(v.recall.fromText, [c.pid('矩阵方程')])
  assert.equal(v.recall.rate.extra, 1)
  assert.match(v.recall.rateText, /有 1 道题不在原来的考点里/)

  // 学生自己点过的不被文字覆盖；再对一次，上次文字带来的「考了」重算
  await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { marks: { [c.pid('行列式的计算')]: 'miss' } } })
  const v2 = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 200, { json: { notes: '行列式\n施密特正交化' } })
  assert.equal(v2.recall.marks[c.pid('行列式的计算')], 'miss', '学生点的「没考」不被改')
  assert.equal(v2.recall.marks[c.pid('矩阵方程')], undefined, '文字里不再有矩阵方程，它带来的「考了」去掉')

  // 新考点：不用 → 再对一次仍是不用 → 恢复 → 加进考点
  const ig = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/1`, 200, { json: { do: 'ignore' } })
  assert.equal(ig.recall.items[1].status, 'ignored')
  const again = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 200, { json: { notes: '行列式\n施密特正交化' } })
  assert.equal(again.recall.items[1].status, 'ignored')
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/1`, 200, { json: { do: 'restore' } })
  const added = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/1`, 200, { json: { do: 'add' } })
  assert.equal(added.recall.items[1].status, 'added')
  const newId = added.recall.items[1].pointId
  assert.ok(newId)
  assert.equal(added.recall.rate.extra, 1, '新加的仍算「不在考点里」')
  assert.deepEqual(added.recall.added, [newId])
  const keyBefore = ig.recall.rate.key.predicted
  const ignoredMark = await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { marks: { [newId]: 'hit' } } })
  assert.equal(ignoredMark.recall.marks[newId], undefined, '新加的考点不在列表里标')
  assert.equal(ignoredMark.recall.rate.key.predicted, keyBefore, '新加的考点不算「预测的」')
  const { points } = await s.client.json('GET', `/api/courses/${c.id}/points`, 200)
  const np = points.find((p: { id: string }) => p.id === newId)
  assert.equal(np.name, '施密特正交化')
  assert.equal(np.tier, 'key')
  assert.equal(np.origin, 'student')
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/1`, 409, { json: { do: 'add' } })
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/9`, 404, { json: { do: 'ignore' } })
  // 对上新加的考点仍记为 added（不当成对上了原来的考点）
  const after = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 200, { json: { notes: '行列式\n施密特正交化' } })
  assert.equal(after.recall.items[1].status, 'new', '假模型不认识新考点名，仍列成新的；名字一样再加会对到已有考点')
  const relink = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/1`, 200, { json: { do: 'add' } })
  assert.equal(relink.recall.items[1].status, 'matched')
  assert.equal(relink.recall.items[1].pointId, newId)

  // 空文字：不调模型，清掉条目
  const n = fake.stepsCalled('recall_match')
  const empty = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 200, { json: { notes: '  ' } })
  assert.equal(fake.stepsCalled('recall_match'), n)
  assert.deepEqual(empty.recall.items, [])
})

test('没接上 AI 时对考点 503 needKey；拍照先报价再识别，报价对不上 409，额度不够 400', async (t) => {
  at('2026-12-21T09:00:00+08:00')
  const fake = new FakeRecall()
  const s = await setup({ llm: fake, now: () => clock.now })
  t.after(s.cleanup)
  const c = await course(s)
  const form = (quote?: string, img = jpeg()) => {
    const f = new FormData()
    f.append('image', new Blob([img], { type: 'image/jpeg' }), 'photo.jpg')
    if (quote) f.set('quote', quote)
    return f
  }
  s.handle.ctx.llmInfo.budgetYuan = 0
  const q = await s.client.json('POST', `/api/courses/${c.id}/afterexam/photo/quote`, 200, { form: form() })
  assert.match(q.quote, /^[a-f0-9]{64}$/)
  assert.ok(q.expectedYuan > 0 && q.expectedYuan < 0.01, `一张照片几厘钱：${q.expectedYuan}`)
  assert.equal(q.cached, false)
  const poor = await s.client.json('POST', `/api/courses/${c.id}/afterexam/photo/read`, 400, { form: form(q.quote) })
  assert.equal(poor.budget, true)
  s.handle.ctx.llmInfo.budgetYuan = 1
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/photo/read`, 409, { form: form(q.quote, jpeg(900, 1400)) })
  const r = await s.client.json('POST', `/api/courses/${c.id}/afterexam/photo/read`, 200, { form: form(q.quote) })
  assert.match(r.text, /矩阵方程/)
  assert.equal(fake.stepsCalled('vision_page'), 1)
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/photo/quote`, 400, { form: form(undefined, Uint8Array.from([1, 2, 3])) })
  // 照片不存：数据库里没有图片
  const n = s.handle.ctx.db.prepare('SELECT COUNT(*) AS n FROM vision_pages').get() as { n: number }
  assert.equal(n.n, 0)

  s.handle.ctx.setLlm(null)
  const nk = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 503, { json: { notes: '考了 AX=B' } })
  assert.equal(nk.needKey, true)
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/photo/read`, 400, { form: form(q.quote) })
})

test('回忆时新加的考点（往年卷里没有、分值 0）转补考后排进计划；没题可练的只排上课，不排练习', async (t) => {
  at('2026-12-21T09:00:00+08:00')
  const s = await setup({ llm: new FakeRecall(), now: () => clock.now })
  t.after(s.cleanup)
  const c = await course(s)
  const v = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 200, { json: { notes: '还有施密特正交化' } })
  const idx = v.recall.items.findIndex((i: { status: string }) => i.status === 'new')
  const added = await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/${idx}`, 200, { json: { do: 'add' } })
  const newId = added.recall.items[idx].pointId as string
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/makeup`, 200, { json: { examAt: null } })
  const states = (await s.client.json('GET', `/api/courses/${c.id}/mastery`, 200)).states
  assert.ok(states.find((x: { pointId: string }) => x.pointId === newId).w > 0, '权重按同层中位数兜底，不是 0')
  const plan = (await s.client.json('GET', `/api/plan?courseId=${c.id}&budgetMin=600`, 200)).plan
  const mine = plan.items.filter((i: { pointId: string }) => i.pointId === newId)
  assert.ok(mine.length >= 1, '计划里有它')
  assert.deepEqual([...new Set(mine.map((i: { action: string }) => i.action))], ['teach'], '没题可练：只排上课')
})

test('转补考：考试日期改成补考日期、只求及格；考点和掌握度都留着；计划只求及格、期末考了的考点先排；能改日期、能不转', async (t) => {
  at('2026-12-21T09:00:00+08:00')
  const s = await setup({ llm: new FakeRecall(), now: () => clock.now })
  t.after(s.cleanup)
  const c = await course(s)
  const v0 = await s.client.json('GET', `/api/courses/${c.id}/afterexam`, 200)
  const tops = v0.points.filter((p: { tier: string }) => p.tier === 'must').map((p: { id: string }) => p.id)
  const mastery0 = (await s.client.json('GET', `/api/courses/${c.id}/mastery`, 200)).states.length
  // 期末已过：这门课今天不排
  assert.equal((await s.client.json('GET', `/api/plan?courseId=${c.id}`, 200)).plan.items.length, 0)

  // 同分值的必考点里，没加权时排在最后的那个，这次「考了」
  const before = await s.client.json('POST', `/api/courses/${c.id}/afterexam/makeup`, 200, { json: { examAt: '2027-02-27' } })
  const planPlain = (await s.client.json('GET', `/api/plan?courseId=${c.id}`, 200)).plan
  const order = planPlain.items.map((i: { pointId: string }) => i.pointId).filter((id: string) => tops.includes(id))
  assert.ok(order.length >= 2, '转补考后这门课回到计划里')
  const last = order[order.length - 1]
  assert.equal(before.makeup.examAt, '2027-02-27')
  assert.equal(before.makeup.known, true)
  assert.equal(before.makeup.finalExamAt, '2026-12-20')

  const marks = Object.fromEntries(tops.map((id: string) => [id, id === last ? 'hit' : 'miss']))
  await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { marks, status: 'done' } })
  const plan = (await s.client.json('GET', `/api/plan?courseId=${c.id}`, 200)).plan
  assert.equal(plan.items.filter((i: { pointId: string }) => tops.includes(i.pointId))[0].pointId, last, '考了的先排')

  const { course: co } = await s.client.json('GET', `/api/courses/${c.id}`, 200)
  assert.equal(co.examAt, '2027-02-27')
  assert.equal(co.passOnly, true)
  assert.equal((await s.client.json('GET', `/api/courses/${c.id}/mastery`, 200)).states.length, mastery0, '掌握度都留着')
  const states = (await s.client.json('GET', `/api/courses/${c.id}/mastery`, 200)).states
  assert.ok(states.every((x: { examAt: string }) => x.examAt === '2027-02-27'), '掌握度按补考日期算')
  const b = await brief(s, c.id)
  assert.deepEqual(b.makeup, { examAt: '2027-02-27', known: true, finalExamAt: '2026-12-20' })
  assert.equal(b.due, false)
  // 补考前回忆页仍是期末的回忆
  const v1 = await s.client.json('GET', `/api/courses/${c.id}/afterexam`, 200)
  assert.equal(v1.target.kind, 'final')
  assert.equal(v1.recall.examAt, '2026-12-20')

  // 不知道补考日期：先按 4 周后排，不提示「考完了？」
  const unknown = await s.client.json('POST', `/api/courses/${c.id}/afterexam/makeup`, 200, { json: { examAt: null } })
  assert.equal(unknown.makeup.known, false)
  assert.equal(unknown.makeup.examAt, '2027-01-18')
  at('2027-01-19T09:00:00+08:00')
  assert.equal((await brief(s, c.id)).due, false, '先估的日期过了也不问')
  at('2026-12-21T09:00:00+08:00')
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/makeup`, 400, { json: { examAt: '2026-12-01' } })

  // 补考考完：问补考考得怎样（记的是补考的回忆）
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/makeup`, 200, { json: { examAt: '2027-01-05' } })
  at('2027-01-05T15:00:00+08:00')
  assert.equal((await brief(s, c.id)).due, true)
  const v2 = await s.client.json('GET', `/api/courses/${c.id}/afterexam`, 200)
  assert.equal(v2.target.kind, 'makeup')
  assert.equal(v2.recall, null)
  assert.equal(v2.history.length, 1, '期末那份在「以前的回忆」里')

  // 不转了：恢复期末日期和只求及格
  const undo = await s.client.json('DELETE', `/api/courses/${c.id}/afterexam/makeup`, 200)
  assert.equal(undo.makeup, null)
  const { course: back } = await s.client.json('GET', `/api/courses/${c.id}`, 200)
  assert.equal(back.examAt, '2026-12-20')
  assert.equal(back.passOnly, false)
  await s.client.json('DELETE', `/api/courses/${c.id}/afterexam/makeup`, 404)
})

test('课程包往返带回忆：只有标记、分层、学期和年月，不带估分、原话、照片；导入后计划参考它；坏的回忆整包 400，旧包照常', async (t) => {
  at('2026-12-21T09:00:00+08:00')
  const s = await setup({ llm: new FakeRecall(), now: () => clock.now })
  t.after(s.cleanup)
  const c = await course(s)
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/match`, 200, { json: { notes: '我是张三，学号 20230001\n施密特正交化\nAX=B' } })
  const v = await s.client.json('PUT', `/api/courses/${c.id}/afterexam/recall`, 200, { json: { score: 31.5, status: 'done' } })
  await s.client.json('POST', `/api/courses/${c.id}/afterexam/recall/items/0`, 200, { json: { do: 'add' } })
  assert.equal(v.recall.status, 'done')

  const res = await s.client.get(`/api/courses/${c.id}/pack`)
  assert.equal(res.status, 200)
  const bytes = new Uint8Array(await res.arrayBuffer())
  const zip = await JSZip.loadAsync(bytes)
  const text = await zip.file('recalls.jsonl')!.async('string')
  const rows = text.trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]).sort(), ['added', 'extra', 'kind', 'marks', 'month', 'predicted', 'term', 'version'])
  assert.equal(rows[0].term, '2026–2027 学年第一学期')
  assert.equal(rows[0].month, '2026-12')
  assert.equal(rows[0].added.length, 1)
  for (const bad of ['张三', '20230001', '31.5', 'AX=B', 'score', 'notes']) assert.ok(!text.includes(bad), `课程包里不能有「${bad}」`)

  // 导入成一门新课：回忆在「以前的回忆」里，计划参考它（考了的先排）
  const form = new FormData()
  form.append('file', new Blob([bytes]), 'la.cpack')
  form.set('examAt', '2027-06-30')
  form.set('base', 'some')
  const inspect = await s.client.json('POST', '/api/packs/inspect', 200, { form })
  assert.equal(inspect.counts.recalls, 1)
  const imp = await s.client.json('POST', '/api/packs/import', 201, { form })
  assert.equal(imp.counts.recalls, 1)
  const nv = await s.client.json('GET', `/api/courses/${imp.course.id}/afterexam`, 200)
  assert.equal(nv.recall, null)
  assert.equal(nv.history.length, 1)
  assert.equal(nv.history[0].origin, 'pack')
  assert.equal(nv.history[0].title, '2026–2027 学年第一学期期末 · 考后回忆')
  assert.equal(nv.history[0].rate.extra, 1)
  const { planBoost } = await import('./service.ts')
  const { getCourse } = await import('../repo.ts')
  const boost = planBoost(s.handle.ctx, getCourse(s.handle.ctx.db, imp.course.id)!)
  assert.ok(boost && Object.values(boost).every((x) => x > 1 && x <= 1.3), JSON.stringify(boost))

  // 再导出：往届的回忆跟着走
  const again = await JSZip.loadAsync(new Uint8Array(await (await s.client.get(`/api/courses/${imp.course.id}/pack`)).arrayBuffer()))
  assert.equal((await again.file('recalls.jsonl')!.async('string')).trim().split('\n').length, 1)

  // 坏的回忆：指向不存在的考点 → 整包 400；没有回忆文件的旧包照常
  const broken = await JSZip.loadAsync(bytes)
  broken.file('recalls.jsonl', JSON.stringify({ ...rows[0], marks: [{ pointId: 'kp_不存在', name: 'x', tier: 'must', mark: 'hit' }] }) + '\n')
  const bf = new FormData()
  bf.append('file', new Blob([(await broken.generateAsync({ type: 'uint8array' })) as Uint8Array<ArrayBuffer>]), 'bad.cpack')
  const err = await s.client.json('POST', '/api/packs/import', 400, { form: bf })
  assert.match(err.error, /考后回忆/)
  broken.remove('recalls.jsonl')
  const of = new FormData()
  of.append('file', new Blob([(await broken.generateAsync({ type: 'uint8array' })) as Uint8Array<ArrayBuffer>]), 'old.cpack')
  const old = await s.client.json('POST', '/api/packs/import', 201, { form: of })
  assert.equal(old.counts.recalls, undefined)
})

test('迁移：从第 6 条的旧库续迁，建回忆和补考两张表；删课时一起删', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('PRAGMA foreign_keys = ON')
  for (const sql of MIGRATIONS.slice(0, 6)) db.exec(sql)
  db.exec(`PRAGMA user_version = 6;
    INSERT INTO courses (id,name,base,created_at,updated_at) VALUES ('旧课','旧课','zero','时间','时间');`)
  assert.equal(migrate(db), MIGRATIONS.length - 6)
  assert.equal(schemaVersion(db), MIGRATIONS.length)
  db.exec(`INSERT INTO exam_recalls (id,course_id,created_at,updated_at) VALUES ('r1','旧课','t','t');
    INSERT INTO course_makeup (course_id,created_at,updated_at) VALUES ('旧课','t','t');`)
  const r = db.prepare('SELECT origin, kind, status, marks_json FROM exam_recalls').get() as Record<string, string>
  assert.deepEqual({ ...r }, { origin: 'local', kind: 'final', status: 'draft', marks_json: '[]' })
  assert.throws(() => db.exec(`INSERT INTO exam_recalls (id,course_id,status,created_at,updated_at) VALUES ('r2','旧课','乱写','t','t')`))
  db.exec("DELETE FROM courses WHERE id = '旧课'")
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM exam_recalls').get() as { n: number }).n, 0)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM course_makeup').get() as { n: number }).n, 0)
  assert.equal(migrate(db), 0)
})
