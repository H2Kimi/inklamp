import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { llm, type LlmJsonRequest } from '@exam/core'
import { walkLesson, RETRIES } from './classroom.ts'
import { openClassroom } from '../sim/host.ts'
import { importLessons } from '../sim/adapter.ts'
import { data } from './run.ts'
import { restore, type Trace } from './restore.ts'
import { flash } from '../live.ts'

for (const { name, broken, disconnected } of [
  { name: '假老师带零基础学生走完公共课一节，重试、补救、刷新、下课', broken: false, disconnected: false },
  { name: '同一请求重试三次仍失败，保留每次拒收依据', broken: true, disconnected: false },
  { name: '成功提交后丢失回执，恢复同一课堂且下课只写一次', broken: false, disconnected: true },
]) test(name, async t => {
  mkdirSync(data, { recursive: true })
  const dir = mkdtempSync(join(data, '假课堂-'))
  let calls = 0
  const fake = {
    async chatStream(req: llm.ChatStreamRequest) {
      calls++
      const quiz = { stem: '第' + calls + '次随堂题，请给出这个事件的名称。', answers: ['独立事件'] }
      const text = broken || calls === 1 ? '开场遗漏了尾行' : '从一个具体例子入手。\n@@META ' + JSON.stringify({ quiz })
      req.onDelta?.(text)
      return { text, usage: { promptTokens: 1, completionTokens: 1, model: 'fake' }, cached: false, firstTokenMs: 1, ms: 2, finishReason: 'stop', costYuan: 0 }
    },
    async chatJson<T>(req: LlmJsonRequest<T>) {
      const raw = req.step === 'walk_student' ? { answer: '独立事件' } : { summary: [{ seg: 's1', text: '事件有不同的条件。' }], performance: '独立完成了本节检查。', facts: [], mistakes: [], resolved: [] }
      return { data: req.validate(raw), cached: false, costYuan: 0, usage: { model: 'fake', promptTokens: 1, completionTokens: 1 } }
    },
  }
  let turns = 0, finishes = 0
  const transport: typeof fetch = async (url, init) => {
    const r = await fetch(url, init)
    if (disconnected && String(url).endsWith('/turns') && ++turns === 2) {
      const raw = await r.text()
      return new Response(raw.split('event: done')[0], { headers: r.headers })
    }
    if (disconnected && String(url).endsWith('/finish') && ++finishes === 1) {
      await r.text()
      return Response.json({ error: '下课回执在传输中丢失' }, { status: 502 })
    }
    return r
  }
  const host = await openClassroom(dir, fake, transport)
  t.after(async () => { await host.close(); rmSync(dir, { recursive: true }) })
  const { prefix, lessons } = await importLessons(host, '假课堂', 'probability', 'zero')
  const row = await walkLesson(host, prefix, lessons[0], 'probability', 'serious', fake,
    { begin() {}, raw: () => undefined, warnings: () => [], blocked: () => '', trace() {} })
  assert.equal(row.outcome, broken ? 'stuck' : 'finished', JSON.stringify(row.issues))
  assert.equal(row.completed, !broken)
  assert.equal(row.spots.reduce((n, s) => n + s.retries, 0), broken ? RETRIES : 1)
  assert.equal(row.issues.filter(i => i.kind === '输出被拦').length, broken ? 1 + RETRIES : 1)
  if (disconnected) {
    assert.equal(row.issues.filter(i => i.kind === '流中断').length, 1)
    assert.equal(row.issues.filter(i => i.kind === '下课失败').length, 1)
    assert.equal(finishes, 1)
  }
  if (!broken) assert.ok(row.spots.filter(s => !['open', 'finish'].includes(s.key)).every(s => s.passed && s.visibleMs.length))
})

