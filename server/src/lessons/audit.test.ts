import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tutor, type LlmJsonRequest } from '@exam/core'
import { setup } from '../test-helpers.ts'
import { importSample, sampleReplay } from '../sample/index.ts'
import { insertMessage } from './store.ts'
import { withFlags } from './flags.ts'

async function room(t: TestContext) {
  const s = await setup(); t.after(s.cleanup)
  const { ctx } = s.handle
  const sample = await importSample(ctx)
  const replay = sampleReplay(ctx, sample.course)
  const turn = replay.turns.find(x => x.role === 'tutor')!
  const path = `/api/courses/${sample.course.id}/explanation-flags/lesson/sample-replay/${turn.seq}`
  const audit = '/api/explanation-flags/audit'
  function review(fn: (quote: string) => Promise<string> | string) {
    ctx.llmInfo.provider = 'openai'
    ctx.setLlm({ async chatJson<T>(req: LlmJsonRequest<T>) {
      assert.equal(req.model, tutor.AUDIT_MODEL)
      const input = JSON.parse(req.user as string)
      assert.ok(input.lesson && input.segment && input.materials.length)
      const first = input.sentences[0].body
      const correction = await fn(first)
      const raw = { ok: input.sentences.slice(1).map((x: { n: number }) => x.n),
        errors: [{ n: 1, quote: first, reason: '例子需订正', correction }], uncertain: [] }
      return { data: req.validate(raw), usage: { promptTokens: 2, completionTokens: 2, model: tutor.AUDIT_MODEL }, cached: false, costYuan: 0 }
    } })
  }
  return { s, ctx, course: sample.course, turn, path, audit, review, flags: () => withFlags(ctx.db, 'lesson', { id: 'sample-replay', courseId: sample.course.id }, [turn])[0] }
}

test('手动核对逐条回写；同一请求并发仅审一次，导出的更正也清理凭据', async t => {
  const r = await room(t), c = r.s.client
  assert.deepEqual(await c.json('POST', r.audit, 200), { checked: 0 })
  await c.json('PUT', r.path, 200, { json: {} })
  let calls = 0
  r.review(async () => { calls++; await Promise.resolve(); return '正确说法。' + r.ctx.token })
  await Promise.all([c.post(r.audit, {}), c.post(r.audit, {})])
  assert.equal(calls, 1)
  const view = r.flags()
  assert.equal(view.flag?.audit?.status, 'error')
  for (const format of ['md', 'json']) {
    const text = await (await c.get(`/api/explanation-flags/export?format=${format}`)).text()
    assert.ok(text.includes('正确说法。〔已隐藏凭据〕')); assert.ok(!text.includes(r.ctx.token))
    if (format === 'json') assert.equal(JSON.parse(text).items[0].audit.model, tutor.AUDIT_MODEL)
  }
  assert.deepEqual(await c.json('POST', r.audit, 200), { checked: 0 })
  await c.json('PUT', r.path, 200, { json: { note: '另一个疑问' } })
  assert.equal(r.flags().flag?.audit, undefined)
})
test('备注修改、撤销后重新标记都不会收到旧审稿；失败保留待审', async t => {
  const r = await room(t), c = r.s.client
  await c.json('PUT', r.path, 200, { json: {} })
  for (const remove of [false, true]) {
    let release!: () => void, entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    r.review(async () => { entered(); await new Promise<void>(resolve => { release = resolve }); return '订正' })
    const pending = c.json('POST', r.audit, 200)
    await started
    if (remove) await c.del(r.path)
    await c.json('PUT', r.path, 200, { json: { note: '新问题' } })
    release(); assert.deepEqual(await pending, { checked: 0 })
  }
  r.ctx.llmInfo.provider = 'deepseek'
  assert.equal((await c.post(r.audit, {})).status, 400)
  r.review(() => { throw new Error('暂时断线') })
  assert.ok((await c.post(r.audit, {})).status >= 400)
  r.review(() => '更正说法')
  assert.deepEqual(await c.json('POST', r.audit, 200), { checked: 1 })
})

test('错题核对采用原题和已发出的前文，三态区分正确与缺少依据', async t => {
  const r = await room(t), c = r.s.client
  const questionId = 'variant:matrix_equation:17'
  const { thread } = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: r.course.id, questionId } })
  const messages = ['老师要求怎么写？', '本班必须用蓝笔。', '这和矩阵维数有关吗？', '矩阵有行和列。', '这条稍后才发。']
  for (const [i, text] of messages.entries()) {
    const seq = i + 1
    insertMessage(r.ctx.db, thread.id, { seq, role: seq % 2 ? 'student' : 'tutor', mode: 'guide', text, data: {}, costYuan: 0, createdAt: r.ctx.now().toISOString() })
    if (seq % 2 === 0) await c.json('PUT', `/api/courses/${r.course.id}/explanation-flags/tutor/${thread.id}/${seq}`, 200, { json: {} })
  }
  let unavailable = true
  r.ctx.llmInfo.provider = 'openai'
  r.ctx.setLlm({ async chatJson<T>(req: LlmJsonRequest<T>) {
    const input = JSON.parse(req.user as string)
    assert.equal(req.model, tutor.AUDIT_MODEL)
    assert.ok(input.example && input.materials.length > 1)
    assert.ok(!input.materials.join('').includes(messages[4]))
    const first = input.sentences[0].body
    if (unavailable && first.includes('蓝笔')) throw new Error('短暂断线')
    const raw = first.includes('蓝笔') ? { ok: [], errors: [], uncertain: [{ n: 1, quote: '蓝笔', reason: '缺老师的用笔要求' }] } : { ok: [1], errors: [], uncertain: [] }
    return { data: req.validate(raw), usage: { promptTokens: 2, completionTokens: 2, model: tutor.AUDIT_MODEL }, cached: false, costYuan: 0 }
  } })
  assert.deepEqual(await c.json('POST', r.audit, 200), { checked: 1, failed: 1 })
  unavailable = false
  assert.deepEqual(await c.json('POST', r.audit, 200), { checked: 1 })
  const payload = await c.json('GET', `/api/tutor/thread?courseId=${r.course.id}&questionId=${questionId}`, 200)
  assert.deepEqual(payload.messages.filter((m: { role: string }) => m.role === 'tutor').map((m: { flag: { audit: tutor.AuditResult } }) => m.flag.audit.status), ['uncertain', 'ok'])
})
