import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { createApp } from './app.ts'
import { FakeLlm, PAPER_A, PAPER_B, PAPER_C, TestClient, analyzedCourse, setup, testConfig, tmpDataDir } from './test-helpers.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** 把 SSE 文本拆成事件 */
function parseSse(text: string): { event: string; data: any }[] {
  return text
    .split('\n\n')
    .filter((b) => b.trim())
    .map((block) => {
      const ev = /^event: (.*)$/m.exec(block)?.[1] ?? 'message'
      const data = block
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n')
      return { event: ev, data: data ? JSON.parse(data) : null }
    })
}

test('分析任务：提取 → 归并 → 统计，结果落库，SSE 推送进度', async () => {
  const s = await setup()
  const c = s.client
  try {
    const course = await c.createCourse('线性代数', { examAt: '2027-01-10' })
    await c.upload(course.id, [{ name: '2022-2023期末A卷.txt', data: PAPER_A }], 'past_paper')
    await c.upload(course.id, [{ name: '2023-2024期末A卷.txt', data: PAPER_B }], 'past_paper')
    await c.upload(course.id, [{ name: '复习重点.txt', data: '必考：行列式' }], 'outline')

    // 卡住第一次模型调用，先连上 SSE 再放行
    const gate = deferred()
    s.llm.before = (_req, n) => (n === 1 ? gate.promise : undefined)
    const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: { firstMergeSamples: 1 } })
    assert.equal(job.status, 'running')
    assert.deepEqual(
      job.steps.map((x: { key: string }) => x.key.replace(/:.*/, '')),
      ['extract', 'extract', 'merge', 'stats'],
    )
    // 有任务在跑时不能再开一个
    await c.json('POST', `/api/courses/${course.id}/analyze`, 409, { json: {} })

    const resP = c.get(`/api/jobs/${job.id}/events`)
    setTimeout(() => gate.resolve(), 20)
    const res = await resP
    assert.equal(res.headers.get('content-type'), 'text/event-stream')
    const events = parseSse(await res.text())
    assert.equal(events[0].event, 'snapshot')
    assert.equal(events[0].data.id, job.id)
    const stepDone = events.filter((e) => e.event === 'step' && e.data.status === 'done').map((e) => e.data.key.replace(/:.*/, ''))
    assert.deepEqual(stepDone, ['extract', 'extract', 'merge', 'stats'])
    const last = events[events.length - 1]
    assert.equal(last.event, 'job')
    assert.equal(last.data.status, 'done')

    const done = await c.waitJob(job.id)
    assert.equal(done.status, 'done')
    assert.deepEqual(done.progress, { done: 4, total: 4 })
    const ext = done.steps[0].result
    assert.equal(ext.questions, 4)
    assert.equal(ext.year, '2022-2023')
    assert.deepEqual(ext.scoreCheck, { expected: 40, actual: 40, ok: true })
    assert.equal(done.steps[3].result.points, 4)

    // 归并时带上了划重点
    const mergeCall = s.llm.calls.find((x) => x.step === 'merge_points')!
    assert.match(mergeCall.user, /必考：行列式/)

    // 考点：带统计和出处题目，分层由代码算
    const pts = await c.json('GET', `/api/courses/${course.id}/points`, 200)
    assert.equal(pts.papersTotal, 2)
    assert.equal(pts.questionsTotal, 7)
    assert.equal(pts.unassignedQuestions, 0)
    const byName = new Map(pts.points.map((p: any) => [p.name, p]))
    const det: any = byName.get('行列式的计算')
    assert.equal(det.stats.papersHit, 2)
    assert.equal(det.stats.totalScore, 20)
    assert.equal(det.tier, 'must')
    assert.equal(det.questions.length, 2)
    assert.ok(det.questions.every((q: any) => /行列式/.test(q.stem) && q.score === 10 && q.year))
    const eig: any = byName.get('特征值与特征向量')
    assert.equal(eig.stats.papersHit, 2)
    const indep: any = byName.get('向量组的极大无关组')
    assert.equal(indep.tier, 'key')
    assert.equal(pts.points[0].tier, 'must')
    assert.ok(pts.coverage.points >= 1 && pts.coverage.points <= 4)

    // 题目列表带归属
    const qs = (await c.json('GET', `/api/courses/${course.id}/questions`, 200)).questions
    assert.equal(qs.length, 7)
    assert.ok(qs.every((q: any) => q.pointId && q.pointName))

    // 掌握度按考点建好
    const m = await c.json('GET', `/api/courses/${course.id}/mastery`, 200)
    assert.equal(m.states.length, 4)
    assert.equal(m.entry, 'teach_first')
    assert.equal(m.states.find((x: any) => x.pointId === det.id).w, 10)

    // 模型调用记录
    const usage = await c.json('GET', `/api/llm/usage?courseId=${course.id}`, 200)
    assert.equal(usage.calls, 3)
    assert.equal(usage.failedCalls, 0)
    assert.deepEqual(usage.bySteps.map((x: any) => x.step), ['extract_paper', 'merge_points'])

    // 任务列表
    const jobs = (await c.json('GET', `/api/courses/${course.id}/jobs`, 200)).jobs
    assert.equal(jobs.length, 1)
  } finally {
    await s.cleanup()
  }
})

