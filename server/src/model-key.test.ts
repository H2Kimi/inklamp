import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { llm as llmMod } from '@exam/core'
import type { LlmJsonRequest } from '@exam/core'
import { NEED_KEY_MESSAGE } from './errors.ts'
import { trackLlm } from './llm.ts'
import { configureModelKey, modelKeyStore } from './model-key.ts'
import { totalLlmCost } from './repo.ts'
import { streamErrorMessage, streamLlm, withModel } from './lessons/common.ts'
import { FakeLlm, analyzedCourse, setup, tmpDataDir } from './test-helpers.ts'

const SAVED = 'sk-local-saved-1234'
const ENV = 'sk-env-only-5678'
const PATH = '/api/llm/key'

test('模型 Key 保存、重开读取、清除和 Unix 文件权限', (t) => {
  const dir = tmpDataDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'secrets.json')
  const store = modelKeyStore(dir, {})
  assert.deepEqual(store.status(), { source: 'none' })
  assert.throws(() => store.save('错误格式'), /格式不对/)
  store.save(` ${SAVED}\n`)
  assert.deepEqual(store.status(), { source: 'saved', masked: 'sk-…1234' })
  assert.equal(modelKeyStore(dir, {}).key(), SAVED)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  store.save('sk-replaced-9012')
  assert.equal(modelKeyStore(dir, {}).key(), 'sk-replaced-9012')
  store.clear()
  store.clear()
  assert.equal(existsSync(file), false)
  assert.deepEqual(store.status(), { source: 'none' })
})

test('环境变量的 Key 优先，设置接口不可更改磁盘保存的 Key', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  modelKeyStore(s.dataDir, {}).save(SAVED)
  const file = join(s.dataDir, 'secrets.json')
  const before = readFileSync(file)
  let checked = false
  configureModelKey(s.handle.ctx, { DEEPSEEK_API_KEY: ENV }, async (_, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${ENV}`)
    checked = true
    return Response.json({ is_available: false, balance_infos: [{ currency: 'CNY', total_balance: '0.00' }] })
  })
  assert.deepEqual(await s.client.json('GET', PATH, 200), { source: 'environment', masked: 'sk-…5678' })
  await s.client.json('POST', PATH, 409, { json: { key: 'sk-replacement-9012' } })
  await s.client.json('DELETE', PATH, 409)
  assert.deepEqual(readFileSync(file), before)
  assert.deepEqual(await s.client.json('POST', `${PATH}/test`, 200), { available: false, balances: [{ currency: 'CNY', total: '0.00' }] })
  assert.equal(checked, true)
})

test('Key 接口要求登录和同源，保存测试清除都不回显 Key', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  let available = true
  let checks = 0
  configureModelKey(s.handle.ctx, { DEEPSEEK_BASE_URL: 'https://example.test/v1' }, async (input, init) => {
    checks++
    assert.equal(String(input), 'https://example.test/user/balance')
    assert.equal(init?.method, 'GET')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${SAVED}`)
    if (!available) return Response.json({ error: SAVED }, { status: 401 })
    return Response.json({
      is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '1.25' }, { currency: 'USD', total_balance: SAVED }],
      extra: SAVED,
    })
  })

  await s.client.json('GET', PATH, 401, { noCookie: true })
  await s.client.json('POST', PATH, 403, { origin: 'https://example.test', json: { key: SAVED } })
  await s.client.json('POST', `${PATH}/test`, 400)
  const saved = await s.client.post(PATH, { key: SAVED })
  assert.equal(saved.status, 200)
  assert.equal(saved.headers.get('cache-control'), 'no-store')
  const body = await saved.text()
  assert.equal(body.includes(SAVED), false)
  assert.deepEqual(JSON.parse(body), { source: 'saved', masked: 'sk-…1234' })
  assert.deepEqual(await s.client.json('GET', PATH, 200), { source: 'saved', masked: 'sk-…1234' })
  assert.equal((await s.client.json('GET', '/api/health', 200)).llm.configured, true)
  assert.deepEqual(await s.client.json('POST', `${PATH}/test`, 200), { available: true, balances: [{ currency: 'CNY', total: '1.25' }] })
  available = false
  const failed = await s.client.post(`${PATH}/test`)
  assert.equal(failed.status, 400)
  const error = await failed.text()
  assert.match(error, /Key 无效/)
  assert.equal(error.includes(SAVED), false)
  assert.equal(checks, 2)
  assert.deepEqual(await s.client.json('DELETE', PATH, 200), { source: 'none' })
  assert.equal((await s.client.json('GET', '/api/health', 200)).llm.configured, false)
  assert.equal(s.handle.ctx.llm(), null)
})

const requestFor = (step: string) => ({ step, promptVersion: 'test', system: '测试', user: '测试', maxTokens: 5, validate: (data: unknown) => data })

