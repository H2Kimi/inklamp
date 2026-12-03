import { test } from 'node:test'
import assert from 'node:assert/strict'
import { llm as llmMod, math, tutor } from '@exam/core'
import type { LlmJsonRequest } from '@exam/core'
import { FakeLlm, PAPER_A, PAPER_B, PAPER_C, analyzedCourse, setup } from './test-helpers.ts'
import type { SessionState } from './lessons/session.ts'
import { getPlan, getSession, savePlan } from './lessons/store.ts'

process.env.TZ = 'Asia/Shanghai'

/* ============================== 假模型：排课、分段、下课（JSON）+ 课堂和助教（流式） ============================== */

type StreamScript = { text: string; meta?: object | null; failAfter?: number; rawTail?: string }

class LessonFake extends FakeLlm {
  script: StreamScript[] = []
  streams: { step: string; system: string; messages: llmMod.ChatStreamMessage[] }[] = []
  finishAnswered = true
  /** 下课写回的要点（不设用默认的两条） */
  finishSummary: string[] | null = null
  /** 排课时调用前等一下（测并发） */
  syllabusGate: Promise<void> | null = null

  override async chatJson<T>(req: LlmJsonRequest<T>) {
    const user = typeof req.user === 'string' ? req.user : ''
    let raw: unknown
    if (req.step === 'syllabus') {
      if (this.syllabusGate) await this.syllabusGate
      const refs = [...user.matchAll(/^(P\d+) (.+?)(?:（又称[^）]*）)?｜/gm)].map((m) => ({ ref: m[1], name: m[2] }))
      const lessons: object[] = [{ ref: 'L1', title: '矩阵的初等变换', kind: 'basic', points: [], prereqs: [], goal: '会做初等行变换', keywords: ['初等行变换'] }]
      refs.forEach((p, i) =>
        lessons.push({ ref: `L${i + 2}`, title: p.name, kind: 'exam', points: [p.ref], prereqs: [`L${i + 1}`], goal: `会做${p.name}`, keywords: [p.name] }),
      )
      raw = { chapters: [{ title: '第一章', lessons: lessons.slice(0, 2) }, { title: '第二章', lessons: lessons.slice(2) }] }
    } else if (req.step === 'lesson_plan') {
      const pts = [...user.matchAll(/^(P\d+) (\S+)/gm)].map((m) => ({ ref: m[1], name: m[2] }))
      raw = {
        segments: [
          { title: '从一个具体例子开始', goal: '看懂例子', kind: 'concept', keywords: ['例子'], points: [] },
          { title: pts[0] ? `${pts[0].name}的解法` : '基本做法', goal: '会算', kind: 'steps', keywords: ['解法'], points: pts.map((p) => p.ref) },
          { title: '易错点', goal: '避开常见错误', kind: 'memorize', keywords: ['易错'], points: [] },
        ],
      }
    } else if (req.step === 'lesson_finish') {
      const q = /^(Q\d+) /m.exec(user)
      // 要点标在第一段答过检查的段上（一段都没答过就标第一段，会被程序滤掉）
      const seg = /(s\d+)「[^」]*」（答过检查）/.exec(user)?.[1] ?? /(s\d+)「/.exec(user)?.[1] ?? 's1'
      raw = {
        summary: (this.finishSummary ?? ['$AX=B+kX$ 先移项成 $(A-kE)X=B$', '先判 $|A-kE|\\ne0$ 再求逆']).map((text) => ({ seg, text })),
        performance: '检查题第一次错，第二次对',
        facts: [{ kind: 'misconception', text: '移项时漏了单位矩阵 E' }],
        questions: ['A−kE 不可逆时怎么办'],
        answered: this.finishAnswered && q ? [q[1]] : [],
      }
    } else return super.chatJson(req)
    this.calls.push({ step: req.step, user })
    return { data: req.validate(raw), usage: { promptTokens: 100, completionTokens: 50, model: 'fake' }, cached: false, costYuan: 0.002 }
  }

