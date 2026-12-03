/**
 * M2 合并后补的后端部分和验收发现的问题：花费上限能改、额度不够的报错字段、中转站地址补 /v1、
 * 分析和识别报价按所选服务商、识别报价的缓存键、删课清 AI 解答、助教看得到 AI 解答和矩阵答案的形状。
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { llm as llmMod, vision } from '@exam/core'
import type { LlmJsonRequest } from '@exam/core'
import { configureModelKey, modelKeyStore } from './model-key.ts'
import { modelSettings } from './llm.ts'
import { insertLlmCall, setMeta } from './repo.ts'
import { solutionKey } from './solutions.ts'
import { streamErrorMessage } from './lessons/common.ts'
import { FakeLlm, PAPER_A, PAPER_B, analyzedCourse, setup } from './test-helpers.ts'

const KEY = 'sk-test-relay-key-1234'
const QWEN = 'sk-qwen-test-key-5678'

const completion = (content: string, usage = { prompt_tokens: 100, completion_tokens: 100 }) =>
  Response.json({ model: 'm', choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage })

/** 把一组设置（不经过测试）直接存成已保存的 Key：模拟学生之前在设置页保存过 */
function saveCredential(dataDir: string, input: Parameters<typeof modelSettings>[0], key: string) {
  modelKeyStore(dataDir, {}).saveCredential({ ...modelSettings(input, key), key })
}

/* ============================== 花费上限 ============================== */

test('花费上限：设置页能改（存在数据目录，重开照样在），立即对模型请求生效；环境变量设的改不了', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const c = s.client
  let requests = 0
  const send: typeof fetch = async () => {
    requests++
    return completion('{"ok":1}')
  }
  const service = configureModelKey(s.handle.ctx, {}, send)
  const b0 = await c.json('GET', '/api/llm/budget', 200)
  assert.deepEqual(b0, { budgetYuan: 2, spentYuan: 0, source: 'default', editable: true, defaultYuan: 2, minYuan: 0.01, maxYuan: 500 })

  // 改小：之后的请求按新上限预留（输出按 4096 预留约 ¥0.033，放不下）
  service.save(KEY)
  assert.equal((await c.json('PUT', '/api/llm/budget', 200, { json: { budgetYuan: 0.01 } })).budgetYuan, 0.01)
  const req = { step: 'x', promptVersion: 'v', system: 's', user: 'u', validate: (d: unknown) => d } satisfies LlmJsonRequest<unknown>
  await assert.rejects(s.handle.ctx.llm()!.chatJson(req), (e: unknown) => {
    assert.ok(e instanceof llmMod.BudgetExceededError)
    assert.equal(e.message, '这次要用的额度不够（已花 ¥0 / 上限 ¥0.01）')
    // 课堂、助教的报错带上「调高上限」要用的字段
    assert.deepEqual(streamErrorMessage(e, s.handle.ctx), {
      error: '这次要用的额度不够（已花 ¥0 / 上限 ¥0.01）', budget: true, spentYuan: 0, budgetYuan: 0.01, budgetEditable: true, neededYuan: 0.0328,
    })
    return true
  })
  assert.equal(requests, 0)
  // 调高上限：同样的请求马上能发
  const up = await c.json('PUT', '/api/llm/budget', 200, { json: { budgetYuan: 5 } })
  assert.equal(up.budgetYuan, 5)
  assert.equal(up.source, 'saved')
  await s.handle.ctx.llm()!.chatJson(req)
  assert.equal(requests, 1)
  const health = await c.json('GET', '/api/health', 200)
  assert.equal(health.llm.budgetYuan, 5)
  assert.equal(health.llm.budgetEditable, true)
  assert.equal(health.llm.provider, 'deepseek')
  assert.equal(health.llm.providerName, 'DeepSeek')

  // 不合法的金额
  for (const bad of [-1, 0, 1000, 'x', undefined]) await c.json('PUT', '/api/llm/budget', 400, { json: { budgetYuan: bad } })
  // 重开 Inklamp：上限还是 5
  configureModelKey(s.handle.ctx, {}, send)
  assert.equal((await c.json('GET', '/api/llm/budget', 200)).budgetYuan, 5)
  assert.equal(s.handle.ctx.llmInfo.budgetYuan, 5)
  // null 回到默认
  assert.equal((await c.json('PUT', '/api/llm/budget', 200, { json: { budgetYuan: null } })).source, 'default')

  // 环境变量设的：设置页改不了，报错里 budgetEditable 为 false
  configureModelKey(s.handle.ctx, { LLM_BUDGET_YUAN: '0.3' }, send)
  const env = await c.json('GET', '/api/llm/budget', 200)
  assert.equal(env.source, 'environment')
  assert.equal(env.editable, false)
  assert.equal(env.budgetYuan, 0.3)
  assert.match((await c.json('PUT', '/api/llm/budget', 409, { json: { budgetYuan: 5 } })).error, /启动设置/)
  assert.equal((await c.json('GET', '/api/health', 200)).llm.budgetEditable, false)
  assert.equal(streamErrorMessage(new llmMod.BudgetExceededError(0.3, 0.3), s.handle.ctx).budgetEditable, false)
})

