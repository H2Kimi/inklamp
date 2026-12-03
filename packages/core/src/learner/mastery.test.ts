// 固定时区，保证「当天」「次日」在任何机器上都一样
process.env.TZ = 'Asia/Shanghai'

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Attempt, MasteryState } from '../types.ts'
import {
  LEARNER_DEFAULTS,
  type LearnerState,
  effectivePhase,
  entryFor,
  forecast,
  initMastery,
  onAttempt,
  onTaught,
  probAtExam,
  ratingFor,
  retrievability,
} from './mastery.ts'
import { AGAIN, EASY, GOOD, HARD, forgettingCurve, initDifficulty, initStability } from './fsrs.ts'

const EXAM = '2026-12-20T09:00:00+08:00'
const T = (s: string) => new Date(`2026-12-${s}+08:00`) // T('01T10:00') → 12 月 1 日 10:00（北京时间）

let seq = 0
function att(p: Partial<Attempt> = {}): Attempt {
  seq++
  return {
    id: `a${seq}`,
    pointId: 'p1',
    questionId: `q${seq}`,
    at: '',
    correct: true,
    confidence: 'sure',
    hints: 0,
    seconds: 60,
    novel: false,
    grader: 'exact',
    ...p,
  }
}

function fresh(base: 'zero' | 'some' | 'reviewed' = 'some'): LearnerState {
  return initMastery({ pointId: 'p1', courseId: 'la', w: 10, examAt: EXAM, base })
}

/** 讲过、已有一次 Good 作答的 learning 状态 */
function learningAt(at: Date): LearnerState {
  const taught = onTaught(fresh(), new Date(at.getTime() - 30 * 60_000))
  return onAttempt(taught, att({ confidence: 'maybe' }), at).state
}

test('entryFor：0 基础先讲，学过一点自己选，复习过先试', () => {
  assert.equal(entryFor('zero'), 'teach_first')
  assert.equal(entryFor('some'), 'choose')
  assert.equal(entryFor('reviewed'), 'pretest_first')
})

test('initMastery：没有作答记忆，R 和考试概率都等于按基础的先验', () => {
  for (const base of ['zero', 'some', 'reviewed'] as const) {
    const s = fresh(base)
    assert.equal(s.phase, 'unseen')
    assert.equal(s.stability, 0)
    assert.equal(s.lastReview, undefined)
    assert.equal(s.streak, 0)
    assert.equal(s.costMin, LEARNER_DEFAULTS.teachMin[base])
    assert.equal(retrievability(s, T('05T10:00')), LEARNER_DEFAULTS.prior[base])
    assert.equal(probAtExam(s), LEARNER_DEFAULTS.prior[base])
  }
})

test('ratingFor：评分映射', () => {
  assert.equal(ratingFor(att({ correct: false }), false), AGAIN)
  assert.equal(ratingFor(att({ correct: false, cause: 'calc_slip' }), false), HARD)
  assert.equal(ratingFor(att({ correct: false, cause: 'concept_confusion' }), false), AGAIN)
  assert.equal(ratingFor(att({ confidence: 'guess' }), false), HARD)
  assert.equal(ratingFor(att({ confidence: 'maybe' }), false), HARD)
  assert.equal(ratingFor(att({ hints: 1 }), false), HARD)
  assert.equal(ratingFor(att({}), true), HARD) // 用时过长
  assert.equal(ratingFor(att({ novel: true }), false), EASY)
  assert.equal(ratingFor(att({ novel: true, confidence: 'maybe' }), false), HARD)
  assert.equal(ratingFor(att({ novel: true, hints: 2 }), false), HARD)
  assert.equal(ratingFor(att({}), false), GOOD)
})

test('用时过长：优先用题目 75 分位，没有就用本考点最近用时', () => {
  const now = T('01T10:00')
  const s = onTaught(fresh(), T('01T09:00'))
  const slow = onAttempt(s, att({ seconds: 300 }), now, { slowSec: 200 }).state
  const fast = onAttempt(s, att({ seconds: 100 }), now, { slowSec: 200 }).state
  assert.equal(slow.stability, initStability(HARD))
  assert.equal(fast.stability, initStability(GOOD))
  // 没给 slowSec：前 3 次 60 秒，第 4 次 200 秒超过 75 分位 → Hard
  const withLog: LearnerState = { ...learningAt(T('01T08:00')), secLog: [60, 60, 60] }
  const a = onAttempt(withLog, att({ seconds: 200 }), T('02T10:00')).state
  const b = onAttempt(withLog, att({ seconds: 50 }), T('02T10:00')).state
  assert.ok(a.stability < b.stability)
  assert.deepEqual(a.secLog, [60, 60, 60, 200])
})