  async chatStream(req: llmMod.ChatStreamRequest): Promise<llmMod.ChatStreamResult> {
    this.streams.push({ step: req.step, system: req.system, messages: req.messages.map((m) => ({ ...m })) })
    const s = this.script.shift() ?? { text: '默认回复：$x=1$。下一个问题？', meta: {} }
    const full = s.meta === null ? s.text : `${s.text}\n@@META ${JSON.stringify(s.meta ?? {})}${s.rawTail ?? ''}`
    // 3 个字一块，保证 @@META 会被切开
    const chunks = full.match(/[\s\S]{1,3}/g) ?? []
    let text = ''
    for (const [i, c] of chunks.entries()) {
      if (req.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (s.failAfter !== undefined && i >= s.failAfter) throw Object.assign(new llmMod.LlmStreamError('回复到一半断开了：terminated', text), { costYuan: 0.0005 })
      text += c
      req.onDelta?.(c)
      await new Promise((r) => setImmediate(r))
    }
    return { text, usage: { promptTokens: 1000, completionTokens: 200, cachedPromptTokens: 800, model: 'fake' }, cached: false, costYuan: 0.001, finishReason: 'stop', firstTokenMs: 5, ms: 20 }
  }
}

/** 读 SSE 响应：[{ event, data }] */
async function sse(res: Response): Promise<{ event: string; data: any }[]> {
  assert.equal(res.status, 200, `SSE 状态 ${res.status}：${res.status !== 200 ? await res.clone().text() : ''}`)
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
  const text = await res.text()
  return text
    .split(/\n\n/)
    .filter((b) => b.trim())
    .map((b) => {
      const ev = /^event: (.*)$/m.exec(b)?.[1] ?? 'message'
      const data = b
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n')
      return { event: ev, data: JSON.parse(data) }
    })
}

async function lessonSetup() {
  const fake = new LessonFake()
  const clk = { t: new Date('2027-01-03T10:00:00+08:00').getTime() }
  const s = await setup({ llm: fake, now: () => new Date(clk.t) })
  const { course } = await analyzedCourse(s.client, [
    ['2022-2023期末A卷.txt', PAPER_A],
    ['2023-2024期末A卷.txt', PAPER_B],
    ['2024-2025期末B卷.txt', PAPER_C],
  ])
  return { ...s, fake, course, C: `/api/courses/${course.id}`, advance: (min: number) => (clk.t += min * 60_000) }
}

const turn = (c: any, sid: string, body: object) => c.post(`/api/lessons/sessions/${sid}/turns`, body)

const quiz = (stem: string, answer: string) => ({ stem, answers: [answer] })
const rowsQuiz = quiz('一个二行三列的矩阵有几行？', '2 行')

/** 学生只看到题干。测试按保存的题号独立重算矩阵和检查明细。 */
function matrixCard(s: Awaited<ReturnType<typeof lessonSetup>>, sid: string, id: string) {
  const check = getSession<SessionState>(s.handle.ctx.db, sid)!.state.checks.find(c => c.id === id)!
  const v = math.variantMatrixEquation(check.seed)
  return { stem: v.stem, answer: v.params.X.map(row => row.join(',')).join(';') }
}

/* ============================== 测试 ============================== */

test('课程表：没排时 null；排课 201；再 POST 直接返回；考点改了 stale；重排沿用 id 和状态；改状态', async () => {
  const s = await lessonSetup()
  try {
    const c = s.client
    const g0 = await c.json('GET', `${s.C}/syllabus`, 200)
    assert.equal(g0.syllabus, null)
    assert.equal(g0.ready, true)
    assert.equal(g0.stale, false)

    const g1 = await c.json('POST', `${s.C}/syllabus`, 201, { json: {} })
    const lessons = g1.syllabus.chapters.flatMap((ch: any) => ch.lessons)
    assert.equal(lessons.length, 5)
    assert.deepEqual(lessons.map((l: any) => l.no), [1, 2, 3, 4, 5])
    assert.equal(lessons[0].kind, 'basic')
    assert.ok(lessons.slice(1).every((l: any) => l.kind === 'exam' && l.points.length === 1 && l.status === 'todo'))
    assert.deepEqual(lessons[2].prereqs, [lessons[1].id])
    assert.deepEqual(g1.current, { id: lessons[0].id, no: 1, title: '矩阵的初等变换' })
    assert.equal(s.fake.stepsCalled('syllabus'), 1)

    // 已有就不重排
    await c.json('POST', `${s.C}/syllabus`, 200, { json: {} })
    assert.equal(s.fake.stepsCalled('syllabus'), 1)

    // 改课的状态
    const p = await c.json('PATCH', `${s.C}/lessons/${lessons[1].id}`, 200, { json: { status: 'skip' } })
    assert.equal(p.lesson.status, 'skip')
    assert.equal((await c.req('PATCH', `${s.C}/lessons/nope`, { json: { status: 'done' } })).status, 404)
    assert.equal((await c.req('PATCH', `${s.C}/lessons/${lessons[1].id}`, { json: { status: 'bogus' } })).status, 400)

    // 考点改名 → stale
    const pts = (await c.json('GET', `${s.C}/points`, 200)).points
    await c.json('POST', `${s.C}/overrides`, 201, { json: { op: 'rename', pointId: pts[0].id, name: '新名字' } })
    assert.equal((await c.json('GET', `${s.C}/syllabus`, 200)).stale, true)

    // 并发重排：同一门课同时只跑一个
    let open!: () => void
    s.fake.syllabusGate = new Promise((r) => (open = r))
    const first = c.post(`${s.C}/syllabus`, { regenerate: true })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal((await c.json('GET', `${s.C}/syllabus`, 200)).generating, true)
    const second = await c.post(`${s.C}/syllabus`, { regenerate: true })
    assert.equal(second.status, 409)
    open()
    const re = await (await first).json()
    s.fake.syllabusGate = null
    const relessons = re.syllabus.chapters.flatMap((ch: any) => ch.lessons)
    assert.equal(re.stale, false)
    // 改名的那节课：考点相同 → 沿用旧 id；其余同名 → 沿用；状态跟着走
    assert.deepEqual(relessons.map((l: any) => l.id).sort(), lessons.map((l: any) => l.id).sort())
    assert.equal(relessons.find((l: any) => l.id === lessons[1].id).status, 'skip')
  } finally {
    await s.cleanup()
  }
})

test('课程表：没分析完 409；没配 Key 时排课、开课、上课、助教都是 503 needKey，其余照常', async () => {
  const fake = new LessonFake()
  const s = await setup({ llm: fake })
  try {
    const c = s.client
    const empty = await c.createCourse('空课')
    const r0 = await c.req('POST', `/api/courses/${empty.id}/syllabus`, { json: {} })
    assert.equal(r0.status, 409)
    assert.match((await r0.json()).error, /还没分析出考点/)
    assert.equal((await c.json('GET', `/api/courses/${empty.id}/syllabus`, 200)).ready, false)

    const { course } = await analyzedCourse(c)
    const C = `/api/courses/${course.id}`
    await c.json('POST', `${C}/syllabus`, 201, { json: {} })
    const lessons = (await c.json('GET', `${C}/syllabus`, 200)).syllabus.chapters.flatMap((ch: any) => ch.lessons)
    // 先开一节（有 Key），再拔掉 Key
    const ses = await c.json('POST', `${C}/lessons/${lessons[1].id}/sessions`, 201, { json: {} })
    s.handle.ctx.setLlm(null)
    for (const [method, path, body] of [
      ['POST', `${C}/syllabus`, { regenerate: true }],
      ['POST', `${C}/lessons/${lessons[2].id}/sessions`, {}],
      ['POST', `/api/lessons/sessions/${ses.session.id}/turns`, { action: 'start' }],
    ] as const) {
      const r = await c.req(method, path, { json: body })
      assert.equal(r.status, 503, path)
      const j = await r.json()
      assert.equal(j.needKey, true)
      assert.match(j.error, /需要模型 Key/)
    }
    // 已有分段计划的课照常开（不调模型）；会话、课程表、记忆照常能看
    assert.equal((await c.json('POST', `${C}/lessons/${lessons[1].id}/sessions`, 200, { json: {} })).session.id, ses.session.id)
    await c.json('GET', `/api/lessons/sessions/${ses.session.id}`, 200)
    await c.json('GET', `${C}/memory`, 200)
    // 助教：建对话不要 Key，发消息要
    const pts = (await c.json('GET', `${C}/points`, 200)).points
    const qid = pts[0].questions[0].id
    const th = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: course.id, questionId: qid } })
    const r = await c.req('POST', `/api/tutor/threads/${th.thread.id}/messages`, { json: { mode: 'guide' } })
    assert.equal(r.status, 503)
    assert.equal((await r.json()).needKey, true)
  } finally {
    await s.cleanup()
  }
})

