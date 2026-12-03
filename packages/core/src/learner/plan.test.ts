// 固定时区，保证「当天」「就寝时间」在任何机器上都一样
process.env.TZ = 'Asia/Shanghai'

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Base, MasteryPhase } from '../types.ts'
import { type LearnerState, initMastery, memoryStatus, onAttempt, onTaught, onViewed } from './mastery.ts'
import { PLAN_DEFAULTS, type DayPlanResult, type TimedPlanItem, planDay } from './plan.ts'

const DATE = '2026-12-01'
const at = (d: string, hm = '09:00') => `${d}T${hm}:00+08:00`

function unseen(id: string, course: string, examAt: string, w: number, base: Base = 'some'): LearnerState {
  return initMastery({ pointId: id, courseId: course, w, examAt, base })
}

function withMem(
  id: string,
  course: string,
  examAt: string,
  o: { w: number; S: number; D?: number; last: string; phase?: MasteryPhase; base?: Base },
): LearnerState {
  return {
    ...unseen(id, course, examAt, o.w, o.base ?? 'some'),
    difficulty: o.D ?? 5,
    stability: o.S,
    lastReview: o.last,
    phase: o.phase ?? 'review',
    streak: 3,
  }
}

const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))
const isNew = (i: TimedPlanItem) => i.action === 'teach' || i.action === 'pretest'

/** 计划项的绝对分钟（跨零点的按次日算） */
function timeline(p: DayPlanResult): { item: TimedPlanItem; s: number; e: number }[] {
  let dayOffset = 0
  let prev = -1
  return p.items.map((item) => {
    let s = toMin(item.start) + dayOffset
    if (s < prev) {
      dayOffset += 1440
      s += 1440
    }
    prev = s
    return { item, s, e: s + item.minutes }
  })
}

function checkBasics(p: DayPlanResult, budget: number) {
  const tl = timeline(p)
  const used = p.items.reduce((a, b) => a + b.minutes, 0)
  assert.ok(used <= budget, `用时 ${used} 超过预算 ${budget}`)
  for (let i = 1; i < tl.length; i++) assert.ok(tl[i].s >= tl[i - 1].e, '计划项不能重叠')
  // 同一门课连续不超过 50 分钟
  let run = 0
  for (let i = 0; i < tl.length; i++) {
    const contiguous = i > 0 && tl[i].s === tl[i - 1].e && tl[i].item.courseId === tl[i - 1].item.courseId
    run = contiguous ? run + tl[i].item.minutes : tl[i].item.minutes
    assert.ok(run <= PLAN_DEFAULTS.courseBlockMax, `同一门课连续 ${run} 分钟`)
  }
  for (const i of p.items) assert.ok(i.gain >= 0 && i.minutes > 0) // 终检可能增益很小
}

test('没有任何作答：按基础决定入口（0 基础/学过一点先讲，复习过先试一题）', () => {
  const exam = at('2026-12-20')
  for (const [base, action] of [
    ['zero', 'teach'],
    ['some', 'teach'],
    ['reviewed', 'pretest'],
  ] as const) {
    const states = ['a', 'b', 'c'].map((id) => unseen(id, 'la', exam, 10, base))
    const p = planDay({ date: DATE, budgetMin: 120, courses: [{ id: 'la', examAt: exam }], states })
    assert.ok(p.items.length > 0)
    assert.equal(p.items[0].action, action)
    assert.equal(p.items[0].start, '08:00')
    assert.deepEqual(p.dropped, [])
    assert.equal(p.horizons.la, 'long')
    checkBasics(p, 120)
  }
})

test('每分钟增益最大：分值高的先学；考试近的课先学；「更重要」加权能翻转', () => {
  const near = at('2026-12-08')
  const far = at('2026-12-28')
  const s1 = [unseen('lo', 'A', far, 4), unseen('hi', 'A', far, 16)]
  const p1 = planDay({ date: DATE, budgetMin: 30, courses: [{ id: 'A', examAt: far }], states: s1 })
  assert.equal(p1.items[0].pointId, 'hi')

  const s2 = [unseen('x', 'NEAR', near, 10), unseen('y', 'FAR', far, 10)]
  const courses = [
    { id: 'NEAR', examAt: near },
    { id: 'FAR', examAt: far },
  ]
  const p2 = planDay({ date: DATE, budgetMin: 25, courses, states: s2 })
  assert.equal(p2.items.length, 1)
  assert.equal(p2.items[0].courseId, 'NEAR')
  assert.equal(p2.horizons.NEAR, 'mid')
  assert.equal(p2.horizons.FAR, 'long')

  const p3 = planDay({ date: DATE, budgetMin: 25, courses: [courses[0], { ...courses[1], weight: 3 }], states: s2 })
  assert.equal(p3.items[0].courseId, 'FAR')
})