test('预测试：答对且有把握 → 跳过讲解但仍在学习轮（连对记 1）；答对没把握 → learning', () => {
  const s = fresh('reviewed')
  const ok = onAttempt(s, att({ novel: true }), T('01T10:00'))
  assert.equal(ok.state.phase, 'learning', '一次冷做答对不直接进复习')
  assert.equal(ok.state.stability, initStability(EASY))
  assert.equal(ok.state.difficulty, initDifficulty(EASY))
  assert.equal(ok.state.novelOk, 1)
  assert.equal(ok.state.streak, 1)
  assert.deepEqual(ok.followUps, [])

  const meh = onAttempt(s, att({ confidence: 'maybe' }), T('01T10:00'))
  assert.equal(meh.state.phase, 'learning')
  assert.equal(meh.state.stability, initStability(HARD))

  const guess = onAttempt(s, att({ confidence: 'guess' }), T('01T10:00'))
  assert.equal(guess.state.phase, 'learning')
  assert.equal(guess.state.streak, 0, '猜对记为未稳')

  // 冷做答对之后照常走晋级规则：再连对 2 次、其中一次隔 ≥ 2 小时，才进 review
  const a2 = onAttempt(ok.state, att(), T('01T10:30'))
  assert.equal(a2.state.phase, 'learning')
  assert.equal(a2.state.streak, 2)
  const a3 = onAttempt(a2.state, att(), T('01T13:00'))
  assert.equal(a3.state.streak, 3)
  assert.equal(a3.state.phase, 'review')
})

test('预测试答错：不扣分——不建记忆、不计当天答错、不暂停，进 pretested；很有把握却答错照样当天复测', () => {
  const s = fresh('reviewed')
  const r = onAttempt(s, att({ correct: false, confidence: 'sure' }), T('01T10:00'))
  assert.equal(r.state.phase, 'pretested')
  assert.equal(r.state.stability, 0)
  assert.equal(r.state.lastReview, undefined)
  assert.equal(r.state.difficulty, s.difficulty)
  assert.equal(r.state.wrongToday ?? 0, 0)
  assert.deepEqual(r.followUps, [{ kind: 'retest_today', at: T('01T11:00').toISOString() }])
  assert.equal(r.state.prior, LEARNER_DEFAULTS.prior.zero)
  // 没把握的冷做答错：不发跟进
  const m = onAttempt(s, att({ correct: false, confidence: 'maybe' }), T('01T10:00'))
  assert.deepEqual(m.followUps, [])
  // 第二次冷做还是预测试，仍然不会被暂停
  const r2 = onAttempt(r.state, att({ correct: false, confidence: 'guess' }), T('01T10:05'))
  assert.equal(r2.state.phase, 'pretested')
  assert.deepEqual(r2.followUps, [])
  assert.equal(r2.state.touchesToday, 2)
})

test('当天计数：作答次数按天累计、跨天清零；新学（冷做/看讲解进入学习）记 newDay', () => {
  const s = fresh('some')
  const t = onTaught(s, T('01T09:00'))
  assert.equal(t.newDay, '2026-12-01')
  const a1 = onAttempt(t, att(), T('01T09:30'))
  const a2 = onAttempt(a1.state, att(), T('01T12:00'))
  assert.equal(a2.state.touchDay, '2026-12-01')
  assert.equal(a2.state.touchesToday, 2)
  const a3 = onAttempt(a2.state, att(), T('02T09:00'))
  assert.equal(a3.state.touchDay, '2026-12-02')
  assert.equal(a3.state.touchesToday, 1)
  // 已经在学的考点再看一遍讲解，不算新学
  assert.equal(onTaught(a3.state, T('03T09:00')).newDay, '2026-12-01')
  // 冷做一题也算新学
  assert.equal(onAttempt(fresh('reviewed'), att(), T('05T10:00')).state.newDay, '2026-12-05')
})

test('看讲解只记已看过：不动 D/S/上次复习', () => {
  const s = learningAt(T('01T10:00'))
  const t = onTaught(s, T('01T11:00'))
  assert.equal(t.difficulty, s.difficulty)
  assert.equal(t.stability, s.stability)
  assert.equal(t.lastReview, s.lastReview)
  assert.equal(t.taughtAt, T('01T11:00').toISOString())
  const u = onTaught(fresh(), T('01T11:00'))
  assert.equal(u.phase, 'learning')
  assert.equal(u.stability, 0)
})

