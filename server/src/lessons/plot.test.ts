import test from 'node:test'
import assert from 'node:assert/strict'
import { llm, type LlmJsonRequest } from '@exam/core'
import { plotHistory } from '@exam/core/plot/stream.ts'
import { FakeLlm, setup } from '../test-helpers.ts'
import { getSyllabus, savePlan } from './store.ts'
import { plotReply } from './plot.ts'

const request = '```plot\n{"x":[0,3],"y":[0,5],"curves":[{"f":"x^2","at":[2]}]}\n```'

test('围栏、回车与 META 连续逐字到达，图闭合时即发；半张图不干扰 META', () => {
  for (const newline of ['\n', '\r\n']) {
    const deltas: string[] = [], logs: string[] = [], s = plotReply(t => deltas.push(t), t => logs.push(t))
    for (const c of ('读曲线。\n' + request.slice(0, -3)).replaceAll('\n', newline)) s.push(c)
    assert.equal(deltas.join(''), '读曲线。')
    s.push('`'); s.push('`'); s.push('`' + newline)
    assert.equal(deltas.filter(t => t.includes('{"plotVersion":1,')).length, 1)
    for (const c of '@@META {"end":true}') s.push(c)
    const done = s.end()
    assert.equal(done.metaRaw, '@@META {"end":true}')
    assert.equal(done.text, deltas.join('').trimEnd())
    assert.deepEqual(logs, [])
  }
  const logs: string[] = [], deltas: string[] = [], broken = plotReply(t => deltas.push(t), t => logs.push(t))
  for (const c of '原课文。\n```plot\n{"x":[0,\n@@META {}') broken.push(c)
  const done = broken.end()
  assert.equal(done.text, '原课文。'); assert.equal(done.metaRaw, '@@META {}')
  assert.equal(logs.length, 1)
})

class PlotTeacher extends FakeLlm {
  script: string[] = []
  history: string[] = []
  override async chatJson<T>(req: LlmJsonRequest<T>) {
    if (req.step !== 'lesson_finish') return super.chatJson(req)
    this.history.push(String(req.user))
    const data = req.validate({ summary: [{ seg: 's1', text: '沿曲线读出纵坐标' }], performance: '已答完检查题' })
    return { data, usage: { promptTokens: 1, completionTokens: 1, model: 'fake' }, cached: false, costYuan: 0 }
  }
  async chatStream(req: llm.ChatStreamRequest): Promise<llm.ChatStreamResult> {
    this.history.push(req.messages.map(m => m.content).join('\n'))
    const text = this.script.shift()!
    for (const c of text) req.onDelta?.(c)
    return { text, usage: { promptTokens: 1, completionTokens: 1, model: 'fake' }, costYuan: 0, firstTokenMs: 0, ms: 1, finishReason: 'stop', cached: false }
  }
}

async function stream(response: Response) {
  assert.equal(response.status, 200)
  return (await response.text()).trim().split(/\r?\n\r?\n/).map(s => ({
    event: /^event: ?(.+)$/m.exec(s)?.[1], data: JSON.parse(/^data: ?(.+)$/m.exec(s)![1]),
  }))
}