test('花费明细按「分析资料、课堂、助教、照片与复习用途」归组', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const rec = (step: string, cost: number) => insertLlmCall(s.handle.ctx.db, {
    at: new Date().toISOString(), step, model: 'deepseek:deepseek-flash', cached: false, ok: true,
    promptTokens: 1, completionTokens: 1, cachedPromptTokens: 0, costYuan: cost, ms: 1,
  })
  rec('extract_paper', 0.01)
  rec('merge_points', 0.02)
  rec('syllabus', 0.01)
  rec('lesson_turn', 0.003)
  rec('lesson_finish', 0.001)
  rec('past_solution', 0.004)
  rec('tutor_turn', 0.002)
  rec('vision_page', 0.008)
  rec('vision_page#2', 0.008)
  for (const step of ['photo_rubric', 'photo_grade', 'mock_key', 'self_test', 'one_page', 'recall_match', 'public_facts:history']) rec(step, 0.001)
  rec('连接测试', 0)
  const usage = await s.client.json('GET', '/api/llm/usage', 200)
  assert.deepEqual(usage.groups, [
    { key: 'paper', label: '分析资料', calls: 3, costYuan: 0.04 },
    { key: 'lesson', label: '上课', calls: 2, costYuan: 0.004 },
    { key: 'tutor', label: '助教', calls: 1, costYuan: 0.002 },
    { key: 'mock', label: '模拟冲刺', calls: 1, costYuan: 0.001 },
    { key: 'sheet', label: '自测单', calls: 1, costYuan: 0.001 },
    { key: 'onepage', label: '一页纸', calls: 1, costYuan: 0.001 },
    { key: 'vision', label: '照片识别', calls: 4, costYuan: 0.018 },
    { key: 'solution', label: '看答案', calls: 1, costYuan: 0.004 },
    { key: 'recall', label: '考后回忆', calls: 1, costYuan: 0.001 },
    { key: 'public', label: '公共课', calls: 1, costYuan: 0.001 },
    { key: 'other', label: '其他', calls: 1, costYuan: 0 },
  ])
})

/* ============================== 中转站地址 ============================== */