test('保存、替换、清除后，后续模型请求立即使用新状态', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const auth: (string | null)[] = []
  const service = configureModelKey(s.handle.ctx, {}, async (_, init) => {
    auth.push(new Headers(init?.headers).get('Authorization'))
    return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] })
  })
  service.save(SAVED)
  const client = s.handle.ctx.llm()!
  await client.chatJson(requestFor('第一次请求'))
  service.save(ENV)
  await client.chatJson(requestFor('换 Key 后的请求'))
  service.clear()
  await assert.rejects(client.chatJson(requestFor('清除后的请求')), (e: Error & { status?: number; extra?: object }) => {
    assert.match(e.message, /需要模型 Key：到设置页填写/)
    assert.equal(e.status, 503)
    assert.deepEqual(e.extra, { needKey: true })
    return true
  })
  assert.deepEqual(auth, [`Bearer ${SAVED}`, `Bearer ${ENV}`])
})

test('换 Key 时旧请求结算后再重建，继承旧请求的花费', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  let entered!: () => void
  let respond!: () => void
  const sent = new Promise<void>((resolve) => { entered = resolve })
  const responseReady = new Promise<void>((resolve) => { respond = resolve })
  const auth: string[] = []
  const service = configureModelKey(s.handle.ctx, { LLM_BUDGET_YUAN: '0.01' }, async (_, init) => {
    const req = JSON.parse(String(init?.body))
    assert.equal(req.model, 'deepseek-flash')
    assert.deepEqual(req.thinking, { type: 'disabled' })
    auth.push(new Headers(init?.headers).get('authorization') ?? '')
    if (auth.length === 1) {
      entered()
      await responseReady
    }
    return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: { completion_tokens: 9999 } })
  })
  service.save(SAVED)
  const client = s.handle.ctx.llm()!
  const first = client.chatJson(requestFor('旧请求'))
  await sent
  service.save(ENV)
  const second = assert.rejects(client.chatJson(requestFor('新请求')), /这次要用的额度不够/)
  respond()
  assert.ok((await first).costYuan >= 0.01)
  await second
  assert.deepEqual(auth, [`Bearer ${SAVED}`])
})

test('上游错误即使带 Key，任务错误和 llm_calls 也只记录遮住的文本', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const service = configureModelKey(s.handle.ctx, {}, async () => Response.json({ error: { message: `无效 Key ${SAVED}` } }, { status: 401 }))
  service.save(SAVED)
  const { db, now } = s.handle.ctx
  const client = trackLlm(s.handle.ctx.llm()!, db, { now })
  await assert.rejects(client.chatJson(requestFor('出错请求')), (err: Error) => !err.message.includes(SAVED) && err.message.includes('[已隐藏]'))
  const record = String(db.prepare('SELECT error FROM llm_calls').get()?.error)
  assert.ok(record.includes('[已隐藏]'))
  assert.equal(record.includes(SAVED), false)
  assert.equal(totalLlmCost(db), 0)
})


/* ============================== 真实启动路径：configureModelKey 之后课堂和助教要能流式调用 ============================== */

/** 排课和分段计划用的假模型（只在切到真实客户端之前用） */
class PlanFake extends FakeLlm {
  override async chatJson<T>(req: LlmJsonRequest<T>) {
    const user = typeof req.user === 'string' ? req.user : ''
    let raw: unknown
    if (req.step === 'syllabus') {
      const refs = [...user.matchAll(/^(P\d+) (.+?)(?:（又称[^）]*）)?｜/gm)].map((m) => ({ ref: m[1], name: m[2] }))
      raw = {
        chapters: [{
          title: '第一章',
          lessons: refs.map((p, i) => ({ ref: `L${i + 1}`, title: p.name, kind: 'exam', points: [p.ref], prereqs: i ? [`L${i}`] : [], goal: `会做${p.name}`, keywords: [p.name] })),
        }],
      }
    } else if (req.step === 'lesson_plan') {
      const pts = [...user.matchAll(/^(P\d+) (\S+)/gm)].map((m) => m[1])
      raw = {
        segments: [
          { title: '从例子开始', goal: '看懂例子', kind: 'concept', keywords: ['例子'], points: [] },
          { title: '解法', goal: '会算', kind: 'steps', keywords: ['解法'], points: pts },
          { title: '易错点', goal: '避开错误', kind: 'memorize', keywords: ['易错'], points: [] },
        ],
      }
    } else return super.chatJson(req)
    return { data: req.validate(raw), usage: { promptTokens: 10, completionTokens: 10, model: 'fake' }, cached: false, costYuan: 0 }
  }
}