test('任务续跑：第二份卷提取失败 → 任务失败；续跑时只补失败及之后的步骤', async () => {
  const s = await setup()
  const c = s.client
  try {
    const course = await c.createCourse()
    await c.upload(course.id, [{ name: 'A.txt', data: PAPER_A }], 'past_paper')
    await c.upload(course.id, [{ name: 'B.txt', data: PAPER_B }], 'past_paper')
    let failing = true
    s.llm.before = (req) => {
      if (failing && req.step === 'extract_paper' && /2023-2024/.test(String(req.user))) throw new Error('模拟：服务商 503')
    }
    const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: { firstMergeSamples: 1 } })
    const failed = await c.waitJob(job.id)
    assert.equal(failed.status, 'failed')
    assert.match(failed.error, /读卷子：B\.txt失败：模拟：服务商 503/)
    assert.deepEqual(failed.steps.map((x: any) => x.status), ['done', 'failed', 'pending', 'pending'])
    // 第一份卷的结果已经落库
    assert.equal((await c.json('GET', `/api/courses/${course.id}/papers`, 200)).papers.length, 1)
    const usage = await c.json('GET', '/api/llm/usage', 200)
    assert.equal(usage.failedCalls, 1)

    failing = false
    const before = s.llm.calls.length
    const resumed = await c.json('POST', `/api/jobs/${job.id}/resume`, 202)
    assert.equal(resumed.job.id, job.id)
    const done = await c.waitJob(job.id)
    assert.equal(done.status, 'done')
    assert.equal(done.error, undefined)
    assert.deepEqual(done.steps.map((x: any) => x.runs), [1, 2, 1, 1])
    // 续跑只调了 B 的提取和一次归并，A 没有重新提取
    const after = s.llm.calls.slice(before)
    assert.deepEqual(after.map((x) => x.step), ['extract_paper', 'merge_points'])
    assert.match(after[0].user, /2023-2024/)
    assert.equal((await c.json('GET', `/api/courses/${course.id}/points`, 200)).questionsTotal, 7)

    // 已完成的任务不能再续跑；不存在的任务 404
    await c.json('POST', `/api/jobs/${job.id}/resume`, 409)
    await c.json('POST', '/api/jobs/nope/resume', 404)
    await c.json('GET', '/api/jobs/nope', 404)
    await c.json('GET', '/api/jobs/nope/events', 404)
  } finally {
    await s.cleanup()
  }
})