test('多门课一起排：两门课交错，同一门课连续不超过 50 分钟', () => {
  const ea = at('2026-12-10')
  const eb = at('2026-12-12')
  const states = [
    ...Array.from({ length: 6 }, (_, i) => unseen(`a${i}`, 'A', ea, 8 + i)),
    ...Array.from({ length: 6 }, (_, i) => unseen(`b${i}`, 'B', eb, 8 + i)),
  ]
  const p = planDay({
    date: DATE,
    budgetMin: 300,
    courses: [
      { id: 'A', examAt: ea },
      { id: 'B', examAt: eb },
    ],
    states,
    bedtime: '23:00',
  })
  checkBasics(p, 300)
  assert.ok(p.items.some((i) => i.courseId === 'A'))
  assert.ok(p.items.some((i) => i.courseId === 'B'))
})

test('只有一门课：连续学满 50 分钟就插休息', () => {
  const exam = at('2026-12-20')
  const states = Array.from({ length: 6 }, (_, i) => unseen(`p${i}`, 'la', exam, 10 + i))
  const p = planDay({ date: DATE, budgetMin: 150, courses: [{ id: 'la', examAt: exam }], states })
  checkBasics(p, 150)
  const tl = timeline(p)
  // 前两项 25+25 = 50 分钟，第三项前必须有间隔
  assert.equal(tl[0].item.minutes + tl[1].item.minutes, 50)
  assert.ok(tl[2].s > tl[1].e)
})

test('新学数量有上限（按基础，可覆盖）', () => {
  const exam = at('2026-12-20')
  const states = Array.from({ length: 20 }, (_, i) => unseen(`p${i}`, 'la', exam, 5, 'zero'))
  const p = planDay({ date: DATE, budgetMin: 600, courses: [{ id: 'la', examAt: exam }], states })
  assert.equal(p.items.filter(isNew).length, 4)
  const p2 = planDay({ date: DATE, budgetMin: 600, courses: [{ id: 'la', examAt: exam, newCap: 2 }], states })
  assert.equal(p2.items.filter(isNew).length, 2)
})

test('不排在就寝时间之后，就寝前 1 小时不学新内容（含跨零点的就寝时间）', () => {
  const exam = at('2026-12-20')
  const states = Array.from({ length: 8 }, (_, i) => unseen(`p${i}`, 'la', exam, 10))
  const p = planDay({ date: DATE, budgetMin: 300, courses: [{ id: 'la', examAt: exam }], states, startTime: '19:00', bedtime: '21:30' })
  assert.ok(p.items.length > 0)
  for (const { item, e } of timeline(p)) {
    assert.ok(e <= toMin('21:30'), `${item.start} 结束晚于就寝`)
    if (isNew(item)) assert.ok(e <= toMin('20:30'), `${item.start} 新学太靠近就寝`)
  }
  const late = planDay({ date: DATE, budgetMin: 300, courses: [{ id: 'la', examAt: exam }], states, startTime: '22:00', bedtime: '00:30' })
  assert.ok(late.items.length > 0)
  for (const { item, e } of timeline(late)) {
    assert.ok(e <= toMin('00:30') + 1440)
    if (isNew(item)) assert.ok(e <= toMin('23:30'))
  }
  // 就寝时间已过：什么都不排
  const none = planDay({ date: DATE, budgetMin: 300, courses: [{ id: 'la', examAt: exam }], states, startTime: '22:00', bedtime: '21:00' })
  assert.deepEqual(none.items, [])
})

test('now 晚于开始时间时从现在排', () => {
  const exam = at('2026-12-20')
  const states = [unseen('p', 'la', exam, 10)]
  const p = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: exam }], states, now: at(DATE, '15:20') })
  assert.equal(p.items[0].start, '15:20')
})

test('H ≥ 14 天只复习到期的；3–14 天间隔上限收紧；≤ 3 天不看到期', () => {
  const mk = (examAt: string) => [withMem('r', 'la', examAt, { w: 10, S: 10, last: at('2026-11-28') })]
  const long = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: at('2026-12-30') }], states: mk(at('2026-12-30')) })
  assert.equal(long.horizons.la, 'long')
  assert.equal(long.items.length, 0, 'S = 10 天，3 天前复习过，还没到期')
  const mid = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: at('2026-12-10') }], states: mk(at('2026-12-10')) })
  assert.equal(mid.horizons.la, 'mid')
  assert.deepEqual(
    mid.items.map((i) => i.action),
    ['review'],
    '剩 9 天，间隔上限 3 天，已到期；H > 3 时每天只复习一次',
  )
  const short = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: at('2026-12-03') }], states: mk(at('2026-12-03')) })
  assert.equal(short.horizons.la, 'short')
  assert.ok(short.items.length >= 1 && short.items.every((i) => i.action === 'review'))
  // 长尺度：S 到期了就排
  const due = planDay({
    date: DATE,
    budgetMin: 60,
    courses: [{ id: 'la', examAt: at('2026-12-30') }],
    states: [withMem('r', 'la', at('2026-12-30'), { w: 10, S: 2, last: at('2026-11-28') })],
  })
  assert.equal(due.items.length, 1)
})