test('上课全流程：开课 → 几轮（META 切分、记忆、问题、课堂题）→ check 判分 → 下课写回 → 记忆接口改删 → 下一节用上记忆', async () => {
  const s = await lessonSetup()
  try {
    const c = s.client
    const syl = await c.json('POST', `${s.C}/syllabus`, 201, { json: {} })
    const lessons = syl.syllabus.chapters.flatMap((ch: any) => ch.lessons)
    const eqLesson = lessons.find((l: any) => l.title === '矩阵方程')
    assert.ok(eqLesson)

    // 开课：生成分段计划；steps 段有母题；开场回顾只列直接前置课
    const open = await c.json('POST', `${s.C}/lessons/${eqLesson.id}/sessions`, 201, { json: {} })
    const sid = open.session.id
    assert.equal(open.session.status, 'open')
    assert.equal(open.session.segment, 0)
    assert.deepEqual(open.plan.segments.map((x: any) => x.key), ['s1', 's2', 's3'])
    assert.deepEqual(open.plan.segments.map((x: any) => x.family), [null, 'matrix_equation', null])
    assert.deepEqual(open.recap.items.map((x: any) => [x.no, x.state]), [[eqLesson.no - 1, 'todo']])
    assert.equal(open.lesson.status, 'doing')
    assert.equal(open.lesson.hasPlan, true)
    assert.deepEqual(open.turns, [])
    // 资料编号的出处（老师引用 S1、S2 时界面画出处标签）：只带出处，不带原文
    assert.ok(open.excerpts.length > 0)
    assert.ok(open.excerpts.every((e: any) => /^S\d+$/.test(e.ref) && /卷 · /.test(e.source) && Object.keys(e).length === 2))
    // 再开：返回同一个
    assert.equal((await c.json('POST', `${s.C}/lessons/${eqLesson.id}/sessions`, 200, { json: {} })).session.id, sid)
    assert.equal(s.fake.stepsCalled('lesson_plan'), 1)

    // 进段即有一道固定答案题。验证分块、课程上下文和程序例题，公开流只含题面。
    const stem = '单位矩阵主对角线上是几？'
    s.fake.script.push({ text: '先看单位矩阵。', meta: { quiz: quiz(stem, '1'), options: ['1', '0'] } })
    const ev1 = await sse(await turn(c, sid, { action: 'start' }))
    assert.deepEqual([...new Set(ev1.map(e => e.event))], ['student', 'delta', 'done'])
    const done1 = ev1.at(-1)!.data
    assert.equal(ev1.filter(e => e.event === 'delta').map(e => e.data.text).join(''), done1.turn.text)
    assert.doesNotMatch(JSON.stringify(ev1), /@@META|"answers"/)
    assert.equal(done1.session.gate.stem, stem)
    assert.equal(done1.session.gate.phase, 'waiting')
    assert.equal(done1.metaOk, true)
    assert.equal(done1.session.segment, 0)
    assert.deepEqual(done1.turn.meta.options, [])
    const prompt = s.fake.streams[0]
    assert.equal(prompt.step, 'lesson_turn')
    assert.match(prompt.system, /不说客套话/)
    assert.match(prompt.messages[0].content, /^# 课程/)
    assert.match(prompt.messages[0].content, /## s2 的例题\n题目：设\$A=/)

    const act = async (body: object, reply?: StreamScript) => {
      if (reply) s.fake.script.push(reply)
      const events = await sse(await turn(c, sid, body))
      assert.equal(events.at(-1)!.event, 'done', JSON.stringify(events.at(-1)))
      return events.at(-1)!.data
    }
    const id = done1.session.gate.checkId
    const wrong = await act({ action: 'answer', checkId: id, text: '全是 1' },
      { text: '留意主对角线的位置。', meta: { judge: 'correct', advance: true, refs: ['m9'], remember: { kind: 'misconception', text: '以为单位矩阵全是 1' } } })
    assert.equal(wrong.turn.meta.judge, 'wrong')
    assert.equal(wrong.student.check.expected, '')
    assert.equal(wrong.session.gate.phase, 'remedy')
    assert.equal(wrong.turn.remembered, undefined)
    assert.deepEqual(wrong.turn.meta.refs, [])
    assert.equal((await act({ action: 'next' })).session.gate.checkId, id)
    assert.deepEqual(s.fake.streams[1].messages.map(m => m.role), ['user', 'assistant', 'user'])
    assert.equal(s.fake.streams[1].messages[0].content.split('\n\n---\n')[0], prompt.messages[0].content.split('\n\n---\n')[0])
    assert.match(s.fake.streams[1].messages[1].content, /\n@@META /)
    const mis = await c.json('GET', `/api/mistakes?courseId=${s.course.id}`, 200)
    const lq = mis.items.find((x: any) => x.questionId.startsWith('lesson:'))
    assert.equal(lq.stem, stem)
    assert.equal(lq.attempts[0].grader, 'exact')
    assert.equal(lq.lesson.lessonNo, eqLesson.no)
    assert.equal(lq.pointId, eqLesson.pointIds[0])
    const stateOf = async () => (await c.json('GET', `${s.C}/mastery`, 200)).states.find((x: any) => x.pointId === lq.pointId)
    assert.equal((await stateOf()).lessonWrong, 1)
    s.advance(1)
    const re = await c.json('POST', `${s.C}/attempts`, 201, { json: { questionId: lq.questionId, correct: true, confidence: 'sure', seconds: 30 } })
    assert.equal(re.attempt.pointId, lq.pointId)
    await act({ action: 'ask', text: '为什么 AB 不等于 BA？' }, { text: '先回到例子。', meta: { openQuestion: '为什么矩阵乘法不能交换' } })

    // 同题第二错才讲解并记忆。做对两个小步后，还要独立答对两道新题。
    let d = await act({ action: 'answer', checkId: id, text: '全是 2' }, { text: '看主对角线。', meta: {
      remember: { kind: 'misconception', text: '以为单位矩阵全是 1' },
      steps: [quiz('第一行第一列是不是对角线位置？', '是'), quiz('第一行第二列的值是多少？', '0')],
    } })
    assert.equal(d.turn.remembered.text, '以为单位矩阵全是 1')
    assert.equal(d.session.gate.step.index, 1)
    d = await act({ action: 'answer', checkId: d.session.gate.checkId, text: '是' })
    d = await act({ action: 'answer', checkId: d.session.gate.checkId, text: '0' }, { text: '换个矩阵。', meta: { quiz: quiz('三阶单位矩阵中非零元素有几个？', '3') } })
    d = await act({ action: 'answer', checkId: d.session.gate.checkId, text: '3' }, { text: '再独立算一次。', meta: { quiz: quiz('四阶单位矩阵中非零元素有几个？', '4') } })
    assert.equal(d.session.gate.streak, 1)
    d = await act({ action: 'answer', checkId: d.session.gate.checkId, text: '4' }, { text: '对。', meta: {} })
    assert.equal(d.session.gate.phase, 'passed')
    d = await act({ action: 'next' }, { text: '现在解矩阵方程。', meta: {} })
    assert.match(s.fake.streams.at(-1)!.messages.at(-1)!.content, /当前第 2\/3 段 s2/)
    const card = d.turn.checkCard
    assert.equal(card.family, 'matrix_equation')
    assert.equal(card.label, '矩阵方程')
    assert.equal(card.answered, false)
    assert.equal(card.seed, -1)
    assert.equal(card.questionId, card.checkId)
    assert.equal(card.stem, matrixCard(s, sid, card.checkId).stem)
    const checked = await act({ action: 'check', checkId: card.checkId, answer: '1,2;3,4;5,6', seconds: 90 })
    assert.equal(checked.student.check.correct, false)
    assert.equal(checked.student.check.expected, '')
    assert.equal(checked.session.gate.checkId, card.checkId)
    const atts = (await c.json('GET', `${s.C}/attempts`, 200)).attempts
    const checkAtt = atts.find((a: any) => a.grader === 'cas')
    assert.equal(checkAtt.input, '1,2;3,4;5,6')
    assert.equal(checkAtt.seconds, 90)
    assert.equal(checkAtt.novel, true)
    assert.equal(checkAtt.confidenceDefault, true)
    const misCheck = (await c.json('GET', `/api/mistakes?courseId=${s.course.id}`, 200)).items.find((x: any) => x.questionId === checkAtt.questionId)
    assert.equal(misCheck.attempts[0].confidenceDefault, true)
    assert.equal(misCheck.lesson.reference, undefined)
    // 提示后答对原题只算辅助作答。再连对两道独立整题才过关。
    for (let i = 0; i < 3; i++) {
      const current = d.turn.checkCard
      d = await act({ action: 'check', checkId: current.checkId, answer: matrixCard(s, sid, current.checkId).answer, confidence: 'sure' },
        i === 2 ? { text: '对。', meta: {} } : undefined)
      assert.equal(d.student.check.correct, true)
      assert.equal(d.session.gate.phase, i === 2 ? 'passed' : 'remedy')
      if (i === 0) {
        const attempts = (await c.json('GET', `${s.C}/attempts`, 200)).attempts
        const retry = attempts.find((a: any) => a.correct && a.questionId === checkAtt.questionId)
        assert.equal(retry.novel, false)
        assert.equal(retry.confidence, 'sure')
        assert.ok(retry.hints > 0)
      }
    }
    d = await act({ action: 'next' }, { text: '再看矩阵的形状。', meta: { quiz: quiz('矩阵乘积的列数取自哪个因子？', '右因子') } })
    d = await act({ action: 'answer', checkId: d.session.gate.checkId, text: '右因子' }, { text: '对。', meta: {} })
    assert.equal(d.session.end, true)
    assert.deepEqual(d.session.progress, { total: 3, answered: 3, skipped: 0 })
    const got = await c.json('GET', `/api/lessons/sessions/${sid}`, 200)
    assert.ok(got.turns.find((t: any) => t.checkCard)?.checkCard.correct)
    assert.ok(got.turns.every((t: any) => !('prompt' in t) && !('metaLine' in t)))
    assert.ok(Math.abs(got.session.costYuan - (s.fake.streams.length * 0.001 + 0.002)) < 1e-9)

    // 不合法的轮
    assert.equal((await turn(c, sid, { action: 'start' })).status, 409)
    assert.equal((await turn(c, sid, { action: 'answer', text: '  ' })).status, 400)
    assert.equal((await turn(c, sid, { action: 'check', checkId: 'C9', answer: '1' })).status, 409)
    assert.equal((await turn(c, sid, { action: 'dance' })).status, 400)

    // 下课：写回要点、易错点、新问题、回答掉的旧问题；onTaught；状态 done
    const fin = await c.json('POST', `/api/lessons/sessions/${sid}/finish`, 200)
    assert.deepEqual(fin.written.log.summary, ['$AX=B+kX$ 先移项成 $(A-kE)X=B$', '先判 $|A-kE|\\ne0$ 再求逆'])
    assert.equal(fin.written.facts[0].text, '移项时漏了单位矩阵 E')
    assert.equal(fin.written.questions[0].text, 'A−kE 不可逆时怎么办')
    assert.equal(fin.written.answered[0].text, '为什么矩阵乘法不能交换')
    assert.deepEqual(fin.written.taughtPointIds, eqLesson.pointIds)
    assert.equal(fin.session.status, 'finished')
    assert.equal(fin.lesson.status, 'done')
    const st = (await c.json('GET', `${s.C}/mastery`, 200)).states.find((x: any) => x.pointId === eqLesson.pointIds[0])
    assert.ok(st.taughtAt, 'onTaught 记下了')
    assert.equal((await c.req('POST', `/api/lessons/sessions/${sid}/finish`)).status, 409)
    assert.equal((await turn(c, sid, { action: 'hint' })).status, 409)
    // 下课用的对话里有学生原话
    assert.match(s.fake.calls.find((x) => x.step === 'lesson_finish')!.user, /学生：全是 1/)

    // 记忆接口：四类分组；改、删、清空
    const mem = await c.json('GET', `${s.C}/memory`, 200)
    assert.equal(mem.lessonLogs.length, 1)
    assert.equal(mem.lessonLogs[0].lessonNo, eqLesson.no)
    assert.deepEqual(mem.facts.map((f: any) => f.text).sort(), ['以为单位矩阵全是 1', '移项时漏了单位矩阵 E'].sort())
    assert.ok(mem.facts.every((f: any) => f.sourceKind === 'lesson'))
    assert.deepEqual(mem.questions.map((q: any) => [q.text, q.status]).sort(), [['A−kE 不可逆时怎么办', 'open'], ['为什么矩阵乘法不能交换', 'answered']].sort())
    assert.ok(mem.mastery.some((m: any) => m.pointId === eqLesson.pointIds[0] && m.wrong >= 1))
    const fact = mem.facts.find((f: any) => f.text === '以为单位矩阵全是 1')
    assert.equal((await c.json('PATCH', `${s.C}/memory/${fact.id}`, 200, { json: { text: '以为单位矩阵每个元素都是 1' } })).fact.text, '以为单位矩阵每个元素都是 1')
    assert.deepEqual((await c.json('PATCH', `${s.C}/memory/${mem.lessonLogs[0].id}`, 200, { json: { summary: ['改过的要点'] } })).lessonLog.summary, ['改过的要点'])
    assert.equal((await c.req('PATCH', `${s.C}/memory/mastery:${eqLesson.pointIds[0]}`, { json: { text: 'x' } })).status, 400)
    await c.json('DELETE', `${s.C}/memory/${fact.id}`, 200)
    assert.equal((await c.req('DELETE', `${s.C}/memory/${fact.id}`)).status, 404)
    const added = await c.json('POST', `${s.C}/memory`, 201, { json: { kind: 'preference', text: '喜欢先看例子' } })
    assert.equal(added.fact.sourceKind, 'student')

    // 下一节课（接在矩阵方程后面）：记忆里有上节课的记录、易错点和偏好；开场回顾显示上节课
    const nextLesson = lessons.find((l: any) => l.prereqs.includes(eqLesson.id))
    const open2 = await c.json('POST', `${s.C}/lessons/${nextLesson.id}/sessions`, 201, { json: {} })
    const kinds = open2.memories.map((m: any) => m.kind)
    assert.ok(kinds.includes('lesson_log'))
    assert.ok(kinds.includes('preference'))
    assert.ok(kinds.includes('misconception'))
    assert.deepEqual(open2.memories.map((m: any) => m.ref), open2.memories.map((_: any, i: number) => `m${i + 1}`))
    assert.equal(open2.memories.find((m: any) => m.kind === 'lesson_log').lessonNo, eqLesson.no)
    assert.deepEqual(open2.recap.items.map((x: any) => x.lessonId), [eqLesson.id])
    assert.equal(open2.recap.items[0].state, 'problem', '上节课记了易错点')
    assert.match(open2.recap.items[0].note, /漏了单位矩阵/)
    s.fake.script.push({ text: '上节课你移项时漏过 E，这次注意。', meta: { refs: ['m1', 'm2'], quiz: rowsQuiz } })
    const nextStart = (await sse(await turn(c, open2.session.id, { action: 'start' }))).at(-1)!.data
    assert.deepEqual(nextStart.turn.meta.refs, ['m1', 'm2'])
    assert.match(s.fake.streams.at(-1)!.messages[0].content, /# 记忆\nm1［/)

    // 重新上：旧的置 abandoned
    const again = await c.json('POST', `${s.C}/lessons/${nextLesson.id}/sessions`, 201, { json: { restart: true } })
    assert.notEqual(again.session.id, open2.session.id)
    assert.equal((await c.json('GET', `/api/lessons/sessions/${open2.session.id}`, 200)).session.status, 'abandoned')

    // 清空记忆：不动作答
    const attsBefore = (await c.json('GET', `${s.C}/attempts`, 200)).attempts.length
    const cleared = await c.json('DELETE', `${s.C}/memory`, 200)
    assert.ok(cleared.deleted.lessonLogs >= 1)
    const mem2 = await c.json('GET', `${s.C}/memory`, 200)
    assert.equal(mem2.lessonLogs.length + mem2.facts.length + mem2.questions.length, 0)
    assert.ok(mem2.mastery.length > 0, '做题情况是现算的，不清')
    assert.equal((await c.json('GET', `${s.C}/attempts`, 200)).attempts.length, attsBefore)
  } finally {
    await s.cleanup()
  }
})

test('下课：一轮没上只结束会话；讲到哪段算哪段的考点；「没听懂」不记易错点；要点不截在公式中间；下课卡片跟着记忆改', async () => {
  const s = await lessonSetup()
  try {
    const c = s.client
    const syl = await c.json('POST', `${s.C}/syllabus`, 201, { json: {} })
    const lesson = syl.syllabus.chapters.flatMap((ch: any) => ch.lessons).find((l: any) => l.title === '矩阵方程')
    const pid = lesson.pointIds[0]
    const stateOf = async () => (await c.json('GET', `${s.C}/mastery`, 200)).states.find((x: any) => x.pointId === pid)
    const before = await stateOf()

    // 1. 开课后一轮没上就下课：不调模型、不 onTaught、课回到开课前的状态
    const o1 = await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })
    assert.equal(o1.lesson.status, 'doing')
    const f1 = await c.json('POST', `/api/lessons/sessions/${o1.session.id}/finish`, 200)
    assert.deepEqual(f1.written.taughtPointIds, [])
    assert.equal(f1.written.log, null)
    assert.equal(f1.session.status, 'finished')
    assert.equal(f1.lesson.status, 'todo', '没上过：回到 todo')
    assert.deepEqual(await stateOf(), before, '考点没被当成讲过')
    assert.equal(s.fake.stepsCalled('lesson_finish'), 0)

    // 求换讲法没有作答证据；单步首次答错只记作答，不写模型猜测的误解。
    const o2 = await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })
    const sid = o2.session.id
    s.fake.script.push({ text: '先看一个例子。', meta: { quiz: rowsQuiz } })
    await sse(await turn(c, sid, { action: 'start' }))
    s.fake.script.push({ text: '换个说法。', meta: { remember: { kind: 'misconception', text: '不懂矩阵' },
      steps: [quiz('二行三列指的是横排还是竖排有两排？', '横排'), quiz('这组数共有几个？', '6')] } })
    const d2 = (await sse(await turn(c, sid, { action: 'rephrase' }))).at(-1)!.data
    assert.equal(d2.session.gate.step.index, 1)
    assert.equal(d2.turn.remembered, undefined)
    assert.deepEqual((await c.json('GET', `${s.C}/memory`, 200)).facts, [])
    s.fake.script.push({ text: '先辨清横竖。', meta: { judge: 'correct', remember: { kind: 'misconception', text: '混淆行列' } } })
    const d3 = (await sse(await turn(c, sid, { action: 'answer', text: '移项', checkId: d2.session.gate.checkId }))).at(-1)!.data
    assert.equal(d3.turn.meta.judge, 'wrong')
    assert.equal(d3.turn.remembered, undefined)
    const afterAttempt = await stateOf()
    assert.equal(afterAttempt.lessonWrong, 1)

    // 3. 只讲到第 1 段就下课（第 1 段没有考点、也没答检查题）：不 onTaught；没上完（留在 doing）；
    //    要点只留答过检查的段：一段都没答过，模型写了也不记（超长公式的截法见 core 的 prompt.test.ts）
    s.fake.finishSummary = ['先移项：$AX=B+kX$ 变成 $(A-kE)X=B$', '只开了个头的内容']
    const f2 = await c.json('POST', `/api/lessons/sessions/${sid}/finish`, 200)
    assert.deepEqual(f2.written.taughtPointIds, [], '讲到的段没有考点')
    assert.deepEqual(await stateOf(), afterAttempt)
    assert.equal(f2.lesson.status, 'doing', '提前下课不算上完')
    assert.deepEqual(f2.written.log.summary, [], '没答过检查的段不写进要点')
    assert.match(s.fake.calls.filter((x) => x.step === 'lesson_finish').at(-1)!.user, /s1「[^」]*」（没答检查）/)
    s.fake.finishSummary = null

    // 4. 下课卡片按现在的记忆显示：改过的显示新内容，删掉的不显示
    const fact = f2.written.facts[0]
    await c.json('PATCH', `${s.C}/memory/${fact.id}`, 200, { json: { text: '移项时漏了 E（改过）' } })
    await c.json('DELETE', `${s.C}/memory/${f2.written.log.id}`, 200)
    const card = (await c.json('GET', `/api/lessons/sessions/${sid}`, 200)).finish
    assert.equal(card.log, null)
    assert.equal(card.facts.find((f: any) => f.id === fact.id).text, '移项时漏了 E（改过）')

    // 5. 再上（上次一段都没答过：从头讲），过了第 1、2 段的检查再下课：答过的段的考点 onTaught，还是没上完
    const o3 = await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })
    assert.equal(o3.plan.segments.length, 3)
    const sid3 = o3.session.id
    // 上次留下补救记录。依次做两道独立新题才过关，再由学生点下一段。
    s.fake.script.push({ text: '接着练。', meta: { quiz: quiz('两排数字每排有五个，按排写成矩阵后有几行？', '2 行') } }, { text: '再算一道。', meta: { quiz: quiz('三行一列共有几个数？', '3') } },
      { text: '对。', meta: {} }, { text: '再看矩阵方程。', meta: {} })
    let current = (await sse(await turn(c, sid3, { action: 'start' }))).at(-1)!.data
    current = (await sse(await turn(c, sid3, { action: 'answer', checkId: current.session.gate.checkId, text: '2 行' }))).at(-1)!.data
    current = (await sse(await turn(c, sid3, { action: 'answer', checkId: current.session.gate.checkId, text: '3' }))).at(-1)!.data
    assert.equal(current.session.gate.phase, 'passed')
    assert.equal(current.session.segment, 0)
    const evCard = await sse(await turn(c, sid3, { action: 'next' }))
    const gateCard = evCard.find(e => e.event === 'check')!.data
    assert.equal(gateCard.segmentKey, 's2')
    const streamsBefore = s.fake.streams.length
    await sse(await turn(c, sid3, { action: 'next' }))
    assert.equal(s.fake.streams.length, streamsBefore, '重复取当前题不花费')
    s.fake.script.push({ text: '对。', meta: {} })
    const xv = matrixCard(s, sid3, gateCard.checkId).answer
    assert.equal((await sse(await turn(c, sid3, { action: 'check', checkId: gateCard.checkId, answer: xv }))).at(-1)!.data.session.gate.phase, 'passed')
    const f3 = await c.json('POST', `/api/lessons/sessions/${sid3}/finish`, 200)
    assert.deepEqual(f3.written.taughtPointIds, [pid])
    assert.equal(f3.lesson.status, 'doing')
    assert.deepEqual(f3.session.progress, { total: 3, answered: 2, skipped: 0 })
    assert.ok((await stateOf()).taughtAt)

    // 5'. 接着上：只讲剩下的 s3；答过就上完了
    const o4 = await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })
    assert.deepEqual(o4.plan.segments.map((x: any) => x.key), ['s3'])
    assert.deepEqual(o4.session.resumed, { done: 2, skipped: 0 })
    s.fake.script.push({ text: '接着讲易错点。', meta: { quiz: quiz('移项后未知矩阵前的系数是什么？', 'A-kE') } }, { text: '对，可以下课了。', meta: { judge: 'correct', end: true } })
    await sse(await turn(c, o4.session.id, { action: 'start' }))
    assert.match(s.fake.streams.at(-1)!.messages[0].content, /（接着上次：这节课上次没上完。s1「[^」]+」、s2「[^」]+」上次已经讲过，不再讲；这次只讲下面的段。）\ns3「/)
    await sse(await turn(c, o4.session.id, { action: 'next' }))
    await sse(await turn(c, o4.session.id, { action: 'answer', text: 'A-kE' }))
    const f4 = await c.json('POST', `/api/lessons/sessions/${o4.session.id}/finish`, 200)
    assert.equal(f4.lesson.status, 'done')
    assert.deepEqual(f4.written.taughtPointIds, [pid])

    // 5''. 已经上完的课再开一次、一轮没上就下课：状态还是 done
    const o5 = await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })
    assert.equal(o5.plan.segments.length, 3, '上完了的课再开是整节课')
    assert.equal((await c.json('POST', `/api/lessons/sessions/${o5.session.id}/finish`, 200)).lesson.status, 'done')

    // 6. 库里以前按字数截断的半截公式：读的时候去掉
    s.handle.ctx.db
      .prepare('INSERT INTO lesson_log (id, course_id, lesson_id, session_id, summary, performance, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, NULL, ?, ?)')
      .run('log_dirty', s.course.id, lesson.id, '秩：$\\begin{pmatrix}3&0\\\\1\n$A^{\\mathrm T}$，$(A', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')
    const dirty = (await c.json('GET', `${s.C}/memory`, 200)).lessonLogs.find((l: any) => l.id === 'log_dirty')
    assert.deepEqual(dirty.summary, ['秩', '$A^{\\mathrm T}$'])
  } finally {
    await s.cleanup()
  }
})

