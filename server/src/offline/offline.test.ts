import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { math } from '@exam/core'
import type { ExamPoint, Question } from '@exam/core'
import { syncMastery } from '../analysis.ts'
import { run } from '../db.ts'
import { insertFact, insertLessonQuestion } from '../lessons/store.ts'
import { insertGen } from '../qgen/store.ts'
import { addOverride, getMeta, getState, insertAssignment, insertPoint, listCourseAttempts, savePaper, setMeta } from '../repo.ts'
import { solutionKey } from '../solutions.ts'
import { readMarks, writeSelfTest } from '../sheets/store.ts'
import { setup } from '../test-helpers.ts'
import { type OfflinePack, type Score, MAX_CODE, decodeReport, encodeReport, reportParts, selectedProof } from './format.ts'
import { gradeVariant } from './grading.ts'
import { makePack } from './pack.ts'

const at = '2026-12-02T01:00:00.000Z'
const now = Date.parse(at)

async function fixture(t: TestContext) {
  const s = await setup({ now: () => new Date(now), llm: null })
  t.after(s.cleanup)
  const ctx = s.handle.ctx
  const { db } = ctx
  const course = await s.client.createCourse('自编练习', { base: 'reviewed', examAt: '2026-12-10' })
  const question: Question = {
    id: 'original', paperId: 'paper', section: '练习', no: 1, score: 4, displayType: '填空题',
    stimulus: 'none', response: 'blank', stem: '写出 $2+3$ 的值。', srcBlockIds: ['资料内部标记'],
    grading: { strategy: 'self', points: [{ text: '从二开始再数三个。', weight: 1 }] },
    answer: { content: '$5$', source: 'teacher', confidence: 1 },
  }
  const second = { ...question, id: 'term', stem: '读出「</script>」两端的符号。', answer: undefined }
  const third = { ...second, id: 'open', stem: '比较两种记号。' }
  savePaper(db, course.id, { id: 'paper', sourceId: 'source', kind: 'final', header: {}, questions: [question, second, third], scoreCheck: { expected: null, actual: 12, ok: true } }, at)
  for (const [id, name, qids] of [['p1', '行列式', ['original']], ['p2', '记号', ['term', 'open']]] as const) {
    const p: ExamPoint = { id, name, origin: 'pack', tier: 'must', aliases: [], questionIds: [], slideRefs: [],
      stats: { papersHit: 1, papersTotal: 1, totalScore: 4, avgScorePerPaper: 4, responseTypes: ['blank'] } }
    insertPoint(db, course.id, p, at)
    for (const qid of qids) insertAssignment(db, course.id, qid, id)
  }
  addOverride(db, course.id, { op: 'set_tier', pointId: 'p2', tier: 'low' }, at)
  setMeta(db, solutionKey(course.id, 'term'), JSON.stringify({ v: 1, questionId: 'term', text: '左端是小于号，右端是大于号。', model: '内部模型名称' }))
  writeSelfTest(db, course.id, { v: 1, pointsHash: '', promptVersion: '', model: '', costYuan: 0, createdAt: at,
    groups: [{ pointId: 'p1', q: '交换两行会怎样？', a: '行列式变号。' }] })
  syncMastery(db, course.id, at)
  const path = '/api/courses/' + course.id + '/offline'
  return { ...s, ctx, course, path, all: () => makePack(ctx, course, 'all'),
    post: (code: string) => s.client.post(path + '/import', { code }) }
}

function score(pack: OfflinePack, questionId: string, extra: Partial<Score> = {}): Score {
  const q = pack.items.find(item => item.questionId === questionId)!
  const row: Score = { questionId, pointId: q.pointId, seal: '', at: now, seconds: 8, confidence: 'sure', input: '5', correct: true, ...extra }
  row.seal = selectedProof(q, row.correct, row.confidence, row.cause)
  return row
}
function code(p: OfflinePack, rows: Score[]) {
  return encodeReport({ id: p.id, courseId: p.courseId, issuedAt: p.issuedAt, rows })
}
const parsePack = (html: string) => JSON.parse(/<script type="application\/json" id="pack">(.*?)<\/script>/s.exec(html)![1]) as OfflinePack