test('服务重启：跑到一半的任务标成中断，新进程里续跑完成', async () => {
  const dataDir = tmpDataDir()
  try {
    const llm1 = new FakeLlm()
    const a = createApp({ config: testConfig({ dataDir }), llm: llm1 })
    const ca = await new TestClient(a).init()
    const course = await ca.createCourse()
    await ca.upload(course.id, [{ name: 'A.txt', data: PAPER_A }], 'past_paper')
    await ca.upload(course.id, [{ name: 'B.txt', data: PAPER_B }], 'past_paper')
    // 第二次调用永远卡住，模拟进程在任务中途退出
    llm1.before = (_r, n) => (n === 2 ? new Promise<void>(() => {}) : undefined)
    const { job } = await ca.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: { firstMergeSamples: 1 } })
    while (llm1.calls.length < 2) await new Promise((r) => setTimeout(r, 5))
    a.close()

    const llm2 = new FakeLlm()
    const b = createApp({ config: testConfig({ dataDir }), llm: llm2 })
    const cb = new TestClient(b)
    cb.cookie = ca.cookie
    const interrupted = (await cb.json('GET', `/api/jobs/${job.id}`, 200)).job
    assert.equal(interrupted.status, 'failed')
    assert.match(interrupted.error, /重启/)
    assert.deepEqual(interrupted.steps.map((x: any) => x.status), ['done', 'failed', 'pending', 'pending'])
    // SSE 对已结束的任务只发快照就关闭
    const sse = parseSse(await (await cb.get(`/api/jobs/${job.id}/events`)).text())
    assert.deepEqual(sse.map((e) => e.event), ['snapshot'])

    await cb.json('POST', `/api/jobs/${job.id}/resume`, 202)
    const done = await cb.waitJob(job.id)
    assert.equal(done.status, 'done')
    assert.deepEqual(llm2.calls.map((x) => x.step), ['extract_paper', 'merge_points'])
    b.close()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('加入新卷子：只提取新卷，旧考点 ID 不变，新题挂到已有考点', async () => {
  const s = await setup()
  const c = s.client
  try {
    const { course } = await analyzedCourse(c)
    const before = await c.json('GET', `/api/courses/${course.id}/points`, 200)
    const ids = new Map(before.points.map((p: any) => [p.name, p.id]))
    s.llm.calls = []
    await c.upload(course.id, [{ name: '2024-2025期末B卷.txt', data: PAPER_C }], 'past_paper')
    const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202)
    const done = await c.waitJob(job.id)
    assert.equal(done.status, 'done')
    assert.equal(done.steps.length, 3, '只为新卷建了一个提取步骤')
    assert.deepEqual(s.llm.calls.map((x) => x.step), ['extract_paper', 'merge_points'])
    // 归并只送了新卷的 2 道题，已有考点作为 E1… 传入
    const mergeUser = s.llm.calls[1].user
    assert.equal((mergeUser.match(/^q\d+ /gm) ?? []).length, 2)
    assert.match(mergeUser, /^E1 /m)
    const after = await c.json('GET', `/api/courses/${course.id}/points`, 200)
    assert.equal(after.papersTotal, 3)
    assert.equal(after.points.length, 4, '没有新建考点')
    for (const p of after.points) assert.equal(p.id, ids.get(p.name))
    const det = after.points.find((p: any) => p.name === '行列式的计算')
    assert.equal(det.stats.papersHit, 3)
    assert.equal(det.tier, 'must')

    // 没有新内容时再分析：不调模型
    s.llm.calls = []
    const again = await c.json('POST', `/api/courses/${course.id}/analyze`, 202)
    assert.equal((await c.waitJob(again.job.id)).status, 'done')
    assert.equal(s.llm.calls.length, 0)
    // reextract：全部重新提取，题目 id 不变，归属不变
    const re = await c.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: { reextract: true } })
    assert.equal((await c.waitJob(re.job.id)).status, 'done')
    assert.equal(s.llm.stepsCalled('extract_paper'), 3)
    assert.equal(s.llm.stepsCalled('merge_points'), 0)
    const final = await c.json('GET', `/api/courses/${course.id}/points`, 200)
    assert.deepEqual(final.points.map((p: any) => [p.id, p.questions.length]), after.points.map((p: any) => [p.id, p.questions.length]))
  } finally {
    await s.cleanup()
  }
})

test('题多时归并分批：每批结果落库，全部题都有归属', async () => {
  const s = await setup({ mergeBatch: 3 })
  const c = s.client
  try {
    const { course } = await analyzedCourse(c, [
      ['A.txt', PAPER_A],
      ['B.txt', PAPER_B],
      ['C.txt', PAPER_C],
    ])
    // 默认首次归并独立调用 5 次取共识（FIRST_MERGE_DEFAULTS），后面两批是增量，各 1 次
    assert.equal(s.llm.stepsCalled('merge_points'), 7)
    const pts = await c.json('GET', `/api/courses/${course.id}/points`, 200)
    assert.equal(pts.unassignedQuestions, 0)
    assert.equal(pts.points.length, 4)
  } finally {
    await s.cleanup()
  }
})

