import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { llm, math, type Paper, type Question } from '@exam/core'
import { seedExam } from '../../../eval/anchor-classrooms.ts'
import { effectiveView } from '../analysis.ts'
import { getState, insertAssignment, listCourseAttempts, savePaper, setSourceRole } from '../repo.ts'
import { FakeLlm, setup } from '../test-helpers.ts'
import { anchorLeak, selectAnchor, uploadedPapers } from './anchor.ts'
import { finishSession, openSession, prepareTurn, runTurn, sessionPayload, type SessionState, type TurnBody } from './session.ts'
import { getPlan, getSession, savePlan, updateSession } from './store.ts'

class Teacher extends FakeLlm {
  replies: string[] = []
  messages: string[] = []
  reviews = 0
  async chatStream(req: llm.ChatStreamRequest): Promise<llm.ChatStreamResult> {
    this.messages.push(req.messages.at(-1)!.content)
    const text = this.replies.shift() ?? '先把条件写清楚。\n@@META {}'
    req.onDelta?.(text)
    return { text, costYuan: 0, cached: false, finishReason: 'stop', firstTokenMs: 1, ms: 1, usage: { model: 'fake', promptTokens: 1, completionTokens: 1 } }
  }
  override async chatJson<T>(req: llm.ChatJsonRequest<T>) {
    if (req.step === 'mock_grade') {
      this.reviews++
      const student = String(req.user).match(/<学生答案[^>]*>\s*([\s\S]*?)\s*<\/学生答案>/)?.[1] ?? ''
      const evidence = student.includes('没选的那条路能得到的最好回报') ? '没选的那条路能得到的最好回报' : null
      return { data: req.validate({ points: [{ i: 1, got: evidence || student.includes('随口猜') ? 10 : 0,
        evidence: evidence ?? '这句话没有出现在这次作答里' }], comment: '' }), costYuan: 0, cached: false,
        usage: { model: 'fake', promptTokens: 1, completionTokens: 1 } }
    }
    if (req.step !== 'lesson_finish') return super.chatJson(req)
    return { data: req.validate({ summary: [{ seg: 's2', text: '算完再代回原式。' }], performance: '按本次作答记录安排复测。', facts: [], questions: [], answered: [] }),
      costYuan: 0, cached: false, usage: { model: 'fake', promptTokens: 1, completionTokens: 1 } }
  }
}

async function classroom(t: TestContext) {
  const teacher = new Teacher()
  const env = await setup({ llm: teacher })
  t.after(env.cleanup)
  const ctx = env.handle.ctx, db = ctx.db
  const { courseId, lessons, questions } = await seedExam(db)
  const lid = lessons[1].id
  const start = () => openSession(ctx, courseId, lid)
  const view = () => effectiveView(db, courseId)
  async function send(sid: string, body: TurnBody, events: { name: string; data: unknown }[] = []) {
    const prep = prepareTurn(ctx, sid, { ...body, submissionId: crypto.randomUUID() })
    prep.brief = true
    try {
      await runTurn(ctx, prep, async (name, data) => { events.push({ name, data }) }, new AbortController().signal)
    } finally { prep.release() }
    return sessionPayload(ctx, sid)
  }
  return { ctx, db, courseId, lid, view, start, send, teacher, questions }
}

test('只取已上传的往年卷与本课生效考点，不用模拟卷、未核对的识别或无依据的模型答案', async t => {
  const { db, courseId, view } = await classroom(t)
  const v = view(), p = v.examPapers[0], q = p.questions[1]
  const select = (paper: Paper, ids = ['p1']) => selectAnchor([paper], v, ids)
  assert.equal(select(p)?.questionId, q.id)
  assert.equal(select(p, ['missing']), undefined)
  assert.equal(select({ ...p, sourceRole: 'exercises' }), undefined)
  assert.equal(select({ ...p, kind: 'mock' }), undefined)
  for (const replacement of [{ ...q, unreviewed: true as const }, { ...q, parts: [q] }, { ...q, stimulus: 'figure' as const },
    { ...q, stem: q.stem.replace('A_{14}$', 'A_{14}+1$') }, { ...q, answer: { content: '42', confidence: 1, source: 'teacher' as const } },
    { ...q, stem: '同一句话必须如何论证？', answer: { content: '结论', confidence: 1, source: 'ai_consensus' as const } }]) {
    assert.equal(select({ ...p, questions: [replacement] }), undefined)
  }
  setSourceRole(db, courseId, p.sourceId, 'slides')
  assert.deepEqual(uploadedPapers(db, courseId, view()), [])
})