test('≤ 3 天：同一考点当天检索 2–3 次，间隔 ≥ 90 分钟', () => {
  const exam = at('2026-12-03')
  const states = ['a', 'b'].map((id) => withMem(id, 'la', exam, { w: 20, S: 1, last: at('2026-11-29') }))
  const p = planDay({ date: DATE, budgetMin: 120, courses: [{ id: 'la', examAt: exam }], states, bedtime: '23:00' })
  checkBasics(p, 120)
  for (const id of ['a', 'b']) {
    const times = timeline(p)
      .filter((x) => x.item.pointId === id)
      .map((x) => x)
    assert.ok(times.length >= 2 && times.length <= PLAN_DEFAULTS.maxRetrievalsPerDay, `${id} 检索 ${times.length} 次`)
    for (let i = 1; i < times.length; i++) assert.ok(times[i].s - times[i - 1].e >= PLAN_DEFAULTS.shortGapMin)
  }
})

test('≤ 3 天先取舍：放不下的进 dropped，写明预计少几分，按损失从大到小', () => {
  const exam = at('2026-12-03') // 剩 2 天，按剩余预算取舍
  const states = Array.from({ length: 12 }, (_, i) => unseen(`p${String(i).padStart(2, '0')}`, 'la', exam, 2 + i))
  const p = planDay({ date: DATE, budgetMin: 120, courses: [{ id: 'la', examAt: exam }], states, bedtime: '23:00' })
  checkBasics(p, 120)
  assert.equal(p.horizons.la, 'short')
  assert.ok(p.dropped.length > 0)
  for (const d of p.dropped) {
    assert.equal(d.courseId, 'la')
    assert.ok(d.expectedLoss > 0)
  }
  for (let i = 1; i < p.dropped.length; i++) assert.ok(p.dropped[i - 1].expectedLoss >= p.dropped[i].expectedLoss)
  // 留下学的都是分值更高的
  const taught = new Set(p.items.filter(isNew).map((i) => i.pointId))
  const droppedIds = new Set(p.dropped.map((d) => d.pointId))
  for (const id of taught) assert.ok(!droppedIds.has(id))
  const minTaughtW = Math.min(...states.filter((s) => taught.has(s.pointId)).map((s) => s.w))
  const maxDroppedW = Math.max(...states.filter((s) => droppedIds.has(s.pointId)).map((s) => s.w))
  assert.ok(minTaughtW > maxDroppedW)
})

test('只求及格的课放弃得更激进', () => {
  const exam = at('2026-12-03')
  const known = Array.from({ length: 8 }, (_, i) => withMem(`k${i}`, 'la', exam, { w: 10, S: 30, last: at('2026-11-30') }))
  const fresh = Array.from({ length: 4 }, (_, i) => unseen(`n${i}`, 'la', exam, 5))
  const states = [...known, ...fresh]
  const normal = planDay({ date: DATE, budgetMin: 240, courses: [{ id: 'la', examAt: exam }], states })
  const pass = planDay({ date: DATE, budgetMin: 240, courses: [{ id: 'la', examAt: exam, passOnly: true }], states })
  assert.ok(pass.dropped.length > normal.dropped.length, `passOnly ${pass.dropped.length} vs ${normal.dropped.length}`)
  assert.equal(normal.dropped.length, 0)
  assert.deepEqual(pass.dropped.map((d) => d.pointId).sort(), ['n0', 'n1', 'n2', 'n3'])
  assert.ok(!pass.items.some(isNew), '已够及格线：放弃的不再拉回')
})

test('开考当天只复测，没学过的进 dropped', () => {
  const exam = at(DATE, '14:00')
  const states = [
    withMem('r1', 'la', exam, { w: 15, S: 5, last: at('2026-11-27') }),
    withMem('l1', 'la', exam, { w: 10, S: 1, last: at('2026-11-30'), phase: 'learning' }),
    unseen('u1', 'la', exam, 12),
    unseen('u2', 'la', exam, 8),
  ]
  const p = planDay({ date: DATE, budgetMin: 120, courses: [{ id: 'la', examAt: exam }], states })
  assert.ok(p.items.length > 0)
  for (const i of p.items) assert.ok(i.action === 'review' || i.action === 'practice', i.action)
  assert.ok(p.items.some((i) => i.pointId === 'r1'))
  assert.deepEqual(p.dropped.map((d) => d.pointId).sort(), ['u1', 'u2'])
})

