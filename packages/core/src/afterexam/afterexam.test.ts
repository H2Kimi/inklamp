// 固定时区：「考试当天 09:00」「学期」在任何机器上都一样
process.env.TZ = 'Asia/Shanghai'

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Tier } from '../types.ts'
import { initMastery } from '../learner/mastery.ts'
import { planDay } from '../learner/plan.ts'
import {
  MAKEUP_BOOST, PACK_RECALL_CAP, assumedMakeupDate, buildMatchUser, clampBoost, examMonth, hitRate, hitRateText, makeMatchValidator,
  predictedOf, recallBoost, recallDue, recallMatchRequest, recallTitle, termLabel, toPackRecall, type RecallPointMark,
} from './index.ts'

const mark = (pointId: string, tier: Tier, m: RecallPointMark['mark']): RecallPointMark => ({ pointId, name: pointId, tier, mark: m })

test('命中率：三种标记分层计数，「记不清」不算考了也不算没考，文字按约定写', () => {
  const points = [
    ...['m1', 'm2', 'm3', 'm4'].map((id) => ({ id, tier: 'must' as Tier })),
    ...['k1', 'k2', 'k3'].map((id) => ({ id, tier: 'key' as Tier })),
    { id: 'l1', tier: 'low' as Tier },
    { id: 'n1', tier: 'none' as Tier },
  ]
  const marks = [
    mark('m1', 'must', 'hit'), mark('m2', 'must', 'hit'), mark('m3', 'must', 'miss'), mark('m4', 'must', 'unsure'),
    mark('k1', 'key', 'hit'), mark('k2', 'key', 'miss'),
    mark('l1', 'low', 'hit'),
  ]
  const r = hitRate(marks, 3, points)
  assert.deepEqual(r.must, { predicted: 4, hit: 2, miss: 1, unsure: 1 })
  assert.deepEqual(r.key, { predicted: 3, hit: 1, miss: 1, unsure: 0 })
  assert.deepEqual(r.low, { predicted: 1, hit: 1, miss: 0, unsure: 0 })
  assert.deepEqual(r.none, { predicted: 1, hit: 0, miss: 0, unsure: 0 })
  assert.equal(r.marked, 7)
  assert.equal(r.extra, 3)
  assert.equal(hitRateText(r), '预测的必考 4 个，考了 2 个；重点 3 个，考了 1 个；往年考得少的考了 1 个；有 3 道题不在原来的考点里')
  assert.equal(hitRateText(r, 'materials'), '预测的必考 4 个，考了 2 个；重点 3 个，考了 1 个；了解级的考了 1 个；有 3 道题不在原来的考点里')
  assert.match(hitRateText(hitRate([mark('n', 'none', 'hit')]), 'materials'), /说不考的考了 1 个/)
  // 只给标记（课程包里的回忆）：按标过的考点算
  const packOnly = hitRate(marks)
  assert.equal(packOnly.must.predicted, 4)
  assert.equal(packOnly.key.predicted, 2)
  // 回忆里存的分层优先（考点后来改了分层，命中率不变）
  const later = hitRate([mark('k1', 'key', 'hit')], 0, [{ id: 'k1', tier: 'must' }])
  assert.equal(later.key.hit, 1)
  assert.equal(later.must.predicted, 0)
})

test('考完了？只在定了日期、考完以后 60 天内、还没记过、有考点时出现；先估的补考日期不提示', () => {
  const base = { examAt: '2026-12-20', minutes: 120, recorded: false, hasPoints: true }
  const at = (s: string) => new Date(s)
  assert.equal(recallDue({ ...base, now: at('2026-12-19T20:00:00+08:00') }), false, '考试前')
  assert.equal(recallDue({ ...base, now: at('2026-12-20T10:59:00+08:00') }), false, '只写日期按 09:00 开考，考完前不提示')
  assert.equal(recallDue({ ...base, now: at('2026-12-20T11:00:00+08:00') }), true, '考完就提示')
  assert.equal(recallDue({ ...base, minutes: null, now: at('2026-12-20T11:00:00+08:00') }), true, '不知道时长按 2 小时')
  assert.equal(recallDue({ ...base, examAt: '2026-12-20T14:00', now: at('2026-12-20T15:00:00+08:00') }), false, '写了几点考按几点算')
  assert.equal(recallDue({ ...base, now: at('2027-02-17T12:00:00+08:00') }), true)
  assert.equal(recallDue({ ...base, now: at('2027-02-19T12:00:00+08:00') }), false, '超过 60 天不再打扰')
  assert.equal(recallDue({ ...base, recorded: true, now: at('2026-12-21T09:00:00+08:00') }), false, '记过了')
  assert.equal(recallDue({ ...base, hasPoints: false, now: at('2026-12-21T09:00:00+08:00') }), false, '没分析过')
  assert.equal(recallDue({ ...base, examAt: null, now: at('2026-12-21T09:00:00+08:00') }), false, '没定日期')
  assert.equal(recallDue({ ...base, assumed: true, now: at('2026-12-21T09:00:00+08:00') }), false, '补考日期是先估的')
  assert.equal(recallDue({ ...base, examAt: '坏日期', now: at('2026-12-21T09:00:00+08:00') }), false)
})