test('SSE 中途失败：这一轮不落库、发 error；重试成功；同一会话同时只跑一轮', async () => {
  const s = await lessonSetup()
  try {
    const c = s.client
    const syl = await c.json('POST', `${s.C}/syllabus`, 201, { json: {} })
    const lesson = syl.syllabus.chapters[0].lessons[1]
    const sid = (await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })).session.id
    s.fake.script.push({ text: '这一段讲得很长很长，然后断了', meta: { remember: { kind: 'note', text: '不该记下' } }, failAfter: 4 })
    const ev = await sse(await turn(c, sid, { action: 'start' }))
    assert.deepEqual(ev.map((e) => e.event).filter((e, i, a) => a.indexOf(e) === i), ['student', 'error'])
    assert.match(ev.at(-1)!.data.error, /没有保存，重试/)
    const after = await c.json('GET', `/api/lessons/sessions/${sid}`, 200)
    assert.equal(after.turns.length, 0, '失败的这一轮不落库')
    assert.equal((await c.json('GET', `${s.C}/memory`, 200)).facts.length, 0)
    // 失败的调用照样记账（llm_calls）
    const usage = await c.json('GET', '/api/llm/usage', 200)
    assert.ok(usage.bySteps.some((x: any) => x.step === 'lesson_turn'))

    // 重试成功
    s.fake.script.push({ text: '重新开始。', meta: { quiz: rowsQuiz } })
    const ok = await sse(await turn(c, sid, { action: 'start' }))
    assert.equal(ok.at(-1)!.event, 'done')
    assert.equal((await c.json('GET', `/api/lessons/sessions/${sid}`, 200)).turns.length, 2)

    // 并发：第一轮在跑时第二轮 409
    s.fake.script.push({ text: '慢慢讲'.repeat(30), meta: {} })
    const slow = turn(c, sid, { action: 'hint' })
    await new Promise((r) => setTimeout(r, 5))
    const busy = await turn(c, sid, { action: 'hint' })
    assert.equal(busy.status, 409)
    assert.equal((await sse(await slow)).at(-1)!.event, 'done')

    // 私有尾行无效时，正文和记忆都不提交；重试沿用最后一次有效的历史。
    const prior = await c.json('GET', `/api/lessons/sessions/${sid}`, 200)
    s.fake.script.push({ text: '没有写 META 的回复', meta: null })
    const invalid = await sse(await turn(c, sid, { action: 'hint' }))
    assert.deepEqual(invalid.map(e => e.event), ['student', 'error'])
    assert.deepEqual(await c.json('GET', `/api/lessons/sessions/${sid}`, 200), prior)
    s.fake.script.push({ text: '回到题目。', meta: {} })
    assert.equal((await sse(await turn(c, sid, { action: 'hint' }))).at(-1)!.event, 'done')
    const hist = s.fake.streams.at(-1)!.messages
    assert.ok(hist.every(m => !m.content.includes('没有写 META 的回复')))
    assert.match(hist.at(-1)!.content, /上一次回复格式不完整/)

    // 超预算：错误原样给前端
    s.fake.script.push({ text: 'x', meta: {} })
    const orig = s.fake.chatStream.bind(s.fake)
    s.fake.chatStream = async () => {
      throw new llmMod.BudgetExceededError(1.2, 1.2)
    }
    const b = await sse(await turn(c, sid, { action: 'hint' }))
    assert.equal(b.at(-1)!.event, 'error')
    assert.equal(b.at(-1)!.data.error, '这次要用的额度不够（已花 ¥1.2 / 上限 ¥1.2）')
    assert.equal(b.at(-1)!.data.budget, true)
    assert.equal(b.at(-1)!.data.spentYuan, 1.2)
    assert.equal(b.at(-1)!.data.budgetYuan, 1.2)
    assert.equal(b.at(-1)!.data.budgetEditable, true)
    s.fake.chatStream = orig
  } finally {
    await s.cleanup()
  }
})