test('完整离线文件含字体和脚本，只带练习字段，题干无法结束数据标签', async t => {
  const s = await fixture(t)
  const res = await s.client.post(s.path + '/export', { scope: 'all' })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-disposition')!, /attachment.*\.html/)
  const html = await res.text()
  const pack = parsePack(html)
  assert.ok(Buffer.byteLength(html) < 3_000_000)
  assert.equal(html.match(/data:font\/woff2;base64,/g)?.length, 20)
  assert.match(html, /connect-src 'none'/)
  const script = /<\/script><script>([\s\S]+)<\/script><\/body>/.exec(html)![1]
  const hash = createHash('sha256').update(script).digest('base64')
  assert.ok(html.includes("script-src 'sha256-" + hash + "'"))
  for (const secret of [s.ctx.token, getMeta(s.ctx.db, 'offline:signing:v1')!, '资料内部标记', '内部模型名称']) assert.ok(!html.includes(secret))
  assert.ok(!html.includes('读出「</script>'))
  assert.match(pack.items.find(q => q.questionId === 'term')!.stem, /<\/script>/)
  assert.equal(pack.items.find(q => q.questionId === 'open')!.proofs, '')
  assert.equal(pack.items.find(q => q.questionId === 'original')!.steps?.length, 1)
  assert.equal(pack.items.find(q => q.questionId === 'term')!.model, true)
  assert.ok(pack.items.some(q => q.spec && q.kind === '换数题'))
  assert.ok(pack.items.some(q => q.kind === '自测单'))
})

test('必考范围按修正后分层，错题只带待复测原题和原种子，不夹带历史作答', async t => {
  const s = await fixture(t)
  const must = makePack(s.ctx, s.course, 'must')
  assert.deepEqual([...new Set(must.items.map(i => i.pointId))], ['p1'])
  assert.throws(() => makePack(s.ctx, s.course, 'mistakes'), /没有待复测/)
  const variant = must.items.find(i => i.spec)!
  const oldInput = '这是当时写的草稿'
  for (const [questionId, pointId, correct] of [[variant.questionId, 'p1', false], ['term', 'p2', false], ['term', 'p2', true], ['original', 'p1', false]] as const) {
    await s.client.json('POST', '/api/courses/' + s.course.id + '/attempts', 201, { json: { questionId, pointId, correct, confidence: 'guess', seconds: 9, input: oldInput } })
  }
  const mistakes = makePack(s.ctx, s.course, 'mistakes')
  assert.deepEqual(mistakes.items.map(q => q.questionId).sort(), [variant.questionId, 'original'].sort())
  assert.deepEqual(mistakes.items.find(q => q.spec)?.spec, variant.spec)
  assert.ok(!JSON.stringify(mistakes).includes(oldInput))
  assert.ok(s.all().items.some(q => q.questionId === variant.questionId))
  assert.ok(makePack(s.ctx, s.course, 'must').items.some(q => q.questionId === variant.questionId))
})