test('程序核算优先；同类候选按考频、分值、年份排序，重开优先沿用仍合格的原题', async t => {
  const { view } = await classroom(t)
  const v = view(), p = v.examPapers[0]
  const q = p.questions[0], alt = p.questions[1]
  const rank = (score: number, year: string, n = q): Paper => ({ ...p, year, questions: [{ ...n, score }] })
  v.points.find(pt => pt.id === 'p0')!.stats.papersHit = 3
  const papers = [rank(10, '2021'), rank(5, '2025'), rank(10, '2024'), rank(20, '2026', alt)]
  assert.equal(selectAnchor(papers, v, ['p0', 'p1'])?.source, '2024 期末卷 第 1 题 · 10 分')
  assert.equal(selectAnchor(papers, v, ['p0', 'p1'], alt.id)?.questionId, alt.id)
  const ref: Question = { ...q, response: 'blank', stem: '这个数值是____。', answer: { content: '先按条件代入。\n答案：$42$', source: 'teacher', confidence: 1 } }
  const selected = selectAnchor([{ ...p, questions: [ref] }], v, ['p0'])
  assert.deepEqual(selected?.answer, { type: 'scalar', value: '42' })
  assert.equal(selectAnchor([{ ...p, questions: [ref, alt] }], v, ['p0', 'p1'])?.questionId, alt.id)
  assert.equal(anchorLeak(selected!, '结果是四十二。'), '42')
})

test('会话公开层只发原题和出处；刷新和显式重开同一课保留原题', async t => {
  const a = await classroom(t)
  const p = (await a.start()).payload
  assert.deepEqual(p.anchor, { stem: a.questions[1].stem, source: '2023 期末卷 第 2 题 · 10 分' })
  assert.deepEqual((await a.start()).payload.anchor, p.anchor)
  const again = await openSession(a.ctx, a.courseId, a.lid, { restart: true })
  assert.notEqual(again.payload.session.id, p.session.id)
  assert.deepEqual(again.payload.anchor, p.anchor)
  assert.deepEqual(sessionPayload(a.ctx, p.session.id).anchor, p.anchor)
  assert.ok(!getSession<SessionState>(a.db, again.payload.session.id)!.state.excerpts.some(e => e.text.includes(a.questions[1].stem)))
})

test('课程只有讲义时仍可上完整一段，开场和题卡保持原样', async t => {
  const a = await classroom(t)
  setSourceRole(a.db, a.courseId, a.view().examPapers[0].sourceId, 'slides')
  const opening = (await a.start()).payload
  assert.ok(!('anchor' in opening))
  await a.send(opening.session.id, { action: 'start' })
  const end = await a.send(opening.session.id, { action: 'skip' })
  const card = end.turns.at(-1)!.checkCard!
  assert.ok(card && !card.anchor)
  assert.notEqual(card.stem, a.questions[1].stem)
})

test('纯讲解轮连泄最终值、中间值，整轮拦截，带值重写后才发送并落库', async t => {
  const a = await classroom(t)
  const plan = getPlan(a.db, a.courseId, a.lid)!
  plan.segments[0] = { ...plan.segments[0], kind: 'memorize', family: null }
  savePlan(a.db, a.courseId, a.lid, plan, 'pack', a.ctx.now().toISOString())
  const sid = (await a.start()).payload.session.id
  const anchor = getSession<SessionState>(a.db, sid)!.state.anchor!
  assert.ok(anchor.answer.type === 'scalar')
  const final = anchor.answer.value
  assert.ok(anchorLeak(anchor, '先用开场题的 4A11 + A13 - 3A14 来演示。'))
  assert.ok(anchorLeak(anchor, '开场题应换第一行。'))
  const middle = anchor.facts.find(f => f.name === 'A_{11}')!.value
  a.teacher.replies = ['原题答案是 ' + final + '。\n@@META {}',
    '先看一个小例子。\n@@META ' + JSON.stringify({ remember: { kind: 'note', text: '中间结果为 ' + middle + '。' } }), '看行下标，先找位置。\n@@META {}']
  const events: { name: string; data: unknown }[] = []
  const result = await a.send(sid, { action: 'start' }, events)
  assert.equal(a.teacher.messages.length, 3)
  assert.ok(a.teacher.messages[1].includes('避开「' + final + '」'))
  assert.ok(a.teacher.messages[2].includes('避开「' + middle + '」'))
  assert.equal(result.turns.length, 2)
  assert.equal(events.filter(e => e.name === 'student').length, 1)
  assert.doesNotMatch(JSON.stringify(events), /原题答案是|中间结果为/)
  assert.match(result.turns.at(-1)!.text, /看行下标/)
})