test('错题本助教：一道题一个对话；引导 / 直接讲；remember 记进记忆；往年题和换数题的上下文', async () => {
  const s = await lessonSetup()
  try {
    const c = s.client
    await c.json('POST', `${s.C}/syllabus`, 201, { json: {} })
    const pts = (await c.json('GET', `${s.C}/points`, 200)).points
    const eq = pts.find((p: any) => p.name === '矩阵方程')
    const qid = eq.questions[0].id
    await c.json('POST', `${s.C}/attempts`, 201, { json: { questionId: qid, correct: false, confidence: 'maybe', seconds: 60, cause: 'calc_slip', input: 'X=E' } })

    assert.deepEqual(await c.json('GET', `/api/tutor/thread?courseId=${s.course.id}&questionId=${qid}`, 200), { thread: null, messages: [] })
    const th = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: s.course.id, questionId: qid } })
    assert.equal(th.thread.pointId, eq.id)
    assert.equal(th.thread.pointName, '矩阵方程')
    assert.equal(th.thread.question.kind, 'past')
    assert.equal(th.thread.lesson.title, '矩阵方程')
    assert.deepEqual(th.thread.variants, [{ family: 'matrix_equation', label: '矩阵方程' }])
    assert.equal((await c.json('POST', '/api/tutor/threads', 200, { json: { courseId: s.course.id, questionId: qid } })).thread.id, th.thread.id, '一道题一个对话')

    // 学生只点了「我错在哪」、自己没写字：助教说的错因只是推测，不记进记忆
    s.fake.script.push({ text: '先看你写的 $X=E$：移项之后呢？', meta: { judge: null, options: ['A-E', '不知道'], remember: { kind: 'misconception', text: '猜的错因' } } })
    const ev = await sse(await c.post(`/api/tutor/threads/${th.thread.id}/messages`, { mode: 'guide', quick: 'where_wrong' }))
    assert.deepEqual(ev.map((e) => e.event).filter((e, i, a) => a.indexOf(e) === i), ['student', 'delta', 'done'])
    const done = ev.at(-1)!.data
    assert.equal(done.student.text, '我错在哪')
    assert.equal(done.message.remembered, undefined)
    assert.ok(!(await c.json('GET', `${s.C}/memory`, 200)).facts.some((f: any) => f.text === '猜的错因'))
    assert.equal(done.thread.costYuan, 0.001)
    const req = s.fake.streams.at(-1)!
    assert.equal(req.step, 'tutor_turn')
    assert.match(req.system, /模型解答，可能有错/)
    assert.match(req.messages[0].content, /往年题，没有标准答案/)
    assert.match(req.messages[0].content, /原因：计算失误，写的答案：「X=E」/)
    assert.match(req.messages[0].content, /学生点了「我错在哪」/)

    // 换题再回来接着聊：历史在；学生自己写了字，这一轮的 remember 照记
    s.fake.script.push({ text: '对，再往下。', meta: { judge: 'correct', remember: { kind: 'misconception', text: '把 X 当成单位矩阵' } } })
    const typed = (await sse(await c.post(`/api/tutor/threads/${th.thread.id}/messages`, { mode: 'explain', text: '移项得 (A-E)X=B' }))).at(-1)!.data
    assert.equal(typed.message.remembered.text, '把 X 当成单位矩阵')
    const mem = await c.json('GET', `${s.C}/memory`, 200)
    assert.ok(mem.facts.some((f: any) => f.sourceKind === 'tutor' && f.source === `tutor:${th.thread.id}`))
    const back = await c.json('GET', `/api/tutor/thread?courseId=${s.course.id}&questionId=${qid}`, 200)
    assert.deepEqual(back.messages.map((m: any) => m.role), ['student', 'tutor', 'student', 'tutor'])
    assert.equal(back.messages[2].mode, 'explain')
    assert.deepEqual(s.fake.streams.at(-1)!.messages.map((m) => m.role), ['user', 'assistant', 'user'])

    // 换数题：上下文里是程序算的答案
    const V = 'variant:matrix_equation:42'
    await c.json('POST', `${s.C}/attempts`, 201, { json: { questionId: V, pointId: eq.id, correct: false, confidence: 'maybe', seconds: 60, grader: 'cas' } })
    const tv = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: s.course.id, questionId: V } })
    assert.equal(tv.thread.question.kind, 'variant')
    s.fake.script.push({ text: '按程序算的结果讲。', meta: {} })
    await sse(await c.post(`/api/tutor/threads/${tv.thread.id}/messages`, { mode: 'explain' }))
    const vctx = s.fake.streams.at(-1)!.messages[0].content
    assert.match(vctx, /程序算的答案（以它为准）/)
    assert.ok(vctx.includes(math.variantMatrixEquation(42).params.answerContent.slice(0, 20)))

    // 不存在的题、空消息
    assert.equal((await c.req('POST', '/api/tutor/threads', { json: { courseId: s.course.id, questionId: 'nope' } })).status, 404)
    assert.equal((await c.req('POST', `/api/tutor/threads/${th.thread.id}/messages`, { json: { mode: 'guide', text: ' ' } })).status, 400)
    assert.equal((await c.req('POST', '/api/tutor/threads/thr_nope/messages', { json: { mode: 'guide' } })).status, 404)
  } finally {
    await s.cleanup()
  }
})