test('课堂和模拟错题仅导出题面与参考解答，个人记忆和课堂会话留在电脑', async t => {
  const s = await fixture(t)
  const { db } = s.ctx
  const co = s.course.id
  insertFact(db, co, { kind: 'note', text: '个人笔记占位', source: 'student', lessonId: null, pointIds: ['p1'] }, at)
  const lesson = insertLessonQuestion(db, co, { pointId: 'p1', lessonId: '课堂标记', sessionId: '会话标记', stem: '主对角线是什么？', reference: '从左上角到右下角。' }, at)
  insertGen(db, co, { v: 1, id: 'gen:demo', pointId: 'p2', response: 'choice_multi', score: 1, stem: '哪些是四边形？',
    options: ['正方形', '圆', '梯形'], answer: 'AC', solution: '正方形和梯形都有四条边。' }, { promptVersion: '命题标记', costYuan: 0, at })
  for (const [questionId, pointId] of [[lesson.id, 'p1'], ['gen:demo', 'p2']]) {
    await s.client.json('POST', '/api/courses/' + co + '/attempts', 201, { json: { pointId, questionId, correct: false, confidence: 'guess', seconds: 6, input: '私人草稿占位' } })
  }
  const pack = makePack(s.ctx, s.course, 'mistakes')
  assert.deepEqual(pack.items.map(q => q.kind).sort(), ['模拟题', '课堂题'].sort())
  assert.ok(pack.items.every(q => q.model && q.answer && q.proofs))
  assert.equal(pack.items.find(q => q.questionId === 'gen:demo')?.multiple, true)
  const data = JSON.stringify(pack)
  for (const marker of ['个人笔记占位', '课堂标记', '会话标记', '命题标记', '私人草稿占位']) assert.ok(!data.includes(marker))
  assert.deepEqual(await (await s.post(code(pack, pack.items.map(q => score(pack, q.questionId))))).json(), { added: 2, duplicates: 0 })
})

test('当天范围与桌面跨课程计划的可刷考点一致，预算为零有空状态', async t => {
  const s = await fixture(t)
  const plan = await s.client.json('GET', '/api/plan?budgetMin=90', 200)
  const points = new Set(plan.plan.items.filter((i: { action: string }) => ['pretest', 'practice', 'review', 'interleave', 'mock'].includes(i.action)).map((i: { pointId: string }) => i.pointId))
  assert.ok(points.size > 0)
  const res = await s.client.post(s.path + '/export', { scope: 'today', plan: { budgetMin: 90 } })
  assert.equal(res.status, 200)
  assert.deepEqual(new Set(parsePack(await res.text()).items.map(q => q.pointId)), points)
  assert.equal((await s.client.post(s.path + '/export', { scope: 'today', plan: { budgetMin: 0 } })).status, 422)
})

test('手机程序核对分数、矩阵、概率和求导，能区分写法不明与算错', () => {
  assert.ok(gradeVariant({ type: 'scalar', value: '1/2' }, '０.５').ok)
  assert.ok(!gradeVariant({ type: 'scalar', value: '1/2' }, '1/3').ok)
  assert.ok(gradeVariant({ type: 'scalar', value: '1/2' }, '猫').unreadable)
  assert.ok(gradeVariant({ type: 'matrix', rows: [['1', '3/2'], ['0', '1']] }, '1,1.5\n0,1').ok)
  const prob = math.exampleSteps('classical_probability', 87)
  assert.ok(gradeVariant(prob.answer, prob.answerContent).ok)
  assert.ok(gradeVariant({ type: 'text', value: '导数：$2x$' }, 'x+x').ok)
})

test('乱序和重叠成绩按作答时间写入，相同成绩并行重导只算一次；保留把握、错因和自测标记', async t => {
  const s = await fixture(t)
  const pack = s.all()
  const a = score(pack, 'original', { at: now - 2000, correct: false, cause: 'calc_slip' })
  const b = score(pack, 'term', { at: now - 1000 })
  const c = score(pack, 'sheet:p1')
  const first = code(pack, [b, a])
  const responses = await Promise.all([s.post(first), s.post(first)])
  const counts = await Promise.all(responses.map(res => res.json()))
  assert.deepEqual(counts.map(r => r.added).sort(), [0, 2])
  const before = getState(s.ctx.db, s.course.id, 'p1')
  assert.deepEqual(await (await s.post(first)).json(), { added: 0, duplicates: 2 })
  assert.deepEqual(getState(s.ctx.db, s.course.id, 'p1'), before)
  assert.deepEqual(await (await s.post(code(pack, [c, a, b]))).json(), { added: 1, duplicates: 2 })
  const attempts = listCourseAttempts(s.ctx.db, s.course.id)
  assert.deepEqual(attempts.map(i => i.questionId), ['original', 'term', 'sheet:p1'])
  assert.equal(attempts[0].cause, 'calc_slip')
  assert.equal(attempts[0].confidence, 'sure')
  assert.equal(attempts[0].input, '5')
  assert.equal(getState(s.ctx.db, s.course.id, 'p1')?.touchesToday, 2)
  assert.equal(makePack(s.ctx, s.course, 'mistakes').items[0].questionId, 'original')
  assert.equal(readMarks(s.ctx.db, s.course.id).p1.mark, 'know')
})