test('最后 48 小时：分值高、两天内没复习过的点先终检', () => {
  const exam = at('2026-12-02')
  const states = [
    withMem('big', 'la', exam, { w: 20, S: 60, last: at('2026-11-20') }),
    ...Array.from({ length: 5 }, (_, i) => withMem(`s${i}`, 'la', exam, { w: 5, S: 0.5, last: at('2026-11-30') })),
  ]
  const p = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: exam }], states })
  assert.equal(p.items[0].pointId, 'big')
})

test('考试当天：只复测，且在开考前 30 分钟结束；别的课照常', () => {
  const examToday = at(DATE, '14:00')
  const later = at('2026-12-15')
  const states = [
    ...Array.from({ length: 6 }, (_, i) => withMem(`m${i}`, 'today', examToday, { w: 10, S: 2, last: at('2026-11-29') })),
    unseen('u', 'today', examToday, 10),
    unseen('x', 'next', later, 10),
  ]
  const p = planDay({
    date: DATE,
    budgetMin: 600,
    courses: [
      { id: 'today', examAt: examToday },
      { id: 'next', examAt: later },
    ],
    states,
    startTime: '12:30',
  })
  assert.equal(p.horizons.today, 'short')
  const todayItems = timeline(p).filter((x) => x.item.courseId === 'today')
  assert.ok(todayItems.length > 0)
  for (const { item, e } of todayItems) {
    assert.equal(item.action, 'review')
    assert.ok(e <= toMin('13:30'), `${item.start} 太靠近开考`)
  }
  assert.ok(p.items.some((i) => i.courseId === 'next' && i.action === 'teach'))
  assert.ok(p.dropped.some((d) => d.pointId === 'u'))
})

test('已过考试日：这门课不排、不进放弃清单', () => {
  const past = at('2026-11-28')
  const morning = at(DATE, '07:00') // 今天早上已经考完
  const states = [unseen('a', 'old', past, 10), unseen('b', 'am', morning, 10), withMem('c', 'old', past, { w: 10, S: 1, last: at('2026-11-20') })]
  const p = planDay({
    date: DATE,
    budgetMin: 120,
    courses: [
      { id: 'old', examAt: past },
      { id: 'am', examAt: morning },
    ],
    states,
  })
  assert.deepEqual(p.items, [])
  assert.deepEqual(p.dropped, [])
  assert.equal(p.horizons.old, 'over')
  assert.equal(p.horizons.am, 'over')
})

test('预算为 0：不排任何项；≤ 3 天的课没学的全部列入放弃', () => {
  const near = at('2026-12-03')
  const far = at('2026-12-25')
  const states = [unseen('a', 'near', near, 10), unseen('b', 'near', near, 6), unseen('c', 'far', far, 10)]
  const p = planDay({
    date: DATE,
    budgetMin: 0,
    courses: [
      { id: 'near', examAt: near },
      { id: 'far', examAt: far },
    ],
    states,
  })
  assert.deepEqual(p.items, [])
  assert.equal(p.budgetMin, 0)
  assert.deepEqual(
    p.dropped.map((d) => d.pointId),
    ['a', 'b'],
  )
})

test('学生放弃过的考点：有空时按增益拉回，没空就列在放弃清单里', () => {
  const exam = at('2026-12-20')
  const gaveUp: LearnerState = { ...unseen('g', 'la', exam, 10), phase: 'dropped' }
  const other = unseen('o', 'la', exam, 4)
  const roomy = planDay({ date: DATE, budgetMin: 120, courses: [{ id: 'la', examAt: exam }], states: [gaveUp, other] })
  assert.equal(roomy.items[0].pointId, 'o', '先排没放弃的')
  assert.ok(roomy.items.some((i) => i.pointId === 'g'))
  assert.deepEqual(roomy.dropped, [])
  const tight = planDay({ date: DATE, budgetMin: 25, courses: [{ id: 'la', examAt: exam }], states: [gaveUp, other] })
  assert.deepEqual(
    tight.items.map((i) => i.pointId),
    ['o'],
  )
  assert.equal(tight.dropped.length, 1)
  assert.equal(tight.dropped[0].pointId, 'g')
  assert.ok(tight.dropped[0].expectedLoss > 0)
})