test('很有把握却答错 → 当天晚些复测', () => {
  const s = learningAt(T('01T10:00'))
  const r = onAttempt(s, att({ correct: false, confidence: 'sure' }), T('01T14:00'))
  assert.equal(r.followUps.length, 1)
  assert.equal(r.followUps[0].kind, 'retest_today')
  const at = new Date(r.followUps[0].at as string)
  assert.equal(at.toISOString(), T('01T15:00').toISOString())
  assert.equal(r.state.phase, 'learning')
  assert.equal(r.state.streak, 0)
  // 没把握的答错不发复测
  const r2 = onAttempt(s, att({ correct: false, confidence: 'maybe' }), T('01T14:00'))
  assert.deepEqual(r2.followUps, [])
  // 临近零点：不跨过当天，至少 10 分钟后
  const late = onAttempt(learningAt(T('01T20:00')), att({ correct: false }), T('01T23:30'))
  assert.equal(new Date(late.followUps[0].at as string).toISOString(), T('01T23:59').toISOString())
})

test('当天答错 2 次 → 暂停到次日零点并检查前置；次日恢复 learning', () => {
  const s = learningAt(T('01T09:00'))
  const r1 = onAttempt(s, att({ correct: false, confidence: 'maybe' }), T('01T10:00'))
  assert.equal(r1.state.phase, 'learning')
  assert.equal(r1.state.wrongToday, 1)
  const r2 = onAttempt(r1.state, att({ correct: false, confidence: 'sure' }), T('01T10:30'))
  assert.equal(r2.state.phase, 'parked')
  assert.equal(r2.state.cooldownUntil, T('02T00:00').toISOString())
  assert.deepEqual(
    r2.followUps.map((f) => f.kind),
    ['park', 'check_prereq'],
    '暂停时不再发当天复测',
  )
  assert.equal(r2.followUps[0].at, T('02T00:00').toISOString())
  assert.equal(effectivePhase(r2.state, T('01T23:00')), 'parked')
  assert.equal(effectivePhase(r2.state, T('02T08:00')), 'learning')
  const r3 = onAttempt(r2.state, att({}), T('02T08:00'))
  assert.equal(r3.state.phase, 'learning')
  assert.equal(r3.state.cooldownUntil, undefined)
  assert.deepEqual(r3.followUps, [])
})

test('答错分在两天：不暂停', () => {
  const s = learningAt(T('01T09:00'))
  const r1 = onAttempt(s, att({ correct: false, confidence: 'maybe' }), T('01T22:00'))
  const r2 = onAttempt(r1.state, att({ correct: false, confidence: 'maybe' }), T('02T08:00'))
  assert.equal(r2.state.phase, 'learning')
  assert.equal(r2.state.wrongToday, 1)
  assert.equal(r2.state.wrongDay, '2026-12-02')
})

test('learning → review：连对 3 次且至少一次距上次接触 ≥ 2 小时', () => {
  // 讲解 10:00，10:05/10:10/10:15 连对 3 次，都没隔 2 小时 → 还在 learning
  let s: LearnerState = onTaught(fresh(), T('01T10:00'))
  for (const m of ['05', '10', '15']) s = onAttempt(s, att({}), T(`01T10:${m}`)).state
  assert.equal(s.streak, 3)
  assert.equal(s.phase, 'learning')
  // 第 4 次隔了 2 小时以上 → review
  s = onAttempt(s, att({}), T('01T12:30')).state
  assert.equal(s.phase, 'review')

  // 第二次就隔了 2 小时：第 3 次连对时晋级
  let t: LearnerState = onTaught(fresh(), T('01T08:00'))
  t = onAttempt(t, att({}), T('01T08:10')).state
  t = onAttempt(t, att({}), T('01T10:10')).state // 正好 2 小时
  assert.equal(t.phase, 'learning')
  t = onAttempt(t, att({}), T('01T10:15')).state
  assert.equal(t.phase, 'review')
})

test('猜对不计连对；答错清零连对和间隔标记', () => {
  let s: LearnerState = onTaught(fresh(), T('01T08:00'))
  s = onAttempt(s, att({}), T('01T10:30')).state
  assert.equal(s.streak, 1)
  assert.equal(s.spacedOk, true)
  s = onAttempt(s, att({ confidence: 'guess' }), T('01T10:35')).state
  assert.equal(s.streak, 1)
  s = onAttempt(s, att({ correct: false, confidence: 'maybe' }), T('01T10:40')).state
  assert.equal(s.streak, 0)
  assert.equal(s.spacedOk, false)
})