test('中转站只填域名时补 /v1（两种协议）；填了完整接口照填的；预设服务商和已保存的设置不猜', async (t) => {
  const custom = (baseUrl: string, protocol: 'openai' | 'anthropic' = 'openai', guess = true) =>
    modelSettings({ provider: 'custom', protocol, baseUrl, model: 'gpt-4o-mini' }, KEY, false, guess).baseUrl
  assert.equal(custom('https://relay.example.com'), 'https://relay.example.com/v1')
  assert.equal(custom('https://relay.example.com/', 'anthropic'), 'https://relay.example.com/v1')
  assert.equal(custom('https://relay.example.com/chat/completions'), 'https://relay.example.com')
  assert.equal(custom('https://relay.example.com/v1/messages', 'anthropic'), 'https://relay.example.com/v1')
  assert.equal(custom('https://relay.example.com/api'), 'https://relay.example.com/api')
  assert.equal(custom('https://relay.example.com', 'openai', false), 'https://relay.example.com', '读已保存的设置不猜')
  assert.equal(modelSettings({ provider: 'deepseek' }, KEY, false, true).baseUrl, 'https://api.deepseek.com', '预设服务商不改')

  // 经设置页测试：请求真的发到 /v1/chat/completions
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const urls: string[] = []
  configureModelKey(s.handle.ctx, {}, async (input) => {
    urls.push(String(input))
    throw new TypeError('fetch failed')
  })
  await s.client.json('POST', '/api/llm/model/test', 502, {
    json: { key: KEY, provider: 'custom', protocol: 'openai', baseUrl: 'https://relay.example.com', model: 'gpt-4o-mini' },
  })
  assert.deepEqual(urls, ['https://relay.example.com/v1/chat/completions'])
})

/* ============================== 报价按服务商 ============================== */

test('「开始分析」报价按当前服务商和型号取价；设置页标出价格按估算和每页识别价', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const c = s.client
  const course = await c.createCourse()
  await c.upload(course.id, [{ name: '2022-2023期末A卷.txt', data: PAPER_A }], 'past_paper')
  const quote = async () => (await c.json('GET', `/api/courses/${course.id}/analyze/quote`, 200)).expectedYuan as number
  const none = await quote()
  assert.ok(none > 0)

  saveCredential(s.dataDir, { provider: 'qwen' }, QWEN)
  configureModelKey(s.handle.ctx, {}, async () => completion('{}'))
  const qwen = await quote()
  assert.ok(qwen > 0 && qwen < none / 3, `通义（¥0.2/¥2）比 DeepSeek（¥2/¥8）便宜：${qwen} vs ${none}`)
  const qd = await c.json('GET', '/api/llm/model', 200)
  assert.equal(qd.providerName, '通义千问（百炼）')
  assert.equal(qd.priceEstimated, false)
  assert.ok(qd.visionYuanPerPage > 0 && qd.visionYuanPerPage < 0.008)

  saveCredential(s.dataDir, { provider: 'glm' }, 'abcdef.ghijkl')
  configureModelKey(s.handle.ctx, {}, async () => completion('{}'))
  assert.equal(await quote(), 0, '智谱的预设型号免费')

  saveCredential(s.dataDir, { provider: 'custom', protocol: 'openai', baseUrl: 'https://relay.example.com/v1', model: 'some-relay-model', visionModel: null }, KEY)
  configureModelKey(s.handle.ctx, {}, async () => completion('{}'))
  const relay = await quote()
  assert.ok(relay > none && relay < 2, `陌生型号按兜底价估，但一份卷子不会超过默认上限：${relay}`)
  const rd = await c.json('GET', '/api/llm/model', 200)
  assert.equal(rd.priceEstimated, true)
  assert.equal(rd.visionYuanPerPage, null)
})

/* ============================== 识别报价的缓存键 ============================== */

function jpeg(tag: number, width = 1050, height = 1500): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([255, 216, 255, 192, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 17, tag, 255, 217])
}

function photoForm(images: Uint8Array<ArrayBuffer>[]) {
  const form = new FormData()
  form.set('name', '合成样卷')
  form.set('role', 'past_paper')
  images.forEach((img, i) => {
    form.append('file', new Blob([img], { type: 'image/jpeg' }), `原图${i}.jpg`)
    form.append('image', new Blob([img], { type: 'image/jpeg' }), `页面${i}.jpg`)
  })
  return form
}

