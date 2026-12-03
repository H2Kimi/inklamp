/// <reference types="node" />
/** 用正式课堂、助教和导出接口核对网页收到的记录。所有回复来自本机假模型。 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { PROMPT_VERSIONS } from '@exam/core/extract/prompts.ts'
import type { ChatStreamRequest, ChatStreamResult } from '@exam/core/llm/client.ts'
import type { DatabaseSync } from 'node:sqlite'

// 网页与服务端分开编译。这个接口测试由 Node 加载本机服务夹具。
const { FakeLlm, setup } = await import(import.meta.resolve('@exam/server/src/test-helpers.ts'))

const questionId = 'variant:matrix_equation:17'
const answer = { stem: '三行矩阵的行数是多少？', answers: ['3'] }

class Teacher extends FakeLlm {
  requests: ChatStreamRequest[] = []

  async chatStream(req: ChatStreamRequest): Promise<ChatStreamResult> {
    this.requests.push(req)
    await new Promise(resolve => setImmediate(resolve))
    const lesson = req.step === 'lesson_turn'
    const body = lesson ? '先看矩阵有几行，再看有几列。' : '每一个横排叫一行。\n\n~~~\n这是示意。\n~~~'
    const text = body + '\n@@META ' + JSON.stringify(lesson ? { quiz: answer } : {})
    req.onDelta?.(text)
    return { text, finishReason: 'stop', costYuan: 0, ms: 1, firstTokenMs: 1, cached: !lesson,
      usage: { provider: lesson ? 'ollama' : 'custom', model: lesson ? 'class:small' : 'tutor:small', promptTokens: 6, completionTokens: 4 } }
  }
}

async function room(t: TestContext) {
  const teacher = new Teacher()
  let time = Date.parse('2026-12-03T02:00:00Z')
  const s = await setup({ llm: teacher, now: () => new Date(time) })
  t.after(s.cleanup)
  const { client, handle } = s
  const { course, lessonId } = await client.json('POST', '/api/sample', 201)
  const lesson = await client.json('POST', `/api/courses/${course.id}/lessons/${lessonId}/sessions`, 201)
  const { thread } = await client.json('POST', '/api/tutor/threads', 201, { json: { courseId: course.id, questionId } })
  const base = '/api/courses/' + course.id + '/explanation-flags'
  const lessonPath = '/api/lessons/sessions/' + lesson.session.id
  const threadPath = '/api/tutor/threads/' + thread.id
  const flags = async () => (await client.json('GET', '/api/explanation-flags/export?format=json', 200)).items
  const next = async (path: string, json: object) => {
    const res: Response = await client.post(path, json)
    assert.equal(res.status, 200)
    const events = (await res.text()).trim().split('\n\n').map(block => {
      const matched = /^event: (\w+)\ndata: (.+)$/s.exec(block)
      assert.ok(matched)
      return { name: matched[1], data: JSON.parse(matched[2]) }
    })
    const last = events.at(-1)
    assert.ok(last)
    assert.equal(last.name, 'done', last.data.error)
    return last.data
  }
  const start = () => next(lessonPath + '/turns', { action: 'start' })
  const ask = () => next(threadPath + '/messages', { mode: 'guide', text: '这是学生自己的追问。' })
  const threadView = () => client.json('GET', `/api/tutor/thread?courseId=${course.id}&questionId=${questionId}`, 200)
  return { client, db: handle.ctx.db as DatabaseSync, ctx: handle.ctx, course, lesson, lessonId, thread, base, teacher, flags, next,
    start, ask, lessonPath, threadView, tick: () => { time += 1000 },
    lessonFlag: base + '/lesson/' + lesson.session.id + '/2', tutorFlag: base + '/tutor/' + thread.id + '/2' }
}

function learningState(db: DatabaseSync) {
  const tables = ['lesson_sessions', 'lesson_turns', 'lesson_status', 'tutor_threads', 'tutor_messages',
    'attempts', 'mastery', 'lesson_log', 'open_question', 'memory_fact', 'llm_calls']
  return tables.map(table => db.prepare('SELECT * FROM ' + table).all())
}

test('课堂空备注、并发重记、修改和撤销只影响一条标记', async t => {
  const r = await room(t)
  const { turn } = await r.start()
  const before = learningState(r.db)
  assert.equal(turn.flag.note, null)
  const put = (note: string) => r.client.json('PUT', r.lessonFlag, 200, { json: { note } })
  await Promise.all([put(''), put('')])
  const firstSave = await r.flags()
  assert.equal(firstSave.length, 1)
  const [first] = firstSave
  assert.equal(first.note, '')
  assert.equal(first.reply, turn.text)
  assert.equal(first.segmentKey, r.lesson.plan.segments[turn.segment].key)
  assert.equal(first.segmentTitle, r.lesson.plan.segments[turn.segment].title)
  r.tick()
  await put('  行列的顺序不对  ')
  const [edited] = await r.flags()
  r.tick()
  await put('行列的顺序不对')
  const items = await r.flags()
  assert.equal(items.length, 1)
  assert.equal(items[0].note, '行列的顺序不对')
  assert.equal(first.createdAt, items[0].createdAt)
  assert.notEqual(first.updatedAt, items[0].updatedAt)
  assert.equal(edited.updatedAt, items[0].updatedAt)
  const read = () => r.client.json('GET', r.lessonPath, 200)
  assert.equal((await read()).turns.at(-1).flag.note, items[0].note)
  const replay = await r.next(r.lessonPath + '/turns', { action: 'next' })
  assert.equal(replay.turn.seq, turn.seq)
  assert.equal(replay.turn.flag.note, items[0].note)
  assert.equal((await r.client.del(r.lessonFlag)).status, 204)
  assert.equal((await r.client.del(r.lessonFlag)).status, 204)
  assert.deepEqual(await r.flags(), [])
  assert.equal((await read()).turns.at(-1).flag.note, null)
  assert.deepEqual(learningState(r.db), before)
  assert.equal(r.teacher.requests.length, 1)
})

test('并行的课堂和助教各记当轮版本及实际型号，换模型和命中缓存均可追溯', async t => {
  const r = await room(t)
  const [lesson, help] = await Promise.all([r.start(), r.ask()])
  r.ctx.setLlm(null)
  for (const path of [r.lessonFlag, r.tutorFlag]) assert.equal((await r.client.req('PUT', path, { json: {} })).status, 200)
  const items = await r.flags()
  assert.equal(items.length, 2)
  const a = items.find((f: { kind: string }) => f.kind === 'lesson')
  const b = items.find((f: { kind: string }) => f.kind === 'tutor')
  assert.deepEqual([a.promptVersion, a.provider, a.model, a.reply], [PROMPT_VERSIONS.lesson_turn, 'ollama', 'class:small', lesson.turn.text])
  assert.deepEqual([b.promptVersion, b.provider, b.model, b.reply], [PROMPT_VERSIONS.tutor_turn, 'custom', 'tutor:small', help.message.text])
  assert.deepEqual([a.origin, b.origin, b.questionId, b.segmentKey], ['model', 'model', questionId, null])
  assert.equal(help.cached, true)
  assert.equal(help.student.flag, undefined)
  assert.equal((await r.threadView()).messages.at(-1).flag.note, '')
})

test('助教改备注保留首次原文快照，后续模型历史里没有学生备注', async t => {
  const r = await room(t)
  const { message } = await r.ask()
  await r.client.json('PUT', r.tutorFlag, 200, { json: { note: '这是一句只留给开发者的备注' } })
  await r.ask()
  assert.doesNotMatch(JSON.stringify(r.teacher.requests.at(-1)?.messages), /只留给开发者/)
  r.db.prepare('UPDATE tutor_messages SET text = ? WHERE thread_id = ? AND seq = 2').run('模拟原记录后来变化', r.thread.id)
  await r.client.json('PUT', r.tutorFlag, 200, { json: { note: '第二句备注' } })
  const [f] = await r.flags()
  assert.equal(f.reply, message.text)
  assert.equal(f.note, '第二句备注')
  assert.equal((await r.client.del(r.tutorFlag)).status, 204)
  assert.equal((await r.threadView()).messages.find((m: { seq: number }) => m.seq === 2).flag.note, null)
})

test('导出两种附件只含选中讲解、备注和定位字段，空清单也可读', async t => {
  const r = await room(t)
  const endpoint = '/api/explanation-flags/export?format='
  const empty = await r.client.json('GET', endpoint + 'json', 200)
  assert.deepEqual(empty, { formatVersion: 1, items: [] })
  assert.match(await (await r.client.get(endpoint + 'md')).text(), /共 0 条/)
  const { message } = await r.ask()
  await r.client.json('PUT', r.tutorFlag, 200, { json: { note: '这里的方向呢' } })
  const res = await r.client.get(endpoint + 'md')
  assert.match(res.headers.get('content-type') ?? '', /text\/markdown/)
  assert.match(res.headers.get('content-disposition') ?? '', /attachment.*\.md/)
  const md = await res.text()
  for (const expected of [message.text, PROMPT_VERSIONS.tutor_turn, 'tutor:small', '这里的方向呢', questionId]) assert.ok(md.includes(expected))
  assert.ok(md.includes('~~~~\n' + message.text + '\n~~~~'))
  const json = await r.client.get(endpoint + 'json')
  assert.match(json.headers.get('content-disposition') ?? '', /attachment.*\.json/)
  const raw = await json.text()
  for (const value of [md, raw]) {
    assert.doesNotMatch(value, /学生自己的追问|@@META|session_token|lessonRetestOn/)
    assert.ok(!value.includes(r.ctx.token))
  }
  const [f] = JSON.parse(raw).items
  assert.deepEqual(Object.keys(f).sort(), ['courseId', 'courseName', 'kind', 'conversationId', 'lessonId', 'lessonTitle', 'segmentKey',
    'segmentTitle', 'questionId', 'seq', 'reply', 'note', 'origin', 'promptVersion', 'provider', 'model', 'replyAt', 'createdAt', 'updatedAt'].sort())
  assert.equal((await r.client.get(endpoint + 'zip')).status, 400)
  assert.equal((await r.client.get(endpoint + 'json', { noCookie: true })).status, 401)
})

test('跨课、串对话、无此消息、学生消息都不能记或撤销，客户端不能伪造快照', async t => {
  const r = await room(t)
  await Promise.all([r.start(), r.ask()])
  const other = await r.client.createCourse('另一门课')
  for (const path of [r.lessonFlag, r.tutorFlag]) {
    for (const wrong of [path.replace(r.course.id, other.id), path.replace(r.course.id, 'missing'), path.slice(0, -1) + '1', path + '0']) {
      assert.equal((await r.client.req('PUT', wrong, { json: {} })).status, 404)
      assert.equal((await r.client.del(wrong)).status, 404)
    }
    for (const body of [{ note: '多'.repeat(301) }, { note: 42 }, { note: '一\n二' }, { reply: '伪造' }, { model: '伪造' }]) {
      assert.equal((await r.client.req('PUT', path, { json: body })).status, 400)
    }
  }
  assert.equal((await r.client.req('PUT', r.lessonFlag.replace('/lesson/', '/tutor/'))).status, 404)
  assert.equal((await r.client.req('PUT', r.tutorFlag.replace('/tutor/', '/lesson/'))).status, 404)
  assert.equal((await r.client.req('PUT', r.lessonFlag, { noCookie: true })).status, 401)
  assert.equal((await r.client.req('PUT', r.lessonFlag, { origin: 'https://elsewhere.invalid' })).status, 403)
  assert.deepEqual(await r.flags(), [])
})

test('旧消息不套用今天的配置，进到下一段后仍能记回当初的段', async t => {
  const r = await room(t)
  await r.start()
  r.db.prepare("UPDATE lesson_turns SET meta_json = json_remove(meta_json, '$.replyOrigin') WHERE session_id = ?").run(r.lesson.session.id)
  r.db.prepare('UPDATE lesson_sessions SET segment = 1 WHERE id = ?').run(r.lesson.session.id)
  await r.client.json('PUT', r.lessonFlag, 200)
  const [f] = await r.flags()
  assert.deepEqual([f.origin, f.provider, f.model, f.promptVersion], ['unknown', null, null, null])
  assert.equal(f.segmentKey, r.lesson.plan.segments[0].key)
})

test('示例回放按本课程录制的消息核对，不用模型也能标记和撤销', async t => {
  const r = await room(t)
  r.ctx.setLlm(null)
  const path = '/api/courses/' + r.course.id + '/sample/replay'
  const read = () => r.client.json('GET', path, 200)
  const replay = await read()
  const turn = replay.turns.find((t: { role: string }) => t.role === 'tutor')
  const url = r.base + '/lesson/sample-replay/' + turn.seq
  await r.client.json('PUT', url, 200)
  assert.equal((await read()).turns.find((t: { seq: number }) => t.seq === turn.seq).flag.note, '')
  const [f] = await r.flags()
  assert.deepEqual([f.reply, f.origin, f.replyAt, f.promptVersion], [turn.text, 'recording', null, r.course.pack.promptVersions.lesson_turn])
  const other = await r.client.createCourse('没有回放的课')
  assert.equal((await r.client.req('PUT', url.replace(r.course.id, other.id))).status, 404)
  assert.equal((await r.client.del(url)).status, 204)
  assert.equal(r.teacher.requests.length, 0)
})

test('课堂直接换程序题也能记，不沿用上一轮的模型来源', async t => {
  const r = await room(t)
  const plan = r.db.prepare("SELECT lesson_id AS id FROM lesson_plans WHERE course_id = ? AND json_type(json, '$.segments[1].family') = 'text' LIMIT 1").get(r.course.id)
  assert.ok(plan)
  const { session } = await r.client.json('POST', '/api/courses/' + r.course.id + '/lessons/' + plan.id + '/sessions', 201)
  const path = '/api/lessons/sessions/' + session.id + '/turns'
  await r.next(path, { action: 'start' })
  const moved = await r.next(path, { action: 'skip' })
  const calls = r.teacher.requests.length
  const reported = await r.next(path, { action: 'ask', text: '这题有问题', checkId: moved.turn.checkCard.checkId })
  assert.equal(r.teacher.requests.length, calls)
  await r.client.json('PUT', r.base + '/lesson/' + session.id + '/' + reported.turn.seq, 200)
  const [f] = await r.flags()
  assert.deepEqual([f.origin, f.promptVersion, f.model, f.provider], ['program', null, null, null])
  assert.equal(f.reply, reported.turn.text)
})

test('误粘进备注的凭据只在导出副本隐藏', async t => {
  const r = await room(t)
  await r.ask()
  const example = 'sk-' + 'x'.repeat(25)
  const code = 'a'.repeat(43)
  const note = '请核对 ' + example + ' http://127.0.0.1:1234/login?code=' + code + ' ' + r.ctx.token + ' SESSDATA=example12345'
  await r.client.json('PUT', r.tutorFlag, 200, { json: { note } })
  for (const format of ['md', 'json']) {
    const text = await (await r.client.get('/api/explanation-flags/export?format=' + format)).text()
    for (const value of [example, code, r.ctx.token, 'example12345']) assert.ok(!text.includes(value))
    assert.match(text, /请核对 〔已隐藏凭据〕/)
  }
  assert.equal((await r.threadView()).messages.at(-1).flag.note, note)
})

test('失败流没有可标记的半条回复，重试只采用成功轮的来源', async t => {
  const r = await room(t)
  r.ctx.setLlm({
    async chatStream() {
      return { text: '还没写完', finishReason: 'length', costYuan: 0, cached: false, firstTokenMs: 1, ms: 2,
        usage: { provider: 'custom', model: 'incomplete', promptTokens: 6, completionTokens: 3 } }
    },
  })
  const failed = await r.client.post(r.lessonPath + '/turns', { action: 'start' })
  assert.match(await failed.text(), /event: error/)
  assert.equal((await r.client.req('PUT', r.lessonFlag)).status, 404)
  r.ctx.setLlm(r.teacher)
  await r.start()
  await r.client.json('PUT', r.lessonFlag, 200)
  const [saved] = await r.flags()
  assert.deepEqual([saved.provider, saved.model], ['ollama', 'class:small'])
})