test('计算失误且方法对 = Hard，不重置：稳定性不降、连对不清零、不计当天答错', () => {
  let s: LearnerState = onTaught(fresh(), T('01T08:00'))
  s = onAttempt(s, att({}), T('01T10:30')).state
  s = onAttempt(s, att({}), T('02T10:30')).state
  const before = s
  const r = onAttempt(s, att({ correct: false, cause: 'calc_slip', confidence: 'sure' }), T('03T10:30'))
  assert.ok(r.state.stability > before.stability)
  assert.equal(r.state.streak, before.streak)
  assert.equal(r.state.wrongToday ?? 0, before.wrongToday ?? 0)
  assert.equal(r.state.slips, 1)
  assert.deepEqual(r.followUps, [])
  // 同样情况下真答错会降稳定性
  const wrong = onAttempt(s, att({ correct: false, cause: 'method_wrong' }), T('03T10:30'))
  assert.ok(wrong.state.stability < before.stability)
})

test('复习轮答错 → 回到 learning；答对没见过的变体且有把握计入 novelOk', () => {
  // 冷做答对后再连对两次（隔 ≥ 2 小时）进入复习
  let s = onAttempt(fresh('reviewed'), att({ novel: true }), T('01T10:00')).state
  s = onAttempt(s, att(), T('01T12:30')).state
  s = onAttempt(s, att(), T('01T15:00')).state
  assert.equal(s.phase, 'review')
  const ok = onAttempt(s, att({ novel: true }), T('05T10:00')).state
  assert.equal(ok.phase, 'review')
  assert.equal(ok.novelOk, 2)
  const lapse = onAttempt(s, att({ correct: false, confidence: 'maybe' }), T('05T10:00')).state
  assert.equal(lapse.phase, 'learning')
})

test('同一天多次作答走 FSRS 短期公式（R 当天几乎不降，稳定性按倍数变化）', () => {
  const s = learningAt(T('01T10:00')) // Hard 初始化：S = w1
  const r = onAttempt(s, att({}), T('01T13:00')).state
  assert.ok(Math.abs(r.stability - s.stability * Math.exp(0.51655 * 0.6621)) < 1e-9)
})

test('probAtExam：= 从上次作答到考试的 R；越早考越高；考试当天和已过考试日都能算', () => {
  const s = learningAt(T('01T10:00'))
  const days = (new Date(EXAM).getTime() - T('01T10:00').getTime()) / 86_400_000
  assert.ok(Math.abs(probAtExam(s) - forgettingCurve(days, s.stability)) < 1e-12)
  const sooner: MasteryState = { ...s, examAt: '2026-12-05T09:00:00+08:00' }
  assert.ok(probAtExam(sooner) > probAtExam(s))
  const sameDay: MasteryState = { ...s, examAt: '2026-12-01T15:00:00+08:00' }
  assert.ok(probAtExam(sameDay) > 0.9)
  const past: MasteryState = { ...s, examAt: '2026-11-20T09:00:00+08:00' }
  assert.equal(probAtExam(past), 1) // 考试在作答之前：按 0 天算，不报错
  // 只有日期的考试时间按本地 09:00
  const dateOnly: MasteryState = { ...s, examAt: '2026-12-20' }
  assert.ok(Math.abs(probAtExam(dateOnly) - probAtExam(s)) < 1e-12)
})

test('forecast：期望 = Σ w·p，80% 区间按伯努利方差，限制在 0 到卷面总分', () => {
  assert.deepEqual(forecast('none', []), { courseId: 'none', low: 0, high: 0, expected: 0 })
  const mk = (id: string, w: number, prior: number): LearnerState => ({ ...fresh(), pointId: id, w, prior })
  const states = [mk('a', 30, 0.5), mk('b', 20, 0.8), mk('c', 10, 0), { ...mk('x', 50, 1), courseId: 'other' }]
  const f = forecast('la', states)
  const mean = 30 * 0.5 + 20 * 0.8
  const sd = Math.sqrt(30 * 30 * 0.25 + 20 * 20 * 0.16)
  assert.equal(f.expected, Math.round(mean * 10) / 10)
  assert.equal(f.low, Math.round((mean - 1.2815515655446004 * sd) * 10) / 10)
  assert.equal(f.high, Math.round((mean + 1.2815515655446004 * sd) * 10) / 10)
  assert.ok(f.low <= f.expected && f.expected <= f.high)
  // p 都是 0 或 1 时没有方差
  const sure = forecast('la', [mk('a', 40, 1), mk('b', 20, 0)])
  assert.deepEqual(sure, { courseId: 'la', low: 40, high: 40, expected: 40 })
  // 上限是卷面总分：传了总分就用它，不传用 Σw；150 分的卷不会被截到 100
  const big = forecast('la', [mk('a', 80, 1), mk('b', 70, 0.9)])
  assert.equal(big.expected, 143)
  assert.equal(big.high, 150)
  const capped = forecast('la', [mk('a', 80, 1), mk('b', 70, 0.9)], { totalScore: 100 })
  assert.equal(capped.high, 100)
  assert.equal(capped.expected, 100)
  const small = forecast('la', [mk('a', 60, 0.05)])
  assert.equal(small.low, 0)
  // 单个考点 w=10、p=0.5：区间上沿不超过能拿的 10 分
  assert.equal(forecast('la', [mk('a', 10, 0.5)]).high, 10)
})