test('即使重新算文字校验，改题目、改种子、改包或把换数题假报为答对都被拒绝，整批回滚', async t => {
  const s = await fixture(t)
  const pack = s.all()
  const q = pack.items.find(i => i.spec)!
  const good = score(pack, 'original')
  const bad = score(pack, q.questionId, { correct: true, input: '9999999' })
  for (const changed of [bad, { ...good, correct: false }, { ...good, confidence: 'guess' as const }, { ...good, pointId: 'p2' }, { ...good, questionId: 'term' }, { ...bad, questionId: 'variant:determinant:75' }]) {
    assert.equal((await s.post(code(pack, [good, changed]))).status, 400)
  }
  const wrong = score(pack, 'original', { correct: false, cause: 'calc_slip' })
  assert.equal((await s.post(code(pack, [{ ...wrong, cause: 'step_missing' }]))).status, 400)
  assert.equal((await s.post(code(s.all(), [good]))).status, 400)
  assert.deepEqual(listCourseAttempts(s.ctx.db, s.course.id), [])
  const valid = score(pack, q.questionId, { input: q.spec!.type === 'scalar' ? q.spec!.value : '' })
  assert.deepEqual(await (await s.post(code(pack, [valid]))).json(), { added: 1, duplicates: 0 })
  assert.equal(listCourseAttempts(s.ctx.db, s.course.id)[0].grader, 'cas')
})

test('导入拒绝缺字、超长、格式错误、超前时间、不同课程和未知签发电脑', async t => {
  const s = await fixture(t)
  const pack = s.all()
  const row = score(pack, 'original')
  const ok = code(pack, [row])
  assert.equal((await s.post(ok.slice(0, -1))).status, 400)
  assert.equal((await s.post('a'.repeat(MAX_CODE + 1))).status, 413)
  for (const changed of [{ ...row, at: now + 3600_000 }, { ...row, at: now - 3600_000 }, { ...row, input: '字'.repeat(2001) }, { ...row, confidence: '???' }, { ...row, injected: true }]) {
    assert.equal((await s.post(code(pack, [changed as Score]))).status, 400)
  }
  const other = await s.client.createCourse()
  assert.equal((await s.client.post('/api/courses/' + other.id + '/offline/import', { code: ok })).status, 409)
  assert.equal((await s.client.post('/api/courses/missing/offline/import', { code: ok })).status, 404)
  run(s.ctx.db, 'DELETE FROM meta WHERE key = ?', 'offline:signing:v1')
  assert.equal((await s.post(ok)).status, 409)
  assert.equal(listCourseAttempts(s.ctx.db, s.course.id).length, 0)
})

test('已删的原题拒绝导入，前一道及其掌握度一起回滚', async t => {
  const s = await fixture(t)
  const pack = s.all()
  const before = getState(s.ctx.db, s.course.id, 'p1')
  run(s.ctx.db, 'DELETE FROM questions WHERE course_id = ? AND id = ?', s.course.id, 'term')
  assert.equal((await s.post(code(pack, [score(pack, 'original'), score(pack, 'term')]))).status, 409)
  assert.equal(listCourseAttempts(s.ctx.db, s.course.id).length, 0)
  assert.deepEqual(getState(s.ctx.db, s.course.id, 'p1'), before)
})

