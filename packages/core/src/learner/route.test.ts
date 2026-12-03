import assert from 'node:assert/strict'
import test from 'node:test'
import { deferLessonPoint, initMastery, onAttempt } from './mastery.ts'
import { type PlanCourse, type PlanInput, type PlanLesson, planDay, studySchedule } from './plan.ts'

process.env.TZ = 'Asia/Shanghai'

test('明天考试还有大量课没学，三门六周后考试的课让出今天的三小时', () => {
  const courses: PlanCourse[] = ['近', '远甲', '远乙', '远丙'].map((id, i) => ({
    id, examAt: i ? '2027-01-15' : '2026-12-05',
    lessons: Array.from({ length: 8 }, (_, j) => ({ id: String(j), minutes: 35, pointIds: [String(j)], prereqs: [] })),
  }))
  const states = courses.flatMap((c, i) => c.lessons!.map(l => initMastery({
    pointId: l.id, courseId: c.id, examAt: c.examAt!, base: 'zero', w: i ? 24 : 6,
  })))
  const p = planDay({ date: '2026-12-04', budgetMin: 180, courses, states })
  const lessons = p.items.filter(i => i.courseId === '近' && i.lessonId)
  assert.ok(lessons.length >= 4, `近考课程只排到 ${lessons.length} 节新课`)
  assert.ok(p.items.filter(i => i.courseId === '近').reduce((n, i) => n + i.minutes, 0) >= 140)
})

const date = '2026-12-04'
const examAt = '2026-12-05'
const lesson = (id: string, prereqs: string[] = [], minutes = 20): PlanLesson => ({
  id, prereqs, minutes, pointIds: [id],
})
function graph(lessons: PlanLesson[], weights: number[], budgetMin: number, byPoint = false): PlanInput {
  return {
    date, budgetMin, courses: [{ id: '课', examAt, lessons, byPoint }],
    states: lessons.map((l, i) => initMastery({ courseId: '课', pointId: l.id, examAt, w: weights[i], base: byPoint ? 'some' : 'zero' })),
  }
}

test('零基础按闭包的分值与分钟选课，保留便宜的共享前置和后面的高分课', () => {
  const input = graph([lesson('长课', [], 50), lesson('独立'), lesson('根'), lesson('桥', ['根']), lesson('末', ['根', '桥'])], [28, 3, 1, 1, 58], 60)
  const { today, routes } = studySchedule(input)
  assert.deepEqual(today.items.map(i => i.lessonId), ['根', '桥', '末'])
  assert.deepEqual(today.dropped.map(d => d.pointId).sort(), ['独立', '长课'].sort())
  const route = routes.get('课')!
  assert.deepEqual(route.lessons[0].dependents, ['桥', '末'])
  assert.equal(route.account?.selectedScore, 60)
  assert.equal(route.account?.heldScore, 31)
  const held = new Set(route.lessons.filter(l => l.placement === 'held').map(l => l.id))
  for (const l of input.courses[0].lessons!) if (!held.has(l.id)) assert.ok(l.prereqs!.every(id => !held.has(id)))
})

test('共享前置的多条支路可合算，菱形的基础只占一次时间和卷面分', () => {
  const input = graph([lesson('独立'), lesson('基础'), lesson('甲', ['基础']), lesson('乙', ['基础'])], [8, 0, 15, 15], 60)
  const { today, routes } = studySchedule(input)
  assert.deepEqual(today.items.map(i => i.lessonId), ['基础', '甲', '乙'])
  assert.equal(routes.get('课')!.account!.selectedScore, 30)
  assert.equal(routes.get('课')!.account!.heldScore, 8)
})

test('时间装不下共享前置的全部支路，仍可一起选回其中两个高分目标', () => {
  const input = graph([lesson('独立'), lesson('基础'), lesson('小', ['基础']), lesson('甲', ['基础']), lesson('乙', ['基础'])],
    [7, 0, 1, 11, 11], 60)
  const route = studySchedule(input).routes.get('课')!
  assert.deepEqual(route.lessons.filter(l => l.placement === 'scheduled').map(l => l.id), ['基础', '甲', '乙'])
  assert.equal(route.account?.selectedScore, 22)
})