test('分段计划重新生成后（课程表重排）：旧计划答过的 s1 不算新计划的 s1，没上完的课从头讲', async () => {
  const s = await lessonSetup()
  try {
    const c = s.client
    const syl = await c.json('POST', `${s.C}/syllabus`, 201, { json: {} })
    const lesson = syl.syllabus.chapters.flatMap((ch: any) => ch.lessons).find((l: any) => l.title === '矩阵方程')
    const o = await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })
    const sid = o.session.id
    s.fake.script.push({ text: '开始。', meta: { quiz: rowsQuiz } }, { text: '对。', meta: { judge: 'correct', advance: true } })
    await sse(await turn(c, sid, { action: 'start' }))
    await sse(await turn(c, sid, { action: 'next' }))
    await sse(await turn(c, sid, { action: 'answer', text: '2 行' }))
    assert.equal((await c.json('POST', `/api/lessons/sessions/${sid}/finish`, 200)).lesson.status, 'doing')
    const view = async () => (await c.json('GET', `${s.C}/syllabus`, 200)).syllabus.chapters.flatMap((ch: any) => ch.lessons).find((l: any) => l.id === lesson.id)
    assert.deepEqual((await view()).progress, { total: 3, answered: 1, skipped: 0 })

    // 同一份计划（例如缓存命中重新生成出一样的）：进度照算
    const plan = getPlan(s.handle.ctx.db, s.course.id, lesson.id)!
    savePlan(s.handle.ctx.db, s.course.id, lesson.id, structuredClone(plan), 'model', new Date().toISOString())
    assert.equal((await view()).progress.answered, 1)
    // 重排后这节课的分段计划换成内容不同的一份（同样是 s1–s3）
    savePlan(s.handle.ctx.db, s.course.id, lesson.id, { ...plan, segments: plan.segments.map((x) => ({ ...x, title: `新：${x.title}`, goal: '新的目标' })) }, 'model', new Date().toISOString())
    assert.equal((await view()).progress, null, '旧计划的检查结果不算')
    const again = await c.json('POST', `${s.C}/lessons/${lesson.id}/sessions`, 201, { json: {} })
    assert.equal(again.plan.segments.length, 3, '从头讲，不跳过新计划的 s1')
    assert.ok(!again.session.resumed)
    s.fake.script.push({ text: '开始。', meta: { quiz: rowsQuiz } })
    await sse(await turn(c, again.session.id, { action: 'start' }))
    assert.doesNotMatch(s.fake.streams.at(-1)!.messages[0].content, /上次已经讲过/)
  } finally {
    await s.cleanup()
  }
})