/** 假的 DeepSeek：流式请求回 SSE（分几块），记下每次请求的 Key 和是不是流式 */
function fakeDeepseek(reply: string) {
  const enc = new TextEncoder()
  const seen: { auth: string | null; stream: boolean }[] = []
  const send: typeof fetch = async (_, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    seen.push({ auth: new Headers(init?.headers).get('authorization'), stream: body.stream === true })
    if (!body.stream) return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
    const parts = Array.from(reply).reduce<string[]>((acc, ch, i) => (i % 6 ? (acc[acc.length - 1] += ch, acc) : [...acc, ch]), [])
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(c) {
          for (const p of parts) {
            c.enqueue(enc.encode(`data: ${JSON.stringify({ model: 'deepseek-flash', choices: [{ delta: { content: p } }] })}\n\n`))
            await new Promise((r) => setImmediate(r))
          }
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`))
          c.close()
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    )
  }
  return { send, seen }
}

async function sseEvents(res: Response): Promise<{ event: string; data: any }[]> {
  assert.equal(res.status, 200, `SSE 状态 ${res.status}：${res.status !== 200 ? await res.clone().text() : ''}`)
  return (await res.text())
    .split(/\n\n/)
    .filter((b) => b.trim())
    .map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message', data: JSON.parse(b.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n')) }))
}

test('configureModelKey 之后的客户端能流式调用：设置页保存的 Key 和环境变量的 Key 都行', async (t) => {
  for (const env of [{}, { DEEPSEEK_API_KEY: ENV }] as NodeJS.ProcessEnv[]) {
    const s = await setup({ llm: null })
    t.after(s.cleanup)
    const { send, seen } = fakeDeepseek('你好')
    const service = configureModelKey(s.handle.ctx, env, send)
    if (!env.DEEPSEEK_API_KEY) {
      assert.equal(s.handle.ctx.llm(), null)
      service.save(SAVED)
    }
    const client = streamLlm(s.handle.ctx)
    const deltas: string[] = []
    const r = await client.chatStream({ step: 'lesson_turn', promptVersion: 't', system: 's', messages: [{ role: 'user', content: '开始' }], onDelta: (x) => deltas.push(x) })
    assert.equal(r.text, '你好')
    assert.deepEqual(seen, [{ auth: `Bearer ${env.DEEPSEEK_API_KEY ?? SAVED}`, stream: true }])
    assert.ok(deltas.length >= 1)
  }
})

test('真实启动路径（configureModelKey）：经 HTTP 上一轮课、发一条助教消息，都能流式收到 delta 和 done', async (t) => {
  const s = await setup({ llm: new PlanFake() })
  t.after(s.cleanup)
  const c = s.client
  const { course } = await analyzedCourse(c)
  const C = `/api/courses/${course.id}`
  const lessons = (await c.json('POST', `${C}/syllabus`, 201, { json: {} })).syllabus.chapters.flatMap((ch: any) => ch.lessons)
  // 分段计划先用假模型生成好；之后换成和 main.ts 一样的接法：configureModelKey + 设置页保存 Key
  const open = await c.json('POST', `${C}/lessons/${lessons[0].id}/sessions`, 201, { json: {} })
  const { send, seen } = fakeDeepseek('先看一个例子。代入 $x=1$。\n@@META {"quiz":{"stem":"把三加六，和是多少？","answers":["9"]},"options":["1","2"]}')
  configureModelKey(s.handle.ctx, {}, send).save(SAVED)

  const ev = await sseEvents(await c.post(`/api/lessons/sessions/${open.session.id}/turns`, { action: 'start' }))
  const names = ev.map((e) => e.event)
  assert.equal(names[0], 'student')
  assert.ok(names.filter((n) => n === 'delta').length >= 2, `一轮分几段到达：${names.join(',')}`)
  assert.equal(names.at(-1), 'done')
  const done = ev.at(-1)!.data
  assert.equal(done.turn.text, '先看一个例子。代入 $x=1$。\n\n把三加六，和是多少？')
  assert.deepEqual(done.turn.meta.options, [])
  assert.equal(done.session.gate.phase, 'waiting')
  assert.ok(!ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join('').includes('@@META'))

  const pts = (await c.json('GET', `${C}/points`, 200)).points
  const th = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: course.id, questionId: pts[0].questions[0].id } })
  const tv = await sseEvents(await c.post(`/api/tutor/threads/${th.thread.id}/messages`, { mode: 'guide' }))
  assert.ok(tv.some((e) => e.event === 'delta'))
  assert.equal(tv.at(-1)!.event, 'done')
  assert.ok(seen.length >= 2 && seen.every((x) => x.stream && x.auth === `Bearer ${SAVED}`))
  // 花费照常记进 llm_calls
  assert.ok(totalLlmCost(s.handle.ctx.db) > 0)
})

test('缺 Key 和 Key 无效的提示指向设置页；Key 来自环境变量时说清楚改环境变量', async (t) => {
  assert.equal(NEED_KEY_MESSAGE, '需要模型 Key：到设置页填写')
  const err = new llmMod.LlmHttpError(401, 'HTTP 401：Authentication Fails', false)
  const saved = await setup({ llm: null })
  t.after(saved.cleanup)
  configureModelKey(saved.handle.ctx, {}, fetch).save(SAVED)
  assert.equal(streamErrorMessage(err, saved.handle.ctx).error, '模型 Key 无效（401）：到设置页重新填写')
  await assert.rejects(withModel(() => Promise.reject(err), saved.handle.ctx), /模型 Key 无效（401）：到设置页重新填写/)
  const fromEnv = await setup({ llm: null })
  t.after(fromEnv.cleanup)
  configureModelKey(fromEnv.handle.ctx, { DEEPSEEK_API_KEY: ENV }, fetch)
  assert.match(streamErrorMessage(err, fromEnv.handle.ctx).error, /环境变量 DEEPSEEK_API_KEY/)
})