test('换数题考点已删除或自测组已移除时，签过的题也不能入库', async t => {
  const s = await fixture(t)
  const pack = s.all()
  const sheet = score(pack, 'sheet:p1')
  run(s.ctx.db, 'DELETE FROM meta WHERE key = ?', 'sheets:selftest:' + s.course.id)
  assert.equal((await s.post(code(pack, [sheet]))).status, 409)
  const variant = pack.items.find(q => q.spec)!
  run(s.ctx.db, 'DELETE FROM points WHERE course_id = ? AND id = ?', s.course.id, variant.pointId)
  assert.equal((await s.post(code(pack, [score(pack, variant.questionId, { correct: false, input: '' })]))).status, 409)
  assert.equal(listCourseAttempts(s.ctx.db, s.course.id).length, 0)
})

test('全部保留未归类题面和现成答案，待补或待归类的题排在最后', async t => {
  const s = await fixture(t)
  await s.client.json('POST', '/api/courses/' + s.course.id + '/attempts', 201, {
    json: { pointId: 'p1', questionId: 'original', correct: false, confidence: 'guess', seconds: 6 },
  })
  run(s.ctx.db, 'DELETE FROM assignments WHERE course_id = ? AND question_id = ?', s.course.id, 'original')
  const pack = s.all()
  const q = pack.items.find(q => q.questionId === 'original')!
  assert.equal(q.pointId, '')
  assert.equal(q.answer, '$5$')
  assert.equal(q.proofs, '')
  assert.equal(makePack(s.ctx, s.course, 'mistakes').items.find(q => q.questionId === 'original')?.proofs, '')
  const last = pack.items.findIndex(q => !q.proofs)
  assert.ok(last > 0 && pack.items.slice(last).every(q => !q.proofs))
})

test('补交较早的作答保留原时间，掌握度时钟不会倒退；挪题后计入当前考点', async t => {
  const s = await fixture(t)
  const pack = s.all()
  addOverride(s.ctx.db, s.course.id, { op: 'move_question', questionId: 'original', toPointId: 'p2' }, at)
  await s.client.json('POST', '/api/courses/' + s.course.id + '/attempts', 201, { json: { questionId: 'term', pointId: 'p2', correct: true, confidence: 'sure', seconds: 12 } })
  const old = score(pack, 'original', { at: now - 5000, correct: false })
  assert.equal((await s.post(code(pack, [old]))).status, 200)
  assert.equal(getState(s.ctx.db, s.course.id, 'p2')?.lastReview, at)
  const first = listCourseAttempts(s.ctx.db, s.course.id)[0]
  assert.equal(first.at, new Date(old.at).toISOString())
  assert.equal(first.pointId, 'p2')
})

test('成绩文字按长度和条数自动分段，中文、换行和最长答案往返保真', async t => {
  const s = await fixture(t)
  const pack = s.all()
  const scores = Array.from({ length: 75 }, (_, i) => score(pack, 'original', { input: i % 3 ? '分数\n三分之一' : '\u0000'.repeat(2000) }))
  const parts = reportParts(pack, scores)
  assert.ok(parts.length > 1 && parts.every(text => text.length <= MAX_CODE))
  assert.deepEqual(parts.flatMap(text => (decodeReport(text) as { rows: Score[] }).rows), scores)
})

test('导出和导入沿用电脑登录和来源检查，范围与阅读器文件名经过校验', async t => {
  const s = await fixture(t)
  assert.equal((await s.client.post(s.path + '/export', { scope: 'all' }, { noCookie: true })).status, 401)
  assert.equal((await s.client.post(s.path + '/import', { code: '' }, { origin: null })).status, 403)
  for (const body of [{}, { scope: 'week' }, { scope: 'all', asset: '../app.js' }, { scope: 'today', plan: { courseId: 'other' } }]) {
    assert.equal((await s.client.post(s.path + '/export', body)).status, 400)
  }
})
