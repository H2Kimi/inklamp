import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { extract } from '../index.ts'
import { configureModelKey, modelKeyStore } from '../../../../server/src/model-key.ts'
import { trackLlm, trackedStream, streamCapable } from '../../../../server/src/llm.ts'
import { analyzedCourse, setup } from '../../../../server/src/test-helpers.ts'
import { effectiveView } from '../../../../server/src/analysis.ts'
import { generateQuestions } from '../../../../server/src/qgen/service.ts'
import { listGen } from '../../../../server/src/qgen/store.ts'
import { discoverLocalModels, LOCAL_PROVIDERS, providerPreset } from './index.ts'

const path = '/api/llm/model'
const selection = { provider: 'ollama', model: '复习:2b' } as const
const cloud = { LLM_PROVIDER: 'openai', LLM_API_KEY: 'sk-proj-fake-for-local-tests' }
const quiz = { title: '加法', checks: [{ question: '2 加 2 是多少？', answer: '4' }] }

/** 实际监听随机端口。在传输边界先记录并核对生产地址，再把请求交给假服务器。 */
async function fakeModels(t: TestContext) {
  const calls: { url: string; headers: Headers; redirect?: string }[] = []
  const chats: { model: string; system: string; user: string }[] = []
  const fake = { weak: false, redirectList: false, badPairs: false, repeatedDraft: false }
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/ollama/api/tags') return res.end(JSON.stringify({ models: [
      { name: selection.model }, { model: selection.model }, { name: '远端:cloud' }, { name: '云', remote_host: 'cloud.example' },
    ] }))
    if (req.url?.endsWith('/models')) {
      if (fake.redirectList) { res.writeHead(302, { Location: '/unexpected' }); return res.end() }
      return res.end(JSON.stringify({ data: [{ id: '目录/小模型 Q4.gguf' }, { id: 'text-embedding-small' }, {}] }))
    }
    if (!req.url?.endsWith('/v1/chat/completions')) { res.writeHead(404); return res.end() }
    let text = ''
    for await (const chunk of req) text += chunk
    const { model, messages, stream } = JSON.parse(text)
    const system: string = messages[0].content
    const user: string = messages[1].content
    chats.push({ model, system, user })
    if (stream) {
      res.setHeader('content-type', 'text/event-stream')
      const chunk = { model, choices: [{ delta: { content: '可以。' }, finish_reason: 'stop' }] }
      return res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')
    }
    let answer: unknown = { ok: true }
    if (system.includes('写一道课堂检查题')) answer = fake.weak ? '随便聊聊' : quiz
    else if (system.startsWith('判断一份大学课程资料')) answer = { role: 'textbook' }
    else if (system.startsWith('找出所给条目')) {
      const ids: string[] = JSON.parse(user).map((e: { id: string }) => e.id)
      const pairs = [['q2', 'q1'], ['C2', 'C1'], ['N2', 'N1']].filter(([a, b]) => ids.includes(a) && ids.includes(b))
      if (fake.repeatedDraft && ids.includes('P1') && user.includes('这道只是换说法')) pairs.push(['N1', 'P1'])
      answer = { pairs: fake.badPairs ? [['不存在', 'q1']] : pairs }
    } else if (system.startsWith('整理大学课程复习知识点')) {
      answer = { groups: [{ name: '向量的长度', existing: null, members: JSON.parse(user).candidates.map((c: { id: string }) => c.id) }] }
    } else if (user.includes('## 要归类的题目')) {
      answer = { newPoints: [{ ref: 'N1', name: '题目归类', aliases: [] }], assign: Object.fromEntries([...user.matchAll(/^(q\d+) \[/gm)].map((m) => [m[1], 'N1'])) }
    } else if (user.startsWith('# 出题')) {
      const stems = fake.repeatedDraft ? [messages.length === 2 ? '这道只是换说法的往年题。' : '两个可逆矩阵的乘积可逆。']
        : ['单位矩阵的行列式一定等于一。', '单位阵的行列式值一定是一。']
      answer = { questions: stems.map((stem) => ({ stem, answer: '对' })) }
    }
    res.end(JSON.stringify({ model, choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 8 } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origins = new Map([...LOCAL_PROVIDERS, 'openai' as const].map((id) => [new URL(providerPreset(id).baseUrl).origin, id]))
  const send: typeof fetch = (input, init) => {
    const url = new URL(String(input))
    calls.push({ url: url.href, headers: new Headers(init?.headers), redirect: init?.redirect })
    const provider = origins.get(url.origin)
    assert.ok(provider)
    return fetch(`http://127.0.0.1:${address.port}/${provider}${url.pathname}`, init)
  }
  return { calls, chats, fake, send }
}

test('发现仅访问三个固定回环地址，识别两种清单并忽略输入地址、重定向及离线服务', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const f = await fakeModels(t)
  configureModelKey(s.handle.ctx, {}, f.send)
  const found = await s.client.json('POST', path + '/discover', 200, { json: { host: '192.0.2.1', port: 55 } })
  assert.deepEqual(found.models, [selection, { provider: 'lmstudio', model: '目录/小模型 Q4.gguf' }, { provider: 'llamacpp', model: '目录/小模型 Q4.gguf' }])
  assert.deepEqual(f.calls.map((c) => c.url).sort(), [
    'http://127.0.0.1:11434/api/tags', 'http://127.0.0.1:1234/v1/models', 'http://127.0.0.1:8080/v1/models',
  ])
  assert.ok(f.calls.every((c) => c.redirect === 'error' && ![...c.headers].length))
  for (const baseUrl of ['http://localhost:11434/v1', 'http://127.0.0.1:42/v1', 'https://example.test']) {
    await s.client.json('POST', path + '/test', 400, { json: { ...selection, baseUrl } })
  }
  await s.client.json('POST', path + '/test', 400, { json: { ...selection, key: cloud.LLM_API_KEY } })
  await s.client.json('POST', path + '/discover', 403, { origin: 'https://example.test' })
  assert.equal(f.calls.length, 3)
  f.fake.redirectList = true
  assert.deepEqual(await discoverLocalModels(f.send), [selection])
  assert.deepEqual(await discoverLocalModels(async () => { throw new Error('离线') }), [])
})

test('Ollama 只开放兼容清单时在原端口重试，其他两个端口各访问一次', async () => {
  const asked: string[] = []
  const result = await discoverLocalModels(async (input, opts) => {
    const url = String(input)
    asked.push(url)
    assert.equal(opts?.redirect, 'error')
    if (url.endsWith('/api/tags')) return new Response(null, { status: 404 })
    return Response.json({ data: url.includes(':11434/') ? [{ id: '兼容模型' }] : [] })
  })
  assert.deepEqual(result, [{ provider: 'ollama', model: '兼容模型' }])
  assert.deepEqual(asked.sort(), ['http://127.0.0.1:11434/api/tags', 'http://127.0.0.1:11434/v1/models',
    'http://127.0.0.1:1234/v1/models', 'http://127.0.0.1:8080/v1/models'])
})

test('三个本机预设无需密钥，连接和课堂小测各发一次，失败提示后仍能保存和重开', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const f = await fakeModels(t)
  configureModelKey(s.handle.ctx, { LLM_BUDGET_YUAN: '0' }, f.send)
  for (const provider of LOCAL_PROVIDERS) {
    const draft = { ...selection, provider }
    const checked = await s.client.json('POST', path + '/test', 200, { json: draft })
    assert.equal(checked.classroomReady, true)
    await s.client.json('POST', path, 409, { json: { ...draft, model: '另一型号', verification: checked.verification } })
    f.fake.weak = true
    const weak = await s.client.json('POST', path + '/test', 200, { json: draft })
    assert.equal(weak.classroomReady, false)
    assert.equal(weak.available, true)
    await s.client.json('POST', path, 200, { json: { ...draft, verification: weak.verification } })
    assert.equal(modelKeyStore(s.dataDir, {}).credential()?.provider, provider)
    assert.equal((await s.client.json('GET', '/api/health', 200)).llm.configured, true)
    f.fake.weak = false
    assert.equal((await s.client.json('POST', path + '/test', 200, { json: {} })).classroomReady, true)
  }
  assert.equal(f.calls.length, 18)
  assert.ok(f.calls.every((c) => !c.headers.has('authorization')))
  const db = s.handle.ctx.db
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM llm_calls WHERE cached=0 AND cost_yuan=0').get()?.n, 18)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM llm_calls WHERE ok=0').get()?.n, 3)
  configureModelKey(s.handle.ctx, {}, f.send)
  assert.equal((await s.client.json('GET', path, 200)).provider, 'llamacpp')
  await s.client.json('DELETE', path, 200)
  assert.equal(s.handle.ctx.llm(), null)
})