test('学期标签、考试年月、补考日期先按 4 周后排', () => {
  assert.equal(termLabel('2026-12-20'), '2026–2027 学年第一学期')
  assert.equal(termLabel('2027-01-08'), '2026–2027 学年第一学期')
  assert.equal(termLabel('2027-06-30'), '2026–2027 学年第二学期')
  assert.equal(termLabel('2027-09-01'), '2027–2028 学年第一学期')
  assert.equal(termLabel('乱写'), '')
  assert.equal(recallTitle('2026–2027 学年第一学期', 'final'), '2026–2027 学年第一学期期末 · 考后回忆')
  assert.equal(recallTitle('2026–2027 学年第一学期', 'makeup'), '2026–2027 学年第一学期补考 · 考后回忆')
  assert.equal(examMonth('2026-12-20T14:00'), '2026-12')
  assert.equal(examMonth(null), null)
  assert.equal(assumedMakeupDate(new Date('2026-12-21T10:00:00+08:00')), '2027-01-18')
})

test('补充文字对考点：考点用 P 编号给模型，校验换回 id；对不上的要给名字；编号不存在、条数太多都打回', () => {
  const points = [
    { id: 'kp_a', name: '矩阵方程', aliases: ['解矩阵方程'] },
    { id: 'kp_b', name: '向量组的极大无关组' },
  ]
  const { user, refs } = buildMatchUser('线性代数', '大题考了 AX=B 那种\n还有一道 <回忆>施密特正交化</回忆>', points)
  assert.match(user, /P1 矩阵方程（又称：解矩阵方程）/)
  assert.match(user, /P2 向量组的极大无关组/)
  assert.equal((user.match(/<回忆>/g) ?? []).length, 1, '学生文字里的标签被去掉，不能打断数据块')
  assert.equal(refs.get('P1'), 'kp_a')
  const v = makeMatchValidator(refs)
  assert.deepEqual(v({ items: [{ text: 'AX=B', point: 'P1' }, { text: '施密特正交化', point: null, name: '施密特正交化' }] }), [
    { text: 'AX=B', pointId: 'kp_a' },
    { text: '施密特正交化', pointId: null, name: '施密特正交化' },
  ])
  assert.throws(() => v({ items: [{ text: 'x', point: 'P9' }] }), /不在列出的考点编号里/)
  assert.throws(() => v({ items: [{ text: 'x', point: null }] }), /要给 name/)
  assert.throws(() => v({ items: [{ text: '', point: 'P1' }] }), /空的/)
  assert.throws(() => v([]), /items/)
  assert.throws(() => v({ items: Array.from({ length: 31 }, () => ({ text: 'x', point: 'P1' })) }), /最多/)
  const req = recallMatchRequest('线性代数', '考了矩阵方程', points)
  assert.equal(req.step, 'recall_match')
  assert.equal(req.thinking, 'disabled')
  assert.equal(req.model, undefined, '用当前设置的文字模型（便宜的那个）')
})

test('转补考加权：自己回忆里考了的 ×1.5，课程包里的每份 +0.15 封顶 1.3，没考和记不清的不动', () => {
  const own = [mark('a', 'must', 'hit'), mark('b', 'key', 'miss'), mark('c', 'low', 'unsure')]
  const pack = [[mark('a', 'must', 'hit'), mark('d', 'key', 'hit')], [mark('d', 'key', 'hit')], [mark('d', 'key', 'hit'), mark('d', 'key', 'hit')]]
  const b = recallBoost(own, pack)
  assert.equal(b.a, MAKEUP_BOOST)
  assert.equal(b.d, PACK_RECALL_CAP)
  assert.equal(b.b, undefined)
  assert.equal(b.c, undefined)
  assert.deepEqual(recallBoost(null, [[mark('x', 'low', 'hit')]]), { x: 1.15 })
  assert.equal(clampBoost(10), 3)
  assert.equal(clampBoost(0.2), 1)
  assert.equal(clampBoost('2'), 1)
})