test('假模型跑完公共课一节，助教独立对话；流、落库、再次读取同图，历史与下课只送图注', async t => {
  const fake = new PlotTeacher(), s = await setup({ llm: fake })
  t.after(s.cleanup)
  const c = s.client
  const { course } = await c.json('POST', '/api/public-courses/calculus-1/import', 201, { json: { base: 'some' } })
  const db = s.handle.ctx.db, lesson = getSyllabus(db, course.id)!.syllabus.chapters[0].lessons[0]
  savePlan(db, course.id, lesson.id, { version: 1, lessonId: lesson.id, segments: [
    { key: 's1', kind: 'concept', title: '读函数图', goal: '读出指定点的坐标', keywords: [], pointIds: [], family: null },
  ] }, 'pack', new Date().toISOString())
  const path = '/api/courses/' + course.id + '/lessons/' + lesson.id + '/sessions'
  const { session } = await c.json('POST', path, 201, { json: {} })
  const url = '/api/lessons/sessions/' + session.id
  fake.script.push(request + '\n经过 (2, 78)。再往右 5 个单位会如何？\n@@META ' + JSON.stringify({
    quiz: { stem: '横坐标写在坐标对的哪个位置？', answers: ['第一位'] }, options: ['78'],
    remember: { kind: 'note', text: '曲线经过 (2, 78)。' }, openQuestion: '坐标 (2, 78) 怎样读？',
  }), '对。\n@@META {"judge":"correct","end":true}')
  const turn = await stream(await c.post(url + '/turns', { action: 'start' }))
  const saved = turn.at(-1)!.data.turn.text
  assert.equal(saved, turn.filter(e => e.event === 'delta').map(e => e.data.text).join('').trimEnd())
  assert.doesNotMatch(saved, /"curves"|@@META/)
  assert.match(plotHistory(saved), /\(2, 4\)/)
  const done = turn.at(-1)!.data
  assert.deepEqual(done.turn.meta.options, [])
  assert.equal(done.turn.meta.remember, null)
  assert.equal(done.turn.meta.openQuestion, null)
  assert.doesNotMatch(plotHistory(saved), /78|第一位/)
  const plots = turn.filter(e => e.event === 'delta' && e.data.text.includes('```'))
  assert.equal(plots.length, 1)
  assert.match(plots[0].data.text, /```plot\n\{"plotVersion":1,.*\}\n```/)
  const passed = await stream(await c.post(url + '/turns', { action: 'answer', checkId: done.session.gate.checkId, text: '第一位' }))
  assert.equal(passed.at(-1)!.data.session.gate.phase, 'passed')
  await c.json('POST', url + '/finish', 200, { json: {} })
  const replay = await c.json('GET', url, 200)
  assert.equal(replay.turns[1].text, saved)
  assert.equal(replay.session.status, 'finished')
  assert.match(fake.history[1], /\(2, 4\)/)
  assert.ok(fake.history.every(t => !t.includes('{"plotVersion":1,')))

  const question = db.prepare('SELECT data_json FROM questions WHERE course_id=? LIMIT 1').get(course.id)!
  const questionId = JSON.parse(String(question.data_json)).id
  const { thread } = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: course.id, questionId } })
  const msg = '/api/tutor/threads/' + thread.id + '/messages'
  fake.script.push('参照曲线。\n' + request + '\n@@META {}', '向右看。\n@@META {}')
  const answer = await stream(await c.post(msg, { mode: 'explain' }))
  const text = answer.at(-1)!.data.message.text
  assert.match(plotHistory(text), /\(2, 4\)/)
  assert.equal(answer.filter(e => e.event === 'delta').map(e => e.data.text).join('').trimEnd(), text)
  await stream(await c.post(msg, { mode: 'guide', text: '怎样读横坐标？' }))
  const history = await c.json('GET', '/api/tutor/thread?courseId=' + course.id + '&questionId=' + encodeURIComponent(questionId), 200)
  assert.equal(history.messages[1].text, text)
  assert.match(fake.history.at(-1)!, /\(2, 4\)/)
  assert.doesNotMatch(fake.history.at(-1)!, /"plotVersion":1/)
})

test('行内 META 不透给前端；核对后被换掉的问题不再配原来的快捷回答和错数', () => {
  const pieces: string[] = [], reply = plotReply(s => pieces.push(s), () => {})
  for (const c of request + '\n经过 (2, 78)。再往右 5 个单位会如何？@@META {"options":["78"]}') reply.push(c)
  const r = reply.end()
  assert.equal(reply.agrees('曲线经过 (2, 78)。'), false)
  assert.equal(reply.agrees('横坐标写在坐标对的哪个位置？'), true)
  assert.doesNotMatch(plotHistory(pieces.join('')), /@@META|78/)
  assert.match(r.metaRaw!, /options/)
  const reviewed = reply.review({ refs: [], cites: [], judge: null, advance: false, end: false, check: false,
    remember: { kind: 'note', text: '曲线经过 (2, 78)。' }, options: ['78'], openQuestion: null })
  assert.deepEqual(reviewed.options, [])
  assert.equal(reviewed.remember, null)
})