test('开场原题按实际卷面判分，等价写法可过关；错题暂缓保存为待补', async t => {
  const a = await classroom(t)
  const sid = (await a.start()).payload.session.id
  await a.send(sid, { action: 'start' })
  const last = await a.send(sid, { action: 'skip' })
  const card = last.turns.at(-1)!.checkCard!
  assert.equal(card.anchor, 'original')
  assert.equal(card.stem, a.questions[1].stem)
  const wrong = await a.send(sid, { action: 'check', checkId: card.checkId, answer: '9999' })
  assert.equal(wrong.turns.at(-2)!.check?.correct, false)
  assert.equal(wrong.turns.at(-2)!.check?.source, 'program')
  assert.equal(listCourseAttempts(a.db, a.courseId).at(-1)!.questionId, a.questions[1].id)
  const missed = await finishSession(a.ctx, sid)
  assert.equal(missed.written.anchorSolved, false)
  assert.ok(getState(a.db, a.courseId, 'p1')?.lessonRetestOn)
  const fresh = (await openSession(a.ctx, a.courseId, a.lid, { restart: true })).payload.session.id
  await a.send(fresh, { action: 'start' })
  const retry = await a.send(fresh, { action: 'skip' })
  const again = retry.turns.at(-1)!.checkCard!
  const passed = await a.send(fresh, { action: 'check', checkId: again.checkId, answer: '368/2' })
  assert.equal(passed.turns.at(-2)!.check?.correct, true)
  assert.equal((await finishSession(a.ctx, fresh)).written.anchorSolved, true)
})

test('已公开讲例恰为开场原题时，改出不同数字；变式用自己的答案过关', async t => {
  const a = await classroom(t)
  const sid = (await a.start()).payload.session.id
  await a.send(sid, { action: 'start' })
  const s = getSession<SessionState>(a.db, sid)!
  // 模拟已有会话在例题区公开过这个可查解的种子。
  s.state.examples.push({ segmentKey: 's1', family: 'cofactor_combination', seed: 703 })
  updateSession(a.db, sid, { state: s.state })
  const last = await a.send(sid, { action: 'skip' })
  const card = last.turns.at(-1)!.checkCard!
  assert.equal(card.anchor, 'variant')
  assert.notEqual(card.stem, a.questions[1].stem)
  const answer = math.stemSteps(card.stem)?.answer
  assert.ok(answer?.type === 'scalar' && answer.value !== '184')
  const correct = await a.send(sid, { action: 'check', checkId: card.checkId, answer: answer.value })
  assert.deepEqual([correct.turns.at(-2)!.check?.correct, correct.turns.at(-2)!.check?.source], [true, 'program'])
  assert.equal((await finishSession(a.ctx, sid)).written.anchorSolved, true)
})

test('已经识别原题的矩阵可按原数拆步；方括号矩阵与 LaTeX 写法都受保护', async t => {
  const a = await classroom(t)
  const sid = (await openSession(a.ctx, a.courseId, 'lesson-0')).payload.session.id
  const anchor = getSession<SessionState>(a.db, sid)!.state.anchor!
  assert.ok(anchor.answer.type === 'matrix')
  assert.ok(anchorLeak(anchor, '原题答案是 ' + JSON.stringify(anchor.answer.rows.map(row => row.map(Number)))))
  await a.send(sid, { action: 'start' })
  const last = await a.send(sid, { action: 'skip' })
  const step = await a.send(sid, { action: 'rephrase', checkId: last.session.gate!.checkId })
  assert.deepEqual(step.session.gate?.step, { index: 1, total: 2 })
  const card = step.turns.at(-1)!.checkCard!
  assert.ok(card.stem.includes(a.questions[0].stem))
  const matrix = anchor.facts[1].value
  const next = await a.send(sid, { action: 'check', checkId: card.checkId, answer: matrix })
  assert.equal(next.turns.at(-2)!.check?.correct, true)
  assert.equal(next.session.gate?.step?.index, 2)
  assert.equal((await finishSession(a.ctx, sid)).written.anchorSolved, false)
})