test('段落指针：只按实际过关进段，明确暂缓留待补的段，概念题只考当前目标', async () => {
  const s = await lessonSetup()
  try {
    const c = s.client
    const syl = await c.json('POST', `${s.C}/syllabus`, 201, { json: {} })
    const eq = syl.syllabus.chapters.flatMap((ch: any) => ch.lessons).find((l: any) => l.title === '矩阵方程')
    const sid = (await c.json('POST', `${s.C}/lessons/${eq.id}/sessions`, 201, { json: {} })).session.id
    s.fake.script.push({ text: '开始。', meta: { quiz: rowsQuiz } }, { text: '对。', meta: { advance: true } }, { text: '按顺序移项。', meta: {} })
    const start = (await sse(await turn(c, sid, { action: 'start' }))).at(-1)!.data
    const pass = (await sse(await turn(c, sid, { action: 'answer', text: '2 行', checkId: start.session.gate.checkId }))).at(-1)!.data
    assert.equal(pass.session.segment, 0)
    assert.equal(pass.session.gate.phase, 'passed')
    const entry = (await sse(await turn(c, sid, { action: 'next' }))).at(-1)!.data
    const id = entry.turn.checkCard.checkId
    const wrong = (await sse(await turn(c, sid, { action: 'check', checkId: id, answer: '乱答' }))).at(-1)!.data
    assert.equal(wrong.turn.meta.advance, false)
    assert.equal(wrong.session.segment, 1)
    assert.equal(wrong.session.gate.phase, 'remedy')
    assert.equal((await sse(await turn(c, sid, { action: 'next' }))).at(-1)!.data.session.gate.checkId, id)
    s.fake.script.push({ text: '最后看易错点。', meta: { quiz: quiz('要判断能否求逆，应先求哪个数？', '行列式') } })
    const dSkip = (await sse(await turn(c, sid, { action: 'skip', checkId: id }))).at(-1)!.data
    assert.equal(dSkip.session.segment, 2)
    assert.equal(dSkip.student.text, '先往下（记成没掌握）')
    assert.equal(dSkip.session.gate.kind, 'chat')
    assert.equal(dSkip.session.progress.answered, 1)
    assert.equal(dSkip.session.progress.skipped, 1)
    assert.deepEqual(dSkip.session.progress.unpassed.map((x: any) => x.key), ['s2'])
    s.fake.script.push({ text: '先练眼前这道。', meta: { check: true, advance: true } })
    const request = (await sse(await turn(c, sid, { action: 'ask', text: '出一道题让我练练' }))).at(-1)!.data
    assert.equal(request.turn.checkCard, undefined)
    assert.equal(request.session.gate.checkId, dSkip.session.gate.checkId)
    const fin = await c.json('POST', `/api/lessons/sessions/${sid}/finish`, 200)
    assert.equal(fin.lesson.status, 'doing')
    const resumed = await c.json('POST', `${s.C}/lessons/${eq.id}/sessions`, 201, { json: {} })
    assert.deepEqual(resumed.plan.segments.map((x: any) => x.key), ['s2', 's3'])
    assert.deepEqual(resumed.session.resumed, { done: 1, skipped: 1 })
    s.fake.script.push({ text: '先补上次跳过的。', meta: {} })
    await sse(await turn(c, resumed.session.id, { action: 'start' }))
    assert.match(s.fake.streams.at(-1)!.messages[0].content, /s2「[^」]+」（步骤，有换数检查题，上次跳过）/)
    // 同一节课再开课：例题换一组数；评测重跑（同样第几次开课）时 seed 不变
    const first = await c.json('GET', `/api/lessons/sessions/${sid}`, 200)
    const again = await c.json('POST', `${s.C}/lessons/${eq.id}/sessions`, 201, { json: { restart: true } })
    assert.notEqual(again.examples[0].seed, first.examples[0].seed)
    assert.equal(again.plan.segments.length, 3, '重新上是整节课')
  } finally {
    await s.cleanup()
  }
})