test('同一考点在两节课出现只算一次收益，有往年卷的零分考点保留零分', () => {
  const input = graph([lesson('根'), lesson('重复', ['根']), lesson('独立'), lesson('无卷面分')], [16, 16, 12, 50], 40)
  input.courses[0].lessons![1].pointIds = ['根']
  input.courses[0].paperScores = { 根: 16, 独立: 12, 无卷面分: 0 }
  const route = studySchedule(input).routes.get('课')!
  assert.deepEqual(route.lessons.filter(l => l.placement === 'scheduled').map(l => l.id), ['根', '独立'])
  assert.equal(route.account!.selectedScore, 28)
  assert.equal(route.account!.heldScore, 0)
})

test('非零基础只选中一节课的部分考点时，行内与全课的取舍分一致', () => {
  const input = graph([lesson('甲'), lesson('乙')], [24, 6], 28, true)
  input.courses[0].lessons = [{ ...lesson('综合'), pointIds: ['乙', '甲'] }]
  const route = studySchedule(input).routes.get('课')!
  const [row] = route.lessons
  assert.equal(row.placement, 'partial')
  assert.equal(row.firstAction?.pointId, '甲')
  assert.equal(row.score, 30)
  assert.equal(row.heldScore, 6)
  assert.equal(route.account!.selectedScore, 24)
  assert.equal(route.account!.heldScore, 6)
})

test('点要学会把这节和它缺少的前置一起拉回，取消后恢复；预算实在放不下仍明确标记', () => {
  const input = graph([lesson('高'), lesson('次'), lesson('基础'), lesson('想学', ['基础'])], [18, 12, 1, 1], 40)
  const run = () => studySchedule(input).routes.get('课')!
  const selected = () => run().lessons.filter(l => l.placement === 'scheduled').map(l => l.id)
  assert.deepEqual(selected(), ['高', '次'])
  input.courses[0].lessons![3].wanted = true
  assert.deepEqual(selected(), ['基础', '想学'])
  assert.equal(run().lessons.find(l => l.id === '想学')!.wanted, true)
  input.budgetMin = 0
  assert.equal(run().lessons.find(l => l.id === '想学')!.placement, 'held')
  input.budgetMin = 40
  input.courses[0].lessons![3].wanted = false
  assert.deepEqual(selected(), ['高', '次'])
})

test('非零基础从课程推导考点前置，先试基础题，答错再讲，答对跳过讲解', () => {
  const input = graph([lesson('可放'), lesson('基础'), lesson('高分', ['基础'])], [2, 1, 50], 55, true)
  const first = () => planDay(input).items.filter(i => i.unitId !== undefined).map(i => [i.pointId, i.action])
  assert.deepEqual(first(), [['基础', 'pretest'], ['高分', 'teach']])
  const initial = input.states[1]
  for (const correct of [false, true]) {
    const when = new Date(date + 'T07:00:00+08:00')
    input.states[1] = onAttempt(initial, { id: '试', pointId: '基础', questionId: '题', at: when.toISOString(),
      correct, confidence: 'sure', hints: 0, seconds: 60, novel: true, grader: 'exact' }, when).state
    assert.deepEqual(first()[0], correct ? ['高分', 'teach'] : ['基础', 'teach'])
  }
})

test('非零基础同一前置课的多个考点都先试，依赖经无考点的基础课传递', () => {
  const input = graph([lesson('甲'), lesson('乙'), lesson('桥', ['甲']), lesson('大题', ['桥'])], [1, 2, 0, 40], 180, true)
  const ls = input.courses[0].lessons!
  ls[0].pointIds = ['甲', '乙']
  ls.splice(1, 1)
  ls[1].pointIds = []
  ls[1].probePoint = '乙'
  const tasks = planDay(input).items.filter(i => i.unitId !== undefined)
  assert.equal(tasks.filter(i => i.action === 'pretest').length, 2)
  const last = tasks.findIndex(i => i.pointId === '大题')
  assert.ok(last > tasks.findIndex(i => i.pointId === '甲') && last > tasks.findIndex(i => i.pointId === '乙'))
})