test('暂停的考点当天不排，次日恢复', () => {
  const exam = at('2026-12-20')
  const parked: LearnerState = {
    ...withMem('p', 'la', exam, { w: 10, S: 0.5, last: at(DATE, '10:00'), phase: 'parked' }),
    cooldownUntil: at('2026-12-02', '00:00'),
  }
  const today = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: exam }], states: [parked], startTime: '13:00' })
  assert.deepEqual(today.items, [])
  const tomorrow = planDay({ date: '2026-12-02', budgetMin: 60, courses: [{ id: 'la', examAt: exam }], states: [parked] })
  assert.equal(tomorrow.items[0]?.action, 'practice')
})

test('learning 阶段的检索至少隔 2 小时（讲完不马上反复刷）', () => {
  const exam = at('2026-12-20')
  const p = planDay({ date: DATE, budgetMin: 200, courses: [{ id: 'la', examAt: exam }], states: [unseen('a', 'la', exam, 20)] })
  const tl = timeline(p)
  assert.equal(tl[0].item.action, 'teach')
  assert.ok(tl.length >= 2)
  for (let i = 1; i < tl.length; i++) assert.ok(tl[i].s - tl[i - 1].e >= PLAN_DEFAULTS.learnGapMin)
})

test('拉回放弃的考点前，先给保留考点今天稍后的检索留够时间', () => {
  const exam = at('2026-12-02') // 只剩今天能学新内容
  const states = [unseen('A', 'la', exam, 20), unseen('B', 'la', exam, 10)]
  // 取舍容量 55×1×0.7 = 38.5：A（25+2×4=33）留下，B 放弃
  const p = planDay({ date: DATE, budgetMin: 55, courses: [{ id: 'la', examAt: exam }], states })
  assert.deepEqual(
    p.items.map((i) => `${i.pointId}:${i.action}`),
    ['A:teach', 'A:practice', 'A:practice'],
    '讲完 A 后剩 30 分钟，拉回 B（25）会挤掉 A 的两次复测，所以不拉回',
  )
  assert.deepEqual(
    p.dropped.map((d) => d.pointId),
    ['B'],
  )
  // 预算宽裕时 B 会被拉回
  const roomy = planDay({ date: DATE, budgetMin: 70, courses: [{ id: 'la', examAt: exam }], states })
  assert.ok(roomy.items.some((i) => i.pointId === 'B'))
  assert.deepEqual(roomy.dropped, [])
})

test('随机组合（固定种子）：预算、不重叠、50 分钟、就寝、考试终点、新学上限都成立', () => {
  let seed = 20261201
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]
  const phases: MasteryPhase[] = ['unseen', 'pretested', 'learning', 'review', 'parked', 'dropped']
  for (let round = 0; round < 60; round++) {
    const nCourses = 1 + Math.floor(rnd() * 3)
    const courses = Array.from({ length: nCourses }, (_, i) => {
      const day = 1 + Math.floor(rnd() * 25) // 12-01 到 12-25
      return {
        id: `c${i}`,
        examAt: at(`2026-12-${String(day).padStart(2, '0')}`, pick(['09:00', '14:00', '19:00'])),
        weight: pick([undefined, 1, 2]),
        passOnly: rnd() < 0.3,
      }
    })
    const states: LearnerState[] = []
    for (const c of courses) {
      const n = 3 + Math.floor(rnd() * 10)
      for (let k = 0; k < n; k++) {
        const base = pick(['zero', 'some', 'reviewed'] as const)
        const phase = pick(phases)
        const w = 1 + Math.floor(rnd() * 15)
        if (phase === 'unseen' || phase === 'pretested' || (phase === 'dropped' && rnd() < 0.5)) {
          states.push({ ...unseen(`${c.id}p${k}`, c.id, c.examAt, w, base), phase })
        } else {
          const lastDay = 20 + Math.floor(rnd() * 12) // 11-20 到 12-01
          const last = lastDay <= 30 ? at(`2026-11-${lastDay}`, '10:00') : at(DATE, '07:00')
          states.push({
            ...withMem(`${c.id}p${k}`, c.id, c.examAt, { w, S: 0.3 + rnd() * 40, D: 1 + rnd() * 9, last, phase, base }),
            cooldownUntil: phase === 'parked' ? at(pick(['2026-12-01', '2026-12-02']), '00:00') : undefined,
          })
        }
      }
    }
    const budget = pick([0, 15, 60, 180, 420])
    const bedtime = pick([undefined, '22:30', '23:30', '00:30'])
    const startTime = pick([undefined, '08:00', '18:00'])
    const p = planDay({ date: DATE, budgetMin: budget, courses, states, bedtime, startTime })
    checkBasics(p, budget)
    const tl = timeline(p)
    const startMin = toMin(startTime ?? '08:00')
    const bedMin = bedtime ? toMin(bedtime) + (bedtime < '06:00' ? 1440 : 0) : 1440
    const newCount = new Map<string, number>()
    for (const { item, s, e } of tl) {
      assert.ok(s >= startMin)
      assert.ok(e <= bedMin, `第 ${round} 轮：${item.start} 超过就寝`)
      if (isNew(item) && bedtime) assert.ok(e <= bedMin - 60)
      const c = courses.find((x) => x.id === item.courseId)!
      const examMs = new Date(c.examAt).getTime()
      const endMs = new Date(at(DATE, '00:00')).getTime() + e * 60_000
      assert.ok(endMs <= examMs - 30 * 60_000, `第 ${round} 轮：${item.courseId} 的 ${item.start} 超过考试终点`)
      if (isNew(item)) newCount.set(item.courseId, (newCount.get(item.courseId) ?? 0) + 1)
      const daysLeft = Math.round((new Date(c.examAt.slice(0, 10) + 'T00:00:00+08:00').getTime() - new Date(at(DATE, '00:00')).getTime()) / 86_400_000)
      if (daysLeft <= 0) assert.ok(item.action === 'review' || item.action === 'practice', '开考当天只复测')
      const st = states.find((x) => x.pointId === item.pointId)!
      if (st.phase === 'parked' && st.cooldownUntil && new Date(st.cooldownUntil).getTime() > endMs) assert.fail('暂停中的考点被排了')
    }
    for (const [, n] of newCount) assert.ok(n <= 8)
    const dropKeys = new Set(p.dropped.map((d) => `${d.courseId}/${d.pointId}`))
    for (const i of p.items) assert.ok(!dropKeys.has(`${i.courseId}/${i.pointId}`), '同一考点不能既排又放弃')
    for (const d of p.dropped) assert.ok(d.expectedLoss >= 0)
  }
})