test('认得出的往年题：上课时附程序核算结果；助教用程序按题干算的答案，不要求标「模型解答」', async () => {
  const fake = new LessonFake()
  const s = await setup({ llm: fake })
  try {
    const c = s.client
    const v = math.variantMatrixEquation(7)
    const paper = `某某大学 2024-2025学年第一学期 线性代数 期末考试 B卷\n一、计算题（每题10分，共20分）\n1. ${v.stem}\n2. 计算三阶行列式 D 的值。\n`
    const { course } = await analyzedCourse(c, [['2024-2025期末B卷.txt', paper], ['2023-2024期末A卷.txt', PAPER_B]])
    const C = `/api/courses/${course.id}`
    const eqPoint = (await c.json('GET', `${C}/points`, 200)).points.find((p: any) => p.name === '矩阵方程')
    const qid = eqPoint.questions.find((q: any) => q.stem === v.stem).id
    // 上课：往年题后面附程序核算
    const syl = await c.json('POST', `${C}/syllabus`, 201, { json: {} })
    const lesson = syl.syllabus.chapters.flatMap((ch: any) => ch.lessons).find((l: any) => l.pointIds.includes(eqPoint.id))
    const sid = (await c.json('POST', `${C}/lessons/${lesson.id}/sessions`, 201, { json: {} })).session.id
    fake.script.push({ text: '开始。', meta: {} })
    await sse(await turn(c, sid, { action: 'start' }))
    const ctx0 = fake.streams.at(-1)!.messages[0].content
    assert.match(ctx0, /# 往年题的程序核算\nS\d：/)
    assert.ok(ctx0.includes(v.params.answerContent), '往年题的答案由程序算出')
    // 助教
    await c.json('POST', `${C}/attempts`, 201, { json: { questionId: qid, correct: false, confidence: 'maybe', seconds: 60 } })
    const th = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: course.id, questionId: qid } })
    assert.equal(th.thread.question.answerBy, 'program')
    fake.script.push({ text: '讲解。', meta: {} })
    await sse(await c.post(`/api/tutor/threads/${th.thread.id}/messages`, { mode: 'explain' }))
    const tctx = fake.streams.at(-1)!.messages[0].content
    assert.match(tctx, /程序算的答案（程序按题干算出，以它为准；答案已经核算过，讲解时不要写「模型解答，可能有错」）/)
    assert.doesNotMatch(tctx, /这是往年题，没有标准答案/)
    // 认不出的往年题照旧要求标明
    const other = (await c.json('GET', `${C}/points`, 200)).points.find((p: any) => p.name === '行列式的计算').questions[0].id
    const th2 = await c.json('POST', '/api/tutor/threads', 201, { json: { courseId: course.id, questionId: other } })
    assert.equal(th2.thread.question.answerBy, 'model')
  } finally {
    await s.cleanup()
  }
})

test('JSON 接口超预算：402 { error, budget: true }，中文原样', async () => {
  const s = await lessonSetup()
  try {
    const orig = s.fake.chatJson.bind(s.fake)
    s.fake.chatJson = (async (req: any) => {
      if (req.step === 'syllabus') throw new llmMod.BudgetExceededError(0.4, 0.4)
      return orig(req)
    }) as typeof s.fake.chatJson
    const r = await s.client.req('POST', `${s.C}/syllabus`, { json: {} })
    assert.equal(r.status, 402)
    const j = await r.json()
    assert.equal(j.budget, true)
    assert.equal(j.error, '这次要用的额度不够（已花 ¥0.4 / 上限 ¥0.4）')
    assert.equal(j.budgetYuan, 0.4)
    assert.equal((await s.client.json('GET', `${s.C}/syllabus`, 200)).generating, false, '失败后能再排')
  } finally {
    await s.cleanup()
  }
})

test('分析完自动排课程表：分析任务最后一步排课；考点没变再分析时跳过；课程表的 current 是第 1 节', async () => {
  const fake = new LessonFake()
  const s = await setup({ llm: fake, autoSyllabus: true })
  try {
    const { course, job } = await analyzedCourse(s.client, [
      ['2022-2023期末A卷.txt', PAPER_A],
      ['2023-2024期末A卷.txt', PAPER_B],
    ])
    assert.deepEqual(job.steps.map((x: any) => x.key.replace(/:.*/, '')).slice(-2), ['stats', 'syllabus'])
    assert.equal(job.steps.at(-1).status, 'done')
    assert.equal(job.steps.at(-1).label, '排课程表')
    const syl = await s.client.json('GET', `/api/courses/${course.id}/syllabus`, 200)
    assert.ok(syl.syllabus)
    assert.equal(syl.current.no, 1)
    const first = syl.syllabus.chapters[0].lessons[0]
    assert.equal(first.minutes, 35, '还没有分段计划：按 35 分钟')
    assert.equal(fake.stepsCalled('syllabus'), 1)
    // 再分析一次（没有新卷，考点没变）：排课这一步跳过，不调模型
    const { job: j2 } = await s.client.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: {} })
    const d2 = await s.client.waitJob(j2.id)
    assert.equal(d2.status, 'done')
    assert.equal(d2.steps.at(-1).status, 'skipped')
    assert.equal(fake.stepsCalled('syllabus'), 1)
  } finally {
    await s.cleanup()
  }
})