test('续跑只用已经落库的原答恢复旧课，发现回执有偏差就停', async t => {
  mkdirSync(data, { recursive: true })
  const root = mkdtempSync(join(data, '假续跑-'))
  t.after(() => rmSync(root, { recursive: true }))
  const cache = join(root, 'cache')
  mkdirSync(cache)
  let calls = 0, raw: string | undefined
  const records: Trace[] = []
  const fake = {
    async chatStream(req: llm.ChatStreamRequest) {
      raw = ++calls === 1 ? '看这道小题。\n@@META {"quiz":{"stem":"针对这一步，填写所用事件的名称。","answers":["独立事件"]}}' : '没有末行'
      req.onDelta?.(raw)
      return { text: raw, usage: { promptTokens: 1, completionTokens: 1, model: 'fake' }, cached: false, firstTokenMs: 1, ms: 1, finishReason: 'stop', costYuan: 0 }
    },
    async chatJson<T>(req: LlmJsonRequest<T>) {
      return { data: req.validate({ answer: '独立事件' }), usage: { model: 'fake', promptTokens: 1, completionTokens: 1 }, cached: false, costYuan: 0 }
    },
  }
  const host = await openClassroom(join(root, '原课'), fake, fetch)
  const row = await (async () => {
    try {
      const { prefix, lessons } = await importLessons(host, '走查/probability', 'probability', 'zero')
      return await walkLesson(host, prefix, lessons[0], 'probability', 'serious', fake, {
        begin() { raw = undefined }, raw: () => raw ? { text: raw, firstTokenMs: 1, cached: false } : undefined,
        warnings: () => [], blocked: () => '', trace: r => records.push(r as Trace),
      })
    } finally { await host.close() }
  })()
  assert.equal(row.outcome, 'stuck')
  const saved = records.find(t => t.turn)!
  assert.ok(saved?.after)
  const recordings = new Map([[row.session, records]])
  await restore(join(root, '恢复'), cache, flash, 'probability', 'serious', [row], recordings)
  saved.turn!.seq++
  await assert.rejects(restore(join(root, '错回执'), cache, flash, 'probability', 'serious', [row], recordings), /与原回执不同/)
})

test('正式课堂在官方、旧式中转和设置页的中转连接上都只在出题时开思考', async t => {
  mkdirSync(data, { recursive: true })
  for (const connection of ['official', 'legacy', 'custom', 'other']) {
    const dir = mkdtempSync(join(data, '思考开关-'))
    const base = connection === 'official' ? llm.PROVIDERS.deepseek.baseUrl : 'https://relay.example.test/v1'
    const model = connection === 'other' ? 'gpt-test' : connection === 'official' ? flash.model : 'deepseek-v4.1-flash-1017'
    const env = connection === 'legacy' ? { DEEPSEEK_API_KEY: 'test-key', DEEPSEEK_BASE_URL: base, LLM_MODEL: model } :
      { LLM_PROVIDER: connection === 'official' ? 'deepseek' : 'custom', LLM_BASE_URL: base, LLM_API_KEY: 'test-key', LLM_MODEL: model }
    const modes: unknown[] = []
    const host = await openClassroom(dir, { env, async send(url, init) {
      const request = JSON.parse(String(init?.body))
      assert.equal(new URL(String(url)).origin, new URL(base).origin)
      assert.equal(request.model, model)
      modes.push(request.thinking)
      const content = '先看题目的条件。\n@@META {"quiz":{"stem":"写出这种关系的名称。","answers":["相互独立"]}}'
      const packet = (choices: unknown[]) => 'data: ' + JSON.stringify({ choices }) + '\n\n'
      return new Response(packet([{ delta: { reasoning_content: '私有推理样本' } }]) +
        packet([{ delta: { content }, finish_reason: 'stop' }]) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    } }, fetch)
    t.after(async () => { await host.close(); rmSync(dir, { recursive: true }) })
    const { prefix, lessons, json } = await importLessons(host, '思考模式测试', 'probability', 'zero')
    const opened = await json<{ session: { id: string } }>(prefix + '/lessons/' + lessons[0].id + '/sessions', {})
    const path = '/api/lessons/sessions/' + opened.session.id + '/turns'
    const start = await (await host.request(path, { action: 'start' }, 'start')).text()
    assert.match(start, /event: done/)
    assert.doesNotMatch(start, /相互独立|私有推理样本/)
    const hint = await (await host.request(path, { action: 'hint' }, 'hint')).text()
    assert.match(hint, /event: done/)
    assert.deepEqual(modes, connection === 'other' ? [undefined, undefined] : [{ type: 'enabled' }, { type: 'disabled' }])
  }
})