test('首次归并开关随任务保存，部分失败日志给出有效回复数，后续批次只归类一次', async t => {
  const s = await setup({ mergeBatch: 3 })
  t.after(() => s.cleanup())
  const c = s.client
  const course = await c.createCourse()
  for (const [name, data] of [['甲卷.txt', PAPER_A], ['乙卷.txt', PAPER_B]]) {
    await c.upload(course.id, [{ name, data }], 'past_paper')
  }
  const gate = deferred()
  s.llm.before = (req, n) => {
    if (n === 1) return gate.promise
    if (req.step.endsWith('#s2')) throw new Error('模拟一次失败')
  }
  await c.json('POST', `/api/courses/${course.id}/analyze`, 400, { json: { firstMergeSamples: 300 } })
  const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: { firstMergeSamples: 3 } })
  const messages: string[] = []
  const off = s.handle.ctx.jobs.subscribe(job.id, e => { if (e.type === 'log') messages.push(e.message) })
  t.after(off)
  gate.resolve()
  const done = await c.waitJob(job.id)
  assert.equal(done.status, 'done')
  assert.equal(done.options.firstMergeSamples, 3)
  assert.match(messages.join('\n'), /第 1 批.*归并调用 3 次，取得 2 份有效回复/)
  assert.match(messages.join('\n'), /第 2 批.*归并调用 1 次，取得 1 份有效回复/)
  assert.deepEqual(s.llm.calls.filter(r => r.step.startsWith('merge_points')).map(r => r.step),
    ['merge_points', 'merge_points#s2', 'merge_points#s3', 'merge_points'])
})

test('分析前置条件：没有可读资料 → 400；没配模型 → 400；取消任务', async () => {
  const s = await setup({ llm: null })
  const c = s.client
  try {
    const course = await c.createCourse()
    const none = await c.json('POST', `/api/courses/${course.id}/analyze`, 400)
    assert.match(none.error, /上传一份能读的资料/)
    await c.upload(course.id, [{ name: 'A.txt', data: PAPER_A }], 'past_paper')
    const nokey = await c.json('POST', `/api/courses/${course.id}/analyze`, 400)
    assert.match(nokey.error, /先接上 AI/)
    assert.equal(nokey.needKey, true)
    await c.json('POST', '/api/courses/nope/analyze', 404)

    // 配上模型后取消：当前步骤跑完就停，之后可以续跑
    const llm = new FakeLlm()
    const gate = deferred()
    llm.before = () => gate.promise
    s.handle.ctx.setLlm(llm)
    const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202)
    await c.json('POST', `/api/jobs/${job.id}/cancel`, 200)
    gate.resolve()
    const canceled = await c.waitJob(job.id)
    assert.equal(canceled.status, 'canceled')
    assert.deepEqual(canceled.steps.map((x: any) => x.status), ['done', 'pending', 'pending'])
    llm.before = null
    await c.json('POST', `/api/jobs/${job.id}/resume`, 202)
    assert.equal((await c.waitJob(job.id)).status, 'done')
  } finally {
    await s.cleanup()
  }
})

test('扫描件（文字层是乱码）跳过提取并给出提示，不让整个任务失败', async () => {
  const s = await setup()
  const c = s.client
  try {
    const course = await c.createCourse()
    await c.upload(course.id, [{ name: 'A.txt', data: PAPER_A }], 'past_paper')
    // 私用区字符 → 判为乱码
    await c.upload(course.id, [{ name: 'scan.txt', data: ''.repeat(50) }], 'past_paper')
    const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202)
    const done = await c.waitJob(job.id)
    assert.equal(done.status, 'done')
    assert.deepEqual(done.steps.map((x: any) => x.status), ['done', 'skipped', 'done', 'done'])
    assert.match(done.steps[1].result.reason, /先识别/)
    assert.equal(s.llm.stepsCalled('extract_paper'), 1)
  } finally {
    await s.cleanup()
  }
})

test('归并粒度检查：同一套卷两道大题落进同一个考点 → 定向拆分，经过记进归并步骤的结果', async () => {
  const s = await setup()
  const c = s.client
  // 两道行列式大题在同一套卷里：假模型按关键词会把它们归到同一个考点（大题撞车）
  const paper = `某某大学 2022-2023学年第一学期 线性代数 期末考试 A卷
一、计算题（每题20分，共40分）
1. 计算四阶行列式 D 的值，其中 D 的第一行为 1,2,3,4。
2. 用行列式的性质证明范德蒙德行列式的公式。
二、计算题（每题20分，共40分）
1. 解矩阵方程 AX = B + X，其中 A 为三阶方阵。
2. 求矩阵 A 的特征值与特征向量。
`
  try {
    const { job } = await analyzedCourse(c, [['A.txt', paper]])
    assert.equal(s.llm.stepsCalled('merge_split'), 1, '应该有一次定向拆分调用')
    const merge = job.steps.find((x: any) => x.key === 'merge')
    const g = merge.result.granularity
    assert.ok(Array.isArray(g) && g.length === 1, '触发过的批次要记进结果')
    assert.equal(g[0].batch, 1)
    assert.match(g[0].issues[0], /行列式/)
    assert.equal(typeof g[0].chosen, 'string')
  } finally {
    await s.cleanup()
  }
})