test('没有考试日期只给拓扑顺序，不编造时间账、先放或复测日期', () => {
  const input = graph([lesson('前'), lesson('后', ['前']), lesson('独立')], [1, 30, 2], 0)
  input.courses[0].examAt = null
  const route = studySchedule(input).routes.get('课')!
  assert.equal(route.examDate, null)
  assert.equal(route.today, null)
  assert.equal(route.account, null)
  assert.deepEqual(route.days, [])
  assert.deepEqual(route.lessons.map(l => l.id), ['前', '后', '独立'])
  assert.ok(route.lessons.every(l => l.date === null && l.placement === 'ordered'))
})

test('课程表过期待重排时，独立考点和已编入课程表的任务共用当天的时间线', () => {
  const input = graph([lesson('课内'), lesson('新考点')], [5, 90], 100)
  input.courses[0].lessons!.pop()
  for (const byPoint of [false, true]) {
    input.courses[0].byPoint = byPoint
    const { today, routes } = studySchedule(input)
    const point = today.items.find(i => i.pointId === '新考点')!
    assert.equal(point.action, 'teach')
    assert.ok(routes.get('课')!.days[0].items.some(i => i.pointId === point.pointId && !i.lessonId && i.start === point.start))
  }
})

test('没过关和暂缓的课保持未完成，暂缓从次日复测，考前只做题', () => {
  for (const gate of ['unpassed', 'deferred'] as const) {
    const input = graph([{ ...lesson('基础'), status: 'doing', gate, retestPoints: ['基础'], remainingTeachMin: 0 }, lesson('后', ['基础'])], [2, 25], 60)
    if (gate === 'deferred') input.states[0] = deferLessonPoint(input.states[0], new Date(date + 'T08:00:00+08:00'), 0)
    const { routes } = studySchedule(input)
    const r = routes.get('课')!
    const l = r.lessons.find(x => x.id === '基础')!
    assert.equal(l.status, 'doing')
    assert.equal(l.gate, gate)
    assert.notEqual(l.placement, 'done')
    const first = r.days[0]
    assert.equal(first.date, gate === 'deferred' ? examAt : date)
    assert.equal(first.items[0].action, 'practice')
    assert.equal(first.items[0].lessonId, '基础')
    assert.ok(r.days.find(d => d.date === examAt)?.items.every(i => i.action === 'practice' || i.action === 'review'))
  }
})

test('已学完的旧课只复测，跳过和取消跳过仍有效，跨日时间线和当日任务对得上', () => {
  const input = graph([{ ...lesson('旧'), status: 'done' }, { ...lesson('跳'), status: 'skip' }, lesson('下一节', ['旧', '跳'])], [9, 4, 20], 80)
  const { today, days, routes } = studySchedule(input)
  const route = routes.get('课')!
  assert.deepEqual(days[0].courses[0].lessonIds, ['下一节'])
  assert.equal(route.lessons.find(l => l.id === '旧')!.placement, 'done')
  assert.ok(today.items.some(i => i.pointId === '旧' && i.action === 'practice'))
  assert.ok(today.items.every(i => i.pointId !== '跳'))
  assert.deepEqual(route.days[0].items.map(i => [i.pointId, i.start, i.action]), today.items.map(i => [i.pointId, i.start, i.action]))
  input.courses[0].lessons![1].status = 'todo'
  assert.deepEqual(studySchedule(input).days[0].courses[0].lessonIds, ['跳', '下一节'])
})

test('长课的估时、课间休息、课号和跨零点考前禁讲互相对得上', () => {
  const input = graph([lesson('长', [], 56)], [20], 60)
  const { today, days, routes } = studySchedule(input)
  const parts = today.items.filter(i => i.lessonId === '长')
  assert.deepEqual(parts.map(i => [i.minutes, i.start]), [[50, '08:00'], [6, '09:00']])
  assert.deepEqual(days[0].courses[0].lessonIds, ['长'])
  assert.equal(routes.get('课')!.account!.neededMin, 56)
  const overnight = planDay({ ...input, startTime: '23:10', bedtime: '02:00' })
  assert.ok(overnight.items.every(i => i.action !== 'teach'))
})