test('原卷自带选项和教师答案，即使没有换数母题也按卷面判分', async t => {
  const a = await classroom(t)
  const paper = a.view().examPapers[0], q = paper.questions[1]
  const question: Question = { ...q, stem: '以下哪个数是完全平方数？', response: 'choice_single', options: ['十七', '四十九', '八十三'],
    answer: { content: 'B', confidence: 1, source: 'teacher' } }
  savePaper(a.db, a.courseId, { ...paper, questions: [question] }, a.ctx.now().toISOString())
  insertAssignment(a.db, a.courseId, q.id, 'p1')
  const opened = (await a.start()).payload
  assert.equal(opened.anchor?.stem, question.stem + '\n\nA. 十七\n\nB. 四十九\n\nC. 八十三')
  await a.send(opened.session.id, { action: 'start' })
  const last = await a.send(opened.session.id, { action: 'skip' })
  assert.equal(last.session.gate?.stem, opened.anchor!.stem)
  const passed = await a.send(opened.session.id, { action: 'answer', checkId: last.session.gate!.checkId, text: '选 B' })
  assert.equal(passed.turns.at(-2)?.check?.source, 'program')
  assert.equal(passed.turns.at(-2)?.check?.correct, true)
  assert.equal((await finishSession(a.ctx, opened.session.id)).written.anchorSolved, true)

  // 兼容已讲出参考答案的历史记录：无可靠换数母题时，不能用不相干的口答冒充原题。
  const restart = (await openSession(a.ctx, a.courseId, a.lid, { restart: true })).payload.session.id
  await a.send(restart, { action: 'start' })
  a.db.prepare("UPDATE lesson_turns SET text=? WHERE session_id=? AND role='tutor'").run('这道题应选 B。', restart)
  const deferred = await a.send(restart, { action: 'skip' })
  assert.equal(deferred.session.gate?.phase, 'deferred')
  assert.equal(deferred.session.end, true)
  assert.equal((await finishSession(a.ctx, restart)).written.anchorSolved, false)
  assert.ok(getState(a.db, a.courseId, 'p1')?.lessonRetestOn)
})

test('三次都泄题时不发老师正文、不写作答；学生可重新请求同一轮', async t => {
  const a = await classroom(t)
  const sid = (await a.start()).payload.session.id
  a.teacher.replies = Array(3).fill('记住 184 就行。\n@@META {}')
  const events: { name: string; data: unknown }[] = []
  await assert.rejects(a.send(sid, { action: 'start' }, events), /带出了过关题/)
  assert.deepEqual(events.map(e => e.name), ['student'])
  assert.equal(sessionPayload(a.ctx, sid).turns.length, 0)
  assert.equal(listCourseAttempts(a.db, a.courseId).length, 0)
  assert.ok((await a.send(sid, { action: 'start' })).session.gate?.checkId)
})

test('按卷面要点评阅接受同义作答，伪造引文不给分；课中换说法报出参考结论仍拦截', async t => {
  const a = await classroom(t)
  const paper = a.view().examPapers[0], q = paper.questions[1]
  const question: Question = { ...q, response: 'short_text', stem: '用自己的话说明什么是机会成本。',
    answer: { content: '选择某方案时放弃的最佳替代方案所能带来的收益。', source: 'teacher', confidence: 1 },
    grading: { strategy: 'rubric_points', points: [{ text: '指出最佳替代方案所放弃的收益', weight: 1, required: true }] } }
  savePaper(a.db, a.courseId, { ...paper, questions: [question] }, a.ctx.now().toISOString())
  insertAssignment(a.db, a.courseId, q.id, 'p1')
  const sid = (await a.start()).payload.session.id
  const answer = '没选的那条路能得到的最好回报'
  a.teacher.replies = [answer + '。\n@@META {}', '先列出可以选择的几种做法。\n@@META {}']
  let turn = await a.send(sid, { action: 'start' })
  assert.ok(!turn.turns.at(-1)!.text.includes(answer))
  assert.equal(a.teacher.reviews, 2)
  turn = await a.send(sid, { action: 'skip' })
  const id = turn.session.gate!.checkId
  const wrong = await a.send(sid, { action: 'answer', checkId: id, text: '随口猜' })
  assert.equal(wrong.turns.at(-2)?.check?.correct, false)
  a.teacher.replies = ['再独立练一道。\n@@META ' + JSON.stringify({ quiz: { stem: '购买后无法收回的支出一般称为什么成本？', answers: ['沉没成本'] } })]
  const passed = await a.send(sid, { action: 'answer', checkId: id, text: answer })
  assert.equal(passed.turns.at(-2)?.check?.correct, true)
  assert.equal(passed.turns.at(-2)?.check?.source, 'tutor')
  assert.equal((await finishSession(a.ctx, sid)).written.anchorSolved, true)
})
