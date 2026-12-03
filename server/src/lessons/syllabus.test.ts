import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { llm, tutor } from '@exam/core'
import { analyzedCourse, setup } from '../test-helpers.ts'
import type { SyllabusView } from './syllabus.ts'

function timetable(user: string, basic: boolean, chapter: string) {
  const lessons = [...user.matchAll(/^(P\d+) ([^｜]+)｜/gm)].map(([_, ref, name], i) => ({
    ref: `L${i + (basic ? 2 : 1)}`, title: name, kind: 'exam', points: [ref], prereqs: basic && i === 0 ? ['L1'] : [],
  }))
  if (basic) lessons.unshift({ ref: 'L1', title: '初等行变换', kind: 'basic', points: [], prereqs: [] })
  return { chapters: [{ title: chapter, lessons }] }
}

/** 用假回复走实际的校验、缓存和排课入口。 */
async function modelCourse(t: TestContext, answer: (user: string, n: number) => unknown) {
  const s = await setup()
  t.after(s.cleanup)
  const { course } = await analyzedCourse(s.client)
  const requests: string[] = []
  const client = llm.createLlmClient({
    apiKey: 'test-only', baseUrl: 'https://example.invalid', cacheDir: join(s.dataDir, 'cache'),
    fetchImpl: async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] }
      const user = messages.find((m) => m.role === 'user')!.content
      requests.push(user)
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer(user, requests.length)) } }],
        usage: { prompt_tokens: 11, completion_tokens: 23 },
      })
    },
  })
  const versions: string[] = []
  s.handle.ctx.setLlm({ chatJson(req) { versions.push(req.promptVersion); return client.chatJson(req) } })
  const path = `/api/courses/${course.id}/syllabus`
  const post = (status: number, regenerate = false) => s.client.json<SyllabusView>('POST', path, status, { json: { regenerate } })
  const rename = (pointId: string) => s.client.json('POST', `/api/courses/${course.id}/overrides`, 201, {
    json: { op: 'rename', pointId, name: '求解矩阵的练习' },
  })
  return { post, requests, versions, rename, read: () => s.client.json<SyllabusView>('GET', path, 200) }
}

test('计算课漏补时复排一次，保存新前置；再次重排时两次请求都能用缓存', async (t) => {
  const s = await modelCourse(t, (user, n) => timetable(user, n === 2, '应用'))
  const result = await s.post(201)
  const lessons = result.syllabus!.chapters[0].lessons
  assert.equal(lessons[0].kind, 'basic')
  assert.deepEqual(lessons[1].prereqs, [lessons[0].id])
  assert.deepEqual(s.versions, [tutor.SYLLABUS_VERSION, tutor.SYLLABUS_VERSION])
  assert.match(s.requests[0], /学生基础：0 基础/)
  assert.match(s.requests[0], /题型：math_steps/)
  assert.ok(s.requests[1].startsWith(s.requests[0]))
  assert.match(s.requests[1].slice(s.requests[0].length), /上次排了 0 节基础课.*首次使用前.*prereqs/)
  assert.deepEqual((await s.post(200)).syllabus, result.syllabus)
  assert.equal(s.versions.length, 2)
  const repeated = await s.post(201, true)
  assert.deepEqual(repeated.syllabus!.chapters, result.syllabus!.chapters)
  assert.equal(s.versions.length, 4)
  assert.equal(s.requests.length, 2)
})

test('复排仍无基础课时采用第二份表，记录一次原因，再打开直接读表', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const s = await modelCourse(t, (user, n) => timetable(user, false, n === 1 ? '初稿' : '复核稿'))
  const result = await s.post(201)
  assert.equal(s.requests.length, 2)
  assert.equal(result.syllabus!.chapters[0].title, '复核稿')
  assert.ok(result.syllabus!.chapters[0].lessons.every((l) => l.kind === 'exam'))
  assert.equal(warn.mock.calls.filter((c) => String(c.arguments[0]).includes('复排后仍有 0 节基础课')).length, 1)
  assert.deepEqual((await s.post(200)).syllabus, result.syllabus)
  assert.equal(s.versions.length, 2)
})

test('重排时仍强制校验考点覆盖，失败后原有课程表可继续使用', async (t) => {
  const s = await modelCourse(t, (user, n) => {
    if (n === 1) return timetable(user, true, '已有课程表')
    const draft = timetable(user, false, '候选课程表')
    if (n > 2) draft.chapters[0].lessons.pop()
    return draft
  })
  const first = await s.post(201)
  assert.equal(s.requests.length, 1)
  // 同一输入会命中缓存，换一个考点名触发一次真正的重排。
  const lesson = first.syllabus!.chapters[0].lessons.find((l) => l.kind === 'exam')!
  await s.rename(lesson.pointIds[0])
  await s.post(502, true)
  assert.equal(s.versions.length, 3)
  const after = await s.read()
  assert.equal(after.generating, false)
  assert.equal(after.stale, true)
  assert.deepEqual(after.syllabus!.chapters[0].lessons.map((l) => l.id), first.syllabus!.chapters[0].lessons.map((l) => l.id))
  assert.equal(after.syllabus!.chapters[0].title, '已有课程表')
})