test('识别报价按所选看图模型的单价，并和实际识别用同一个缓存键：识别过的页不再收钱', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const c = s.client
  const { id } = await c.createCourse()
  const image = jpeg(1)
  const { sources } = await c.json('POST', `/api/courses/${id}/sources/photos`, 201, { form: photoForm([image]) })
  const path = `/api/courses/${id}/sources/${sources[0].id}`
  const deepseekQuote = (await c.json('GET', `${path}/vision/quote`, 200)).expectedYuan as number

  saveCredential(s.dataDir, { provider: 'qwen' }, QWEN)
  let requests = 0
  configureModelKey(s.handle.ctx, {}, async (input, init) => {
    requests++
    const body = JSON.parse(String(init?.body))
    assert.equal(String(input), 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
    assert.equal(body.model, 'qwen3.5-flash')
    return completion(JSON.stringify({ text: '## 一、计算题（每题5分，共5分）\n1. 求 $1+1$。' }))
  })
  const before = await c.json('GET', `${path}/vision/quote`, 200)
  assert.equal(before.cachedCalls, 0)
  assert.ok(before.expectedYuan > 0 && before.expectedYuan < deepseekQuote, `按通义的单价：${before.expectedYuan} vs ${deepseekQuote}`)
  const { job } = await c.json('POST', `${path}/vision/start`, 202, { json: { quote: before.quote, double: false, again: false } })
  assert.equal((await c.waitJob(job.id)).status, 'done')
  assert.equal(requests, 1)
  // 重新识别：报价里这页走缓存，不收钱；「认两遍」只算第二遍
  const again = await c.json('GET', `${path}/vision/quote?again=1`, 200)
  assert.equal(again.cachedCalls, 1)
  assert.equal(again.expectedYuan, 0)
  const twice = await c.json('GET', `${path}/vision/quote?again=1&double=1`, 200)
  assert.equal(twice.estimatedCalls, 2)
  assert.equal(twice.cachedCalls, 1)
  // 报价后换了看图模型：价格和缓存都变了，旧报价不能用
  saveCredential(s.dataDir, { provider: 'deepseek' }, 'sk-deepseek-key-9012')
  configureModelKey(s.handle.ctx, {}, async () => completion('{}'))
  assert.match((await c.json('POST', `${path}/vision/start`, 409, { json: { quote: again.quote, double: false, again: true } })).error, /重新报价/)
})

test('DeepSeek 的缓存键和 M1 一样：升级后重新接上 Key，以前识别过的页照样命中', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const c = s.client
  const { id } = await c.createCourse()
  const image = jpeg(1)
  const { sources } = await c.json('POST', `/api/courses/${id}/sources/photos`, 201, { form: photoForm([image]) })
  const path = `/api/courses/${id}/sources/${sources[0].id}`
  // M1 写下的缓存（键里没有服务商）
  const req = vision.visionRequest(image, 1)
  await new llmMod.FileCache(join(s.dataDir, 'cache', 'llm')).set({
    key: vision.visionCacheKey(req), step: req.step, promptVersion: req.promptVersion, model: 'deepseek-flash', createdAt: new Date().toISOString(),
    raw: { text: '## 一、计算题\n1. 求 $1+1$。' }, usage: { promptTokens: 1, completionTokens: 1, model: 'deepseek-flash' }, costYuan: 0.008,
  })
  saveCredential(s.dataDir, { provider: 'deepseek' }, 'sk-deepseek-key-9012')
  let requests = 0
  configureModelKey(s.handle.ctx, {}, async () => {
    requests++
    return completion('{}')
  })
  const q = await c.json('GET', `${path}/vision/quote`, 200)
  assert.equal(q.cachedCalls, 1)
  assert.equal(q.expectedYuan, 0)
  const { job } = await c.json('POST', `${path}/vision/start`, 202, { json: { quote: q.quote, double: false, again: false } })
  assert.equal((await c.waitJob(job.id)).status, 'done')
  assert.equal(requests, 0, '实际识别也命中了 M1 的缓存')
})

/* ============================== 删课、AI 解答、助教 ============================== */

class StreamFake extends FakeLlm {
  streams: { step: string; content: string }[] = []
  async chatStream(req: llmMod.ChatStreamRequest): Promise<llmMod.ChatStreamResult> {
    this.streams.push({ step: req.step, content: String(req.messages[0]?.content ?? '') })
    const text = req.step === 'past_solution' ? '1. 移项。\n2. 求逆。\n\n答案：$X=E$' : '讲解。\n@@META {"remember":{"kind":"misconception","text":"猜的错因"}}'
    req.onDelta?.(text)
    return { text, usage: { promptTokens: 10, completionTokens: 10, model: 'fake' }, cached: false, costYuan: 0.001, finishReason: 'stop', firstTokenMs: 1, ms: 1 }
  }
}