test('同一天重排：新学上限、同一考点检索次数、连续 50 分钟都接着上午的算', () => {
  const exam = at('2026-12-20')
  const states = Array.from({ length: 10 }, (_, i) => unseen(`p${String(i).padStart(2, '0')}`, 'la', exam, 5 + i, 'zero'))
  const morning = planDay({ date: DATE, budgetMin: 600, courses: [{ id: 'la', examAt: exam }], states })
  const taughtIds = morning.items.filter(isNew).map((i) => i.pointId)
  assert.equal(taughtIds.length, 4)
  // 学生上午把这 4 个讲完，各做了一题
  const byId = new Map(states.map((s) => [s.pointId, s]))
  let t = new Date(at(DATE, '08:00')).getTime()
  for (const id of taughtIds) {
    t += 25 * 60_000
    const taught = onTaught(byId.get(id)!, new Date(t))
    t += 5 * 60_000
    const r = onAttempt(taught, { id: `x${id}`, pointId: id, questionId: `q${id}`, at: '', correct: true, confidence: 'maybe', hints: 0, seconds: 240, novel: false, grader: 'self' }, new Date(t))
    byId.set(id, r.state)
  }
  // 下午 13:00 重排：不再新学（上限 4 已用完），只排跟练
  const noon = planDay({ date: DATE, budgetMin: 600, courses: [{ id: 'la', examAt: exam }], states: [...byId.values()], now: at(DATE, '13:00') })
  assert.equal(noon.items.filter(isNew).length, 0, '下午重排又排了新学')
  assert.ok(noon.items.length > 0)
  // 每个考点今天合计最多检索 3 次（上午已做 1 次 → 下午最多 2 次）
  for (const id of taughtIds) assert.ok(noon.items.filter((i) => i.pointId === id).length <= 2)

  // 已经做满 3 次的考点，重排后不再排
  const full: LearnerState = { ...byId.get(taughtIds[0])!, touchDay: DATE, touchesToday: 3, lastContactAt: at(DATE, '09:00'), lastReview: at(DATE, '09:00') }
  const p3 = planDay({ date: DATE, budgetMin: 600, courses: [{ id: 'la', examAt: exam }], states: [full], now: at(DATE, '13:00') })
  assert.equal(p3.items.length, 0)

  // 刚连续学了 45 分钟同一门课：重排后第一项超过 5 分钟就要先休息
  const fresh = Array.from({ length: 3 }, (_, i) => unseen(`n${i}`, 'la', exam, 10, 'some'))
  const p4 = planDay({
    date: DATE, budgetMin: 120, courses: [{ id: 'la', examAt: exam }], states: fresh, now: at(DATE, '14:00'),
    recent: { courseId: 'la', minutes: 45, endAt: at(DATE, '13:58') },
  })
  assert.ok(p4.items.length > 0)
  assert.ok(toMin(p4.items[0].start) >= toMin('14:10'), `第一项 ${p4.items[0].start} 应在休息之后`)
  // 已经休息够了（结束超过 10 分钟）就不算
  const p5 = planDay({
    date: DATE, budgetMin: 120, courses: [{ id: 'la', examAt: exam }], states: fresh, now: at(DATE, '14:00'),
    recent: { courseId: 'la', minutes: 45, endAt: at(DATE, '13:40') },
  })
  assert.equal(p5.items[0].start, '14:00')
})