test('混合默认关闭；实走上传、两种考点归并与出题，保留每题归属、资料出处和云端评分', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const { course } = await analyzedCourse(s.client)
  const ctx = s.handle.ctx
  const f = await fakeModels(t)
  configureModelKey(ctx, cloud, f.send)
  const url = path + '/hybrid'
  assert.deepEqual(await s.client.json('GET', url, 200), { enabled: false, selection: null })
  await s.client.json('PUT', url, 409, { json: { enabled: true, ...selection } })
  const checked = await s.client.json('POST', path + '/test', 200, { json: selection })
  await s.client.json('PUT', url, 200, { json: { enabled: true, ...selection, verification: checked.verification } })
  configureModelKey(ctx, cloud, f.send)
  assert.deepEqual(await s.client.json('GET', url, 200), { enabled: true, selection })
  const upload = await s.client.upload(course.id, [{ name: '第一份.txt', data: '复向量构成线性空间。' }])
  assert.equal((await upload.json()).sources[0].role, 'textbook')
  const context = { now: ctx.now, courseId: course.id }
  const routed = trackLlm(ctx.llm()!, ctx.db, context)
  const view = effectiveView(ctx.db, course.id)
  const paper = view.papers[0]
  const questions = paper.questions.slice(0, 2).map((q, i) => ({ ...q, id: `question-${i}`, stem: ['求向量的长度。', '求这一向量的模。'][i] }))
  const merged = await extract.mergePoints(routed, [{ ...paper, questions }], { granularity: false })
  assert.equal(merged.points.length, 1)
  assert.deepEqual(merged.points[0].questionIds.sort(), ['question-0', 'question-1'])
  assert.doesNotMatch(f.chats.find((c) => c.user.includes('## 要归类的题目'))!.user, /^q2 \[/m)
  const materials = await extract.mergeMaterialPoints(routed, ['向量的长度', '向量的模'].map((name, i) => ({
    name, aliases: [], refs: [{ role: 'notes', sourceId: 'notes', page: i + 1 }],
  })))
  assert.deepEqual(materials[0].refs.map((r) => r.page).sort(), [1, 2])
  const pointId = view.points[0].id
  const questionsOut = await generateQuestions(ctx, course, { pointId, response: 'true_false', count: 2, score: 1 })
  assert.equal(questionsOut.length, 1)
  assert.equal(listGen(ctx.db, course.id, pointId).length, 1)
  f.fake.repeatedDraft = true
  const next = await generateQuestions(ctx, course, { pointId, response: 'true_false', count: 1, score: 1 })
  assert.equal(next[0].stem, '两个可逆矩阵的乘积可逆。')
  assert.equal(f.chats.filter((c) => c.user.startsWith('# 出题')).length, 3, '这一批的重复题让云端重出了一次')
  for (const step of ['lesson_plan', 'mock_grade', 'photo_grade']) {
    await routed.chatJson({ step, promptVersion: 'test-v1', system: '只输出对象。', user: step, validate: (raw) => raw })
  }
  for (const step of ['lesson_turn', 'tutor_turn']) {
    await trackedStream(streamCapable(ctx.llm())!, ctx.db, context, { step, promptVersion: 'test-v1', system: '简短回答。',
      messages: [{ role: 'user', content: '开始' }] })
  }
  const logged = ctx.db.prepare('SELECT step, model, cost_yuan FROM llm_calls WHERE course_id=? AND model LIKE ?').all(course.id, '%:%')
  for (const step of ['dedup_points', 'dedup_questions', 'classify_source']) {
    assert.ok(logged.some((r) => r.step === step && r.model === 'ollama:' + selection.model && r.cost_yuan === 0), step)
  }
  for (const step of ['merge_material', 'merge_points', 'mock_question', 'mock_grade', 'photo_grade', 'lesson_plan', 'lesson_turn', 'tutor_turn']) {
    assert.ok(logged.some((r) => r.step === step && r.model === 'openai:gpt-4.1-mini'), step)
    assert.ok(!logged.some((r) => r.step === step && String(r.model).startsWith('ollama:')))
  }
  assert.ok(f.calls.filter((c) => c.url.startsWith('http:')).every((c) => !c.headers.has('authorization')))
  assert.equal((await s.client.json('PUT', url, 200, { json: { enabled: false } })).enabled, false)
  const localCount = f.calls.filter((c) => c.url.startsWith('http:')).length
  await routed.chatJson({ step: 'classify_source', promptVersion: 'test-v1', system: '分类。', user: '第二份资料', validate: (raw) => raw })
  assert.equal(f.calls.filter((c) => c.url.startsWith('http:')).length, localCount)
  assert.equal(f.chats.at(-1)?.model, 'gpt-4.1-mini')
})

test('本机去重回答越界时保留全部资料，未接上云端时不能开启混合', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const f = await fakeModels(t)
  configureModelKey(s.handle.ctx, {}, f.send)
  await s.client.json('PUT', path + '/hybrid', 409, { json: { enabled: true, ...selection } })
  configureModelKey(s.handle.ctx, cloud, f.send)
  const checked = await s.client.json('POST', path + '/test', 200, { json: selection })
  await s.client.json('PUT', path + '/hybrid', 200, { json: { enabled: true, ...selection, verification: checked.verification } })
  f.fake.badPairs = true
  const groups = await extract.mergeMaterialPoints(s.handle.ctx.llm()!, ['矩阵转置', '矩阵迹'].map((name, i) => ({
    name, aliases: [], refs: [{ role: 'notes', sourceId: 'notes', page: i + 1 }],
  })))
  assert.equal(groups[0].refs.length, 2)
  assert.equal(JSON.parse(f.chats.at(-1)!.user).candidates.length, 2)
  const calls = s.handle.ctx.db.prepare("SELECT model, ok FROM llm_calls WHERE step='dedup_points'").all()
  assert.deepEqual(calls.map((r) => [r.model, r.ok]), [['ollama:' + selection.model, 0]])
})