test('删课时连 AI 解答一起删；助教拿到练习页的 AI 解答，矩阵答案写明几行几列，学生没写字时不记错因', async (t) => {
  const fake = new StreamFake()
  const s = await setup({ llm: fake })
  t.after(s.cleanup)
  const c = s.client
  const { course } = await analyzedCourse(c, [['2022-2023期末A卷.txt', PAPER_A], ['2023-2024期末A卷.txt', PAPER_B]])
  const qs = (await c.json('GET', `/api/courses/${course.id}/questions`, 200)).questions
  const url = (qid: string) => `/api/courses/${course.id}/questions/${encodeURIComponent(qid)}/solution`
  // 找一道程序算不出来、要模型写解答的往年题
  let q: { id: string } | undefined
  for (const x of qs) if ((await c.json('GET', url(x.id), 200)).canGenerate) { q = x; break }
  assert.ok(q)
  await c.req('POST', url(q.id), { json: {} }).then((r) => r.text())
  const db = s.handle.ctx.db
  const meta = (prefix: string) => db.prepare('SELECT key FROM meta WHERE substr(key, 1, ?) = ?').all(prefix.length, prefix) as { key: string }[]
  assert.equal(meta(`solution:${course.id}:`).length, 1)

  // 助教：上下文里有练习页的 AI 解答；矩阵答案写成 3 行 2 列
  await c.json('POST', `/api/courses/${course.id}/attempts`, 201, {
    json: { questionId: q.id, correct: false, confidence: 'maybe', seconds: 60, cause: 'calc_slip', input: '1,1;1,1;1,1' },
  })
  const th = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: course.id, questionId: q.id } })
  const done = await c.req('POST', `/api/tutor/threads/${th.thread.id}/messages`, { json: { mode: 'explain' } }).then((r) => r.text())
  assert.doesNotMatch(done, /"remembered"/, '学生只点了「直接讲」：不记错因')
  const ctxText = fake.streams.filter((x) => x.step === 'tutor_turn').at(-1)!.content
  assert.match(ctxText, /练习页上的 AI 解答/)
  assert.match(ctxText, /答案：\$X=E\$/)
  assert.match(ctxText, /（3 行 2 列）/)
  assert.match(ctxText, /原因：计算失误/)
  assert.equal((await c.json('GET', `/api/courses/${course.id}/memory`, 200)).facts.length, 0)

  // 别的课的解答不受影响
  setMeta(db, solutionKey('other-course', q.id), '{}')
  await c.json('DELETE', `/api/courses/${course.id}`, 200)
  assert.equal(meta(`solution:${course.id}:`).length, 0, '删课后 meta 里没有这门课的 AI 解答')
  assert.equal(meta('solution:other-course:').length, 1)
})

test('没有原卷或考点也能记考后回忆，复习单和模拟卷只提示去资料页分析', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const course = await s.client.createCourse('自编资料课')
  const url = `/api/courses/${course.id}`
  for (const page of ['sheet', 'onepage']) {
    const r = await s.client.json('GET', `${url}/${page}`, 200)
    assert.equal(r.ready, false)
    assert.match(r.notReadyReason, /资料页.*开始分析/)
    assert.doesNotMatch(r.notReadyReason, /往年卷/)
  }
  const mock = await s.client.json('POST', `${url}/mocks`, 400, { json: { length: 'quick' } })
  assert.match(mock.error, /资料页.*开始分析/)
  assert.doesNotMatch(mock.error, /往年卷/)
  const recalled = await s.client.json('PUT', `${url}/afterexam/recall`, 200, { json: { notes: '记得考了矩阵' } })
  assert.equal(recalled.recall.notes, '记得考了矩阵')
})
