import assert from 'node:assert/strict'
import test from 'node:test'
import { examStage, examWindow } from './exam-eve.ts'
import { initMastery, onAttempt } from './mastery.ts'
import { planDay, studySchedule, type PlanCourse } from './plan.ts'

process.env.TZ = 'Asia/Shanghai'
const stage = (examAt: string | null, now: string) => examStage(examAt, new Date(now))

test('只填日期：本地前一天零点进入，当天 23:59 仍可复习，次日零点退出', () => {
  const exam = '2027-01-01'
  assert.equal(stage(exam, '2026-12-30T15:59:59.999Z').phase, 'regular')
  assert.equal(stage(exam, '2026-12-30T16:00Z').label, '明天考')
  assert.equal(stage(exam, '2026-12-31T16:00Z').label, '今天考')
  assert.equal(stage(exam, '2027-01-01T23:59:59.999+08:00').phase, 'eve')
  assert.equal(stage(exam, '2027-01-01T16:00Z').phase, 'over')
  assert.equal(stage(null, '2027-01-01T10:00').phase, 'regular')
  assert.equal(examWindow('2027-02-30'), null)
})

test('有时刻：满 24 小时进入，跨午夜换标题，开考的那一刻就退出', () => {
  for (const exam of ['2027-01-01T13:00', '2027-01-01T05:00:00Z', '2026-12-31T23:00:00-06:00']) {
    assert.equal(stage(exam, '2026-12-31T12:59:59.999').phase, 'regular')
    assert.equal(stage(exam, '2026-12-31T13:00').label, '明天考')
    const five = stage(exam, '2027-01-01T08:00')
    assert.equal(five.label, '还有 5 小时')
    assert.equal(five.nextAt, new Date('2027-01-01T09:00').getTime())
    assert.equal(stage(exam, '2027-01-01T12:59:59').label, '还有 1 分钟')
    assert.equal(stage(exam, '2027-01-01T13:00').phase, 'over')
  }
})

test('切换夏令时的周末：日历前一天和实际 24 小时分别计算', () => {
  process.env.TZ = 'America/New_York'
  try {
    assert.equal(stage('2027-03-14', '2027-03-13T00:00').label, '明天考')
    assert.equal(stage('2027-03-14', '2027-03-14T23:45').label, '今天考')
    assert.equal(stage('2027-03-14T12:00', '2027-03-13T10:59:59').phase, 'regular')
    assert.equal(stage('2027-03-14T12:00', '2027-03-13T11:00').phase, 'eve')
  } finally { process.env.TZ = 'Asia/Shanghai' }
})

test('考前一天复测和速览占真实预算，其他课程和只求及格仍独立安排', () => {
  const near: PlanCourse = { id: '近', examAt: '2026-12-05', mustCount: 4, passOnly: true,
    lessons: [{ id: '新课', pointIds: ['新'], minutes: 35 }] }
  const far: PlanCourse = { id: '远', examAt: '2027-01-05', mustCount: 2 }
  const state = (pointId: string, course: PlanCourse) => initMastery({ courseId: course.id, pointId, w: 15, base: 'zero', examAt: course.examAt! })
  const at = new Date('2026-11-30T12:00')
  const old = onAttempt(state('错', near), { id: 'a', pointId: '错', questionId: 'q', at: at.toISOString(), correct: false,
    confidence: 'sure', hints: 0, seconds: 60, novel: true, grader: 'cas' }, at).state
  const input = { date: '2026-12-04', budgetMin: 100, courses: [near, far], states: [state('新', near), old, state('新', far)] }
  const p = studySchedule(input).today
  assert.ok(p.items.some(i => i.courseId === '远' && i.action === 'teach'))
  const items = p.items.filter(i => i.courseId === '近')
  assert.ok(items.some(i => i.pointId === '错' && i.action === 'practice'))
  assert.deepEqual(items.filter(i => i.action === 'first_steps').map(i => [i.minutes, i.gain]), [[4, 0]])
  assert.ok(items.every(i => !i.lessonId && ['review', 'practice', 'first_steps'].includes(i.action)))
  assert.ok(p.items.reduce((sum, i) => sum + i.minutes, 0) <= input.budgetMin)
  assert.deepEqual(planDay({ ...input, date: '2026-12-06', courses: [near] }).items, [])
})

test('当天只填日期下午仍能速览；有具体时刻不能把新课排进最后 24 小时', () => {
  const course: PlanCourse = { id: '课', examAt: '2027-01-01', mustCount: 8, lessons: [{ id: '课一', pointIds: ['点'], minutes: 35 }] }
  const states = [initMastery({ courseId: course.id, pointId: '点', w: 15, base: 'zero', examAt: course.examAt! })]
  const plan = (date: string, startTime: string) => planDay({ date, startTime, budgetMin: 45, courses: [course], states }).items
  assert.deepEqual(plan('2027-01-01', '15:00').map(i => [i.action, i.minutes]), [['first_steps', 8]])
  course.examAt = '2027-01-01T14:00'
  assert.ok(plan('2026-12-31', '12:00').some(i => i.lessonId === '课一'))
  assert.ok(plan('2026-12-31', '13:45').every(i => i.action !== 'teach'))
  assert.equal(plan('2026-12-31', '14:00')[0]?.action, 'first_steps')
  assert.deepEqual(plan('2027-01-01', '13:31'), [])
  assert.deepEqual(plan('2027-01-01', '14:00'), [])
  course.examAt = null
  assert.ok(plan('2027-01-01', '15:00').some(i => i.action === 'teach'))
})