test('没有任何作答：forecast 用先验', () => {
  const states = ['a', 'b', 'c', 'd'].map((id) => initMastery({ pointId: id, courseId: 'la', w: 25, examAt: EXAM, base: 'zero' }))
  const f = forecast('la', states)
  assert.equal(f.expected, 5) // 100 × 0.05
  assert.ok(f.low >= 0 && f.high > f.expected)
})

test('答错不让「考试时记得」和预计分上升（0 基础听完课答错、计算失误、冷做失误都一样）；答对后上限去掉', () => {
  const base = onTaught(fresh('zero'), T('01T09:00'))
  const p0 = probAtExam(base)
  const f0 = forecast('la', [base]).expected
  for (const a of [
    att({ correct: false, confidence: 'guess' }),
    att({ correct: false, confidence: 'maybe', cause: 'concept_confusion' }),
    att({ correct: false, confidence: 'sure', cause: 'calc_slip' }),
  ]) {
    const r = onAttempt(base, a, T('01T10:00')).state
    assert.ok(probAtExam(r) <= p0 + 1e-12, `答错后考试时记得 ${probAtExam(r)} 高于答错前 ${p0}`)
    assert.ok(forecast('la', [r]).expected <= f0, '预计分不涨')
  }
  // 冷做时计算失误（会建立记忆）也不涨
  const cold = fresh('zero')
  const c1 = onAttempt(cold, att({ correct: false, cause: 'calc_slip' }), T('01T10:00')).state
  assert.ok(probAtExam(c1) <= probAtExam(cold) + 1e-12)
  // 连错两次：还是不涨
  const w1 = onAttempt(base, att({ correct: false }), T('01T10:00')).state
  const w2 = onAttempt(w1, att({ correct: false }), T('01T13:00')).state
  assert.ok(probAtExam(w2) <= p0 + 1e-12)
  // 答对：上限去掉，按 FSRS 涨
  const ok = onAttempt(w1, att({ correct: true, confidence: 'sure' }), T('01T13:00')).state
  assert.equal(ok.examCap, undefined)
  assert.ok(probAtExam(ok) > p0)
})

test('memoryStatus：还没学 / 记得牢 / 快忘了', async () => {
  const { memoryStatus } = await import('./mastery.ts')
  const s0 = fresh('zero')
  assert.equal(memoryStatus(s0, T('01T09:00')), 'unlearned')
  // 冷做没做出来：还是还没学
  const pre = onAttempt(s0, att({ correct: false }), T('01T09:00')).state
  assert.equal(memoryStatus(pre, T('01T09:05')), 'unlearned')
  // 听完课还没练：快忘了（要去练）
  const taught = onTaught(s0, T('01T09:00'))
  assert.equal(memoryStatus(taught, T('01T09:30')), 'fading')
  // 只答对 1 次还不算记得牢；隔开再答对 1 次：记得牢；隔很久：快忘了
  const once = onAttempt(taught, att({ correct: true, confidence: 'sure' }), T('01T10:00')).state
  assert.equal(memoryStatus(once, T('01T10:05')), 'fading')
  const ok = onAttempt(once, att({ correct: true, confidence: 'sure' }), T('01T12:30')).state
  assert.equal(memoryStatus(ok, T('01T12:35')), 'solid')
  assert.equal(memoryStatus(ok, T('15T10:00')), 'fading')
  // 答错：快忘了
  const wrong = onAttempt(ok, att({ correct: false }), T('01T11:00')).state
  assert.equal(memoryStatus(wrong, T('01T11:05')), 'fading')
})