test('旧有序课单未提供前置字段：按原有顺序上课，「上课」带 lessonId；没上过课的考点不排练习、不单独排上课；基础课也排', () => {
  const exam = at('2027-01-12')
  // p3 分值最高，但它在第 3 节课，旧课单按顺序衔接。第 1 节是基础课（没有考点）
  const states = [unseen('p1', 'la', exam, 6, 'zero'), unseen('p2', 'la', exam, 8, 'zero'), unseen('p3', 'la', exam, 20, 'zero')]
  const lessons = [
    { id: 'L1', pointIds: [], minutes: 25 },
    { id: 'L2', pointIds: ['p1', 'p2'], minutes: 35 },
    { id: 'L3', pointIds: ['p3'], minutes: 35 },
  ]
  const p = planDay({ date: DATE, budgetMin: 240, courses: [{ id: 'la', examAt: exam, lessons }], states, bedtime: '23:00' })
  checkBasics(p, 240)
  const teach = p.items.filter((i) => i.action === 'teach')
  assert.deepEqual(teach.map((i) => i.lessonId), ['L1', 'L2', 'L3'], '按课程表顺序')
  assert.equal(teach[0].pointId, '', '基础课没有考点')
  assert.equal(teach[0].gain, 0, '无考点的基础课借用后继的排序价值，不把后继的卷面增益提前记一次')
  assert.equal(teach[1].minutes, 35)
  assert.ok(p.items.every((i) => i.action !== 'pretest'))
  // 每个考点的练习都排在它那节课之后
  const lessonEnd = new Map<string, number>()
  const tl = timeline(p)
  for (const x of tl) if (x.item.lessonId) for (const pid of lessons.find((l) => l.id === x.item.lessonId)!.pointIds) lessonEnd.set(pid, x.e)
  for (const x of tl) {
    if (x.item.action !== 'practice') continue
    const e = lessonEnd.get(x.item.pointId)
    assert.ok(e !== undefined && x.s >= e, `${x.item.pointId} 的练习排在上课之前`)
  }
})

test('按课程表走：听过课的考点排跟练；没上过课、也不在剩下的课里的考点照常排', () => {
  const exam = at('2027-01-12')
  const taught = onTaught(unseen('p1', 'la', exam, 8, 'zero'), new Date(at('2026-11-30', '20:00')))
  const orphan = unseen('p9', 'la', exam, 8, 'zero') // 它那节课已经标成上完了（旧数据），不在队列里
  const later = unseen('p2', 'la', exam, 8, 'zero')
  const p = planDay({
    date: DATE,
    budgetMin: 120,
    courses: [{ id: 'la', examAt: exam, lessons: [{ id: 'L5', pointIds: ['p2'], minutes: 35 }] }],
    states: [taught, orphan, later],
  })
  assert.ok(p.items.some((i) => i.pointId === 'p1' && i.action === 'practice'), '听过课的跟练')
  assert.ok(p.items.some((i) => i.pointId === 'p9'), '不在队列里的考点照常排')
  const p2 = p.items.filter((i) => i.pointId === 'p2')
  assert.equal(p2[0]?.lessonId, 'L5', 'p2 先跟着 L5 学')
  assert.ok(p2.slice(1).every((i) => i.action === 'practice'))
})