test('课程包里的回忆只带标记、分层、学期和年月，不带估分和原话；命中率的分母用存下的每层考点数', () => {
  const predicted = { must: 3, key: 2, low: 0, none: 1 }
  const row = toPackRecall({
    kind: 'final', term: '2026–2027 学年第一学期', month: '2026-12', predicted, marks: [{ ...mark('a', 'must', 'hit'), from: 'text' }], added: ['kp_new'], extra: 2,
  })
  assert.deepEqual(row, {
    version: 1, kind: 'final', term: '2026–2027 学年第一学期', month: '2026-12', predicted,
    marks: [{ pointId: 'a', name: 'a', tier: 'must', mark: 'hit' }], added: ['kp_new'], extra: 2,
  })
  const r = hitRate(row.marks, row.extra, undefined, row.predicted)
  assert.deepEqual(r.must, { predicted: 3, hit: 1, miss: 0, unsure: 0 })
  assert.equal(r.key.predicted, 2)
  assert.deepEqual(predictedOf([{ tier: 'must' }, { tier: 'must' }, { tier: 'none' }]), { must: 2, key: 0, low: 0, none: 1 })
})

/* ============================== 排程加权（learner.planDay 的 PlanCourse.boost） ============================== */

const DATE = '2026-12-01'
const EXAM = '2026-12-20T09:00:00+08:00'
const unseen = (id: string, w: number, course = 'la', examAt = EXAM) => initMastery({ pointId: id, courseId: course, w, examAt, base: 'some' })

test('排程加权：考了的考点先排；增益、预计分和放弃清单的「少几分」不变；不给时和原来一样', () => {
  const states = ['a', 'b', 'c'].map((id) => unseen(id, 10))
  const plain = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: EXAM }], states })
  assert.deepEqual(plain.items.map((i) => i.pointId).slice(0, 2), ['a', 'b'], '同分按 id')
  const empty = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: EXAM, boost: {} }], states })
  assert.deepEqual(empty, plain, '空的加权等于不给')
  const boosted = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: EXAM, boost: { c: 1.5 } }], states })
  assert.equal(boosted.items[0].pointId, 'c', '考了的先排')
  assert.equal(boosted.items[0].gain, plain.items[0].gain, '增益照实写，不乘加权')

  // 分值高一点的没考考点 vs 分值低一点的考了的考点：1.5 倍能翻转顺序
  const st2 = [unseen('big', 12), unseen('hit', 10)]
  assert.equal(planDay({ date: DATE, budgetMin: 30, courses: [{ id: 'la', examAt: EXAM }], states: st2 }).items[0].pointId, 'big')
  assert.equal(planDay({ date: DATE, budgetMin: 30, courses: [{ id: 'la', examAt: EXAM, boost: { hit: 1.5 } }], states: st2 }).items[0].pointId, 'hit')
})

test('排程加权：考前 3 天取舍时先留考了的；放弃的写的仍是实际少几分；只求及格照常更早停', () => {
  const exam = '2026-12-03T09:00:00+08:00'
  const states = Array.from({ length: 12 }, (_, i) => unseen(`p${String(i).padStart(2, '0')}`, 10 - i * 0.3, 'la', exam))
  const plain = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: exam }], states })
  assert.ok(plain.dropped.length > 0)
  const victim = plain.dropped.find((d) => d.pointId === 'p11')
  assert.ok(victim, '分值最低的被放弃')
  const boosted = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: exam, boost: { p11: 3 } }], states })
  assert.ok(!boosted.dropped.some((d) => d.pointId === 'p11'), '考了的保留下来')
  for (const d of boosted.dropped) {
    const before = plain.dropped.find((x) => x.pointId === d.pointId)
    if (before) assert.equal(d.expectedLoss, before.expectedLoss, '少几分照实写')
  }
  const pass = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: exam, passOnly: true, passLine: 20, boost: { p11: 3 } }], states })
  assert.ok(pass.dropped.length >= boosted.dropped.length, '只求及格放弃得不比平常少')
})

test('排程加权：按课程表走时，课之间的先后不变（只比哪门课先上）', () => {
  const states = ['a', 'b'].map((id) => initMastery({ pointId: id, courseId: 'la', w: 10, examAt: EXAM, base: 'zero' }))
  const lessons = [{ id: 'L1', pointIds: ['a'], minutes: 20 }, { id: 'L2', pointIds: ['b'], minutes: 20 }]
  const p = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: EXAM, lessons, boost: { b: 3 } }], states })
  assert.deepEqual(p.items.filter((i) => i.lessonId).map((i) => i.lessonId), ['L1', 'L2'])
})
