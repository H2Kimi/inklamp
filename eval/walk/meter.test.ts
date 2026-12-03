import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { llm } from '@exam/core'
import { flash, liveClient, sol } from '../live.ts'
import { Meter } from './meter.ts'
import { data } from './run.ts'
import { Tape, emptyRecording } from '../tape.ts'
import { diagnose, requestedCurve } from './diagnostics.ts'

for (const selected of [flash, sol]) test(selected.model + ' 的字段、独立计价和本地缓存', async t => {
  mkdirSync(data, { recursive: true })
  const dir = mkdtempSync(join(data, '假连接-'))
  t.after(() => rmSync(dir, { recursive: true }))
  let calls = 0
  const client = liveClient(dir, 1, selected, { key: '模拟课堂凭证', base: new URL(llm.PROVIDERS[selected.provider].baseUrl) },
    async (url, init) => {
      const body = JSON.parse(String(init?.body))
      assert.equal(new URL(String(url)).origin, new URL(llm.PROVIDERS[selected.provider].baseUrl).origin)
      assert.equal(body.model, selected.model)
      assert.equal(body.max_completion_tokens, selected === sol ? 200 : undefined)
      assert.equal(body.max_tokens, selected === sol ? undefined : 200)
      assert.equal(body.temperature, selected === sol ? undefined : 0.3)
      calls++
      return Response.json({ model: selected.model, choices: [{ message: { content: '{"answer":"四"}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 200, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 32 } } })
    })
  const req = { step: '学生', promptVersion: '测试', system: '回答问题', user: '二加二是多少', validate: (v: unknown) => v, temperature: 0.3, maxTokens: 200 }
  assert.equal((await client.client.chatJson(req)).cached, false)
  assert.equal((await client.client.chatJson(req)).cached, true)
  assert.equal(calls, 1)
  assert.ok(client.spent() > 0)
  const recording = emptyRecording()
  const changed = { ...req, promptVersion: '公开样本' }
  const tape = new Tape(recording, client.client, selected.model)
  await tape.forCase('公开').chatJson(changed)
  tape.finish()
  const repeat = new Tape(emptyRecording(), client.client, selected.model, recording)
  assert.equal((await repeat.forCase('公开').chatJson(changed)).cached, true)
  repeat.finish()
  const replay = new Tape(recording)
  await replay.forCase('公开').chatJson(changed)
  replay.finish()
  assert.equal(calls, 2)
})

test('复核拒收时能指出已过关的旧题判据和原句', () => {
  const text = '取沿斜面向下为正。\n@@META {}'
  assert.deepEqual(diagnose(text, '题目里带出了答案', ['沿斜面向下'], true),
    { match: '已过关旧题的判据命中讲解', key: '沿斜面向下', quote: '取沿斜面向下为正。' })
  assert.equal(diagnose('先取 1。接着算得 Δ=1^2-4。\n@@META {}', '题目里带出了答案', ['1'], false), undefined)
  assert.ok(requestedCurve('```plot\n{"curves":[{"f":"x^2"}]}\n```'))
  assert.equal(requestedCurve('```plot\n{"curves":[]}\n```'), false)
})

test('六门课和三个角色共用额度，断流没有用量时重启仍保留预留', async t => {
  mkdirSync(data, { recursive: true })
  const dir = mkdtempSync(join(data, '假账本-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = join(dir, '用量.sqlite')
  const a = new Meter(file, 'deepseek', '同一轮', '高数')
  const b = new Meter(file, 'deepseek', '同一轮', '物理')
  t.after(() => b.close())
  a.db.prepare('INSERT INTO charges(round,yuan) VALUES(?,?)').run('deepseek', 4.98)
  const body = JSON.stringify({ model: flash.model, max_tokens: 1500 })
  const url = 'https://api.deepseek.com/chat/completions'
  const send = async () => new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  const [first, next] = await Promise.all([a.transport('teacher', flash, send)(url, { body }), b.transport('student', flash, send)(url, { body })])
  assert.deepEqual([first.status, next.status], [200, 402])
  await a.close()
  const restarted = new Meter(file, 'deepseek', '另一次启动', '历史')
  t.after(() => restarted.close())
  assert.equal((await restarted.transport('judge', flash, send)(url, { body })).status, 402)
  const held = b.db.prepare('SELECT SUM(reserve) AS n FROM charges WHERE yuan IS NULL').get()!
  assert.ok(Number(held.n) > 0)
})

test('流最后的独立用量事件也结算，已拒收的请求不消耗额度', async t => {
  mkdirSync(data, { recursive: true })
  const dir = mkdtempSync(join(data, '假流-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const meter = new Meter(join(dir, '用量.sqlite'), 'deepseek', '同一轮', '概率')
  const url = 'https://api.openai.com/v1/chat/completions', body = JSON.stringify({ model: sol.model, max_completion_tokens: 100 })
  await meter.transport('student', sol, async () => new Response(null, { status: 429 }))(url, { body })
  const msg = { choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 10, cache_write_tokens: 20 } } }
  const response = await meter.transport('judge', sol, async () => new Response('data: ' + JSON.stringify(msg) + '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }))(url, { body })
  await response.text()
  await Promise.all(meter.pending)
  assert.deepEqual(meter.db.prepare('SELECT status,input,output,hit,writes FROM charges ORDER BY id').all().map(r => Object.values(r)),
    [[429, null, null, null, null], [200, 120, 30, 10, 20]])
  assert.equal(meter.db.prepare('SELECT yuan FROM charges WHERE status=429').get()!.yuan, 0)
  await meter.close()
})