test('按课程表走：只看过往年题考法（onViewed）的考点不算上过课，不会排在前面几节课之前练', () => {
  const exam = at('2027-01-12')
  const viewed = onViewed(unseen('p6', 'la', exam, 20, 'zero'), new Date(at('2026-11-30', '20:00')))
  assert.equal(viewed.phase, 'learning')
  assert.equal(viewed.taughtAt, undefined)
  assert.equal(memoryStatus(viewed, new Date(at('2026-11-30', '20:05'))), 'unlearned', '只看过考法：还没学，不是快忘了')
  const lessons = [
    { id: 'L2', pointIds: ['p2'], minutes: 35 },
    { id: 'L6', pointIds: ['p6'], minutes: 35 },
  ]
  const p = planDay({ date: DATE, budgetMin: 240, courses: [{ id: 'la', examAt: exam, lessons }], states: [unseen('p2', 'la', exam, 8, 'zero'), viewed], bedtime: '23:00' })
  const tl = timeline(p)
  const l6 = tl.find((x) => x.item.lessonId === 'L6')
  for (const x of tl) {
    if (x.item.pointId !== 'p6' || x.item.lessonId) continue
    assert.ok(l6 && x.s >= l6.e, `p6 的${x.item.action}排在第 6 课之前`)
  }
  const l2 = tl.find((x) => x.item.lessonId === 'L2')!
  assert.ok(!l6 || l2.s < l6.s, '课按顺序')
  // 听过课的（onTaught）照旧：之后能单独练
  const taught = onTaught(viewed, new Date(at('2026-11-30', '21:00')))
  assert.equal(memoryStatus(taught, new Date(at('2026-11-30', '21:05'))), 'fading')
  assert.equal(onViewed(taught, new Date(at('2026-11-30', '22:00'))).taughtAt, taught.taughtAt, '听过课的再看考法不丢 taughtAt')
})

test('答错留下的上限：排程里也按上限算（预计分不虚高）', () => {
  const exam = at('2026-12-20')
  const s = onTaught(unseen('p1', 'la', exam, 10, 'zero'), new Date(at('2026-11-30', '20:00')))
  const wrong = onAttempt(s, { id: 'a', pointId: 'p1', questionId: 'q', at: '', correct: false, confidence: 'guess', hints: 0, seconds: 60, novel: false, grader: 'exact' }, new Date(at('2026-11-30', '20:10'))).state
  assert.ok(wrong.examCap !== undefined)
  const p = planDay({ date: DATE, budgetMin: 60, courses: [{ id: 'la', examAt: exam, passOnly: true, passLine: 1 }], states: [wrong] })
  // 只求及格、及格线 1 分：没有上限时 p≈0.2×10=2 分会被当成够了而降权；有上限就照常排
  assert.ok(p.items.length > 0)
})

test('planOutlook：第一天就是今天的计划；之后照计划做完往后推，课按顺序各上一次，开考当天不上新课', async () => {
  const { planOutlook } = await import('./plan.ts')
  const exam = at('2026-12-08')
  const states = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id, i) => unseen(id, 'la', exam, 6 + i, 'zero'))
  const lessons = [
    { id: 'L1', pointIds: [], minutes: 25 },
    ...states.map((s, i) => ({ id: `L${i + 2}`, pointIds: [s.pointId], minutes: 35 })),
  ]
  const input = { date: DATE, budgetMin: 90, courses: [{ id: 'la', examAt: exam, lessons }], states, bedtime: '23:00' }
  const days = planOutlook(input)
  assert.equal(days[0].date, DATE)
  assert.equal(days.at(-1)!.date, '2026-12-08', '排到考试那天')
  const today = planDay(input)
  assert.equal(days[0].minutes, today.items.reduce((a, x) => a + x.minutes, 0))
  const order = days.flatMap((d) => d.courses.flatMap((c) => c.lessonIds))
  assert.deepEqual(order, ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'], '每节课按顺序上一次')
  for (const d of days.filter((x) => x.date >= '2026-12-08')) assert.ok(d.courses.every((c) => c.lessonIds.length === 0), `${d.date} 不该上新课`)
  assert.ok(days.slice(1).some((d) => d.courses.some((c) => c.retrievals > 0)), '后面几天有练习')
})

test('没东西可练的考点（noPractice）：只排一次上课，不排练习、复习和「隔一会儿再练一遍」', () => {
  const exam = at('2026-12-20')
  const states = [
    unseen('idle', 'c', exam, 8, 'zero'),
    unseen('ok', 'c', exam, 8, 'zero'),
    withMem('idleOld', 'c', exam, { w: 8, S: 1, last: at('2026-11-28'), phase: 'learning' }),
  ]
  const input = { date: DATE, budgetMin: 600, courses: [{ id: 'c', examAt: exam }], states }
  const plain = planDay(input)
  assert.ok(plain.items.filter((i) => i.pointId === 'idle').length >= 2, '不标的话会排上课再排练习')
  const p = planDay({ ...input, courses: [{ id: 'c', examAt: exam, noPractice: ['idle', 'idleOld'] }] })
  checkBasics(p, 600)
  assert.deepEqual(p.items.filter((i) => i.pointId === 'idle').map((i) => i.action), ['teach'])
  assert.equal(p.items.filter((i) => i.pointId === 'idleOld').length, 0, '讲过的不再排练习')
  assert.ok(p.items.some((i) => i.pointId === 'ok' && i.action === 'practice'), '有题的照常练')
})
