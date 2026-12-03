/**
 * 模拟冲刺（M2-E）的接口。形状见 server/README.md「模拟冲刺」。
 *
 *   GET    /courses/:id/mocks              做过的模拟卷、分数走势、做到一半的、没开始的草稿
 *   POST   /courses/:id/mocks              { length } 组一套新卷（草稿，带报价）
 *   GET    /mocks/:mid                     这套卷（草稿 / 考场 / 成绩单，按状态）
 *   POST   /mocks/:mid/prepare             SSE：AI 出题、配答案（progress… → done | error）
 *   POST   /mocks/:mid/start               开考
 *   PUT    /mocks/:mid/answers             自动保存作答和标记（兼心跳）
 *   POST   /mocks/:mid/pause | resume      暂停、继续
 *   POST   /mocks/:mid/submit              { selfGrade?, answers?, flags? } 交卷（时间到由后端自动交）
 *   POST   /mocks/:mid/grade               让 AI 判还没判的大题
 *   PATCH  /mocks/:mid/items/:ord          { score } 自评、改 AI 的分
 *   POST   /mocks/:mid/confirm             确认全部 AI 判的分
 *   DELETE /mocks/:mid                     放弃没交卷的卷子（草稿、做到一半的）
 *   GET    /mock/next                      首页「下一步」要不要做模拟卷
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { mock } from '@exam/core'
import { examStage } from '@exam/core/learner/exam-eve.ts'
import { makeupOf } from '../afterexam/service.ts'
import { type AppContext, courseOr404, jsonBody } from '../context.ts'
import { ApiError, needKey } from '../errors.ts'
import { listCourses } from '../repo.ts'
import { sampleMark } from '../sample/index.ts'
import { sseRun } from '../lessons/common.ts'
import { createDraft } from '../mock/assemble.ts'
import { TIME_UP_GRACE_SEC, clockView, historyPayload, mockOr404, mockPayload, nextMock, pauseMock, resumeMock, saveAnswers, settle, startMock, submitMock, writeLateAnswers } from '../mock/exam.ts'
import { aiGradeMock, confirmAll, setItemScore } from '../mock/grading.ts'
import { needsPrepare, prepareMock } from '../mock/prepare.ts'
import { deleteMock, listItems } from '../mock/store.ts'
import { parseOr400 } from '../schemas.ts'

const Cell = z.string().max(40)
const Answer = z
  .object({
    choice: z.array(z.string().regex(/^[A-Ha-h]$/)).max(8).optional(),
    text: z.string().max(5000, '一道题最多写 5000 字').optional(),
    cells: z.array(z.array(Cell).max(10)).max(10).optional(),
    paper: z.boolean().optional(),
  })
  .nullable()
const Ord = z.string().regex(/^\d{1,3}$/)
const AnswerBody = z.object({
  answers: z.record(Ord, Answer).optional(),
  flags: z.record(Ord, z.boolean()).optional(),
})
/** timeUp：浏览器的倒计时走完了（和后端差几秒以内也按时间到交卷） */
const SubmitBody = AnswerBody.extend({ selfGrade: z.boolean().optional(), timeUp: z.boolean().optional() })
const CreateBody = z.object({ length: z.enum(['full', 'half', 'quick']) })
const ScoreBody = z.object({ score: z.number().min(0).max(1000) })

export function mockRoutes(ctx: AppContext): Hono {
  const r = new Hono()

  r.get('/courses/:id/mocks', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json(historyPayload(ctx, co))
  })

  r.post('/courses/:id/mocks', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(CreateBody, await jsonBody(c), '参数')
    const hist = historyPayload(ctx, co)
    if (hist.active) throw new ApiError(409, '还有一套没做完，先做完或者放弃那一套', { activeId: hist.active.id })
    const { mock } = createDraft(ctx, co, b.length)
    return c.json(mockPayload(ctx, co, mock), 201)
  })

  r.get('/mocks/:mid', (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    return c.json(mockPayload(ctx, course, m))
  })

  r.post('/mocks/:mid/prepare', (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    if (m.status !== 'draft') throw new ApiError(409, '这套卷已经开考了')
    // 要调模型却没接上 AI：开流之前报 HTTP 错误
    if (needsPrepare(listItems(ctx.db, m.id)) && !ctx.llm()) needKey()
    return sseRun(
      c,
      () => {},
      async (emit) => {
        await prepareMock(ctx, m.id, (p) => {
          void emit('delta', p)
        })
        const fresh = mockOr404(ctx, m.id)
        await emit('done', mockPayload(ctx, course, fresh.m))
      },
      ctx,
    )
  })

  r.post('/mocks/:mid/start', (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    const next = startMock(ctx, course, m)
    return c.json(mockPayload(ctx, course, next))
  })

  r.put('/mocks/:mid/answers', async (c) => {
    const b = parseOr400(AnswerBody, await jsonBody(c), '作答')
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    const next = saveAnswers(ctx, course, m, b)
    const p = mockPayload(ctx, course, next)
    return c.json({ status: next.status, clock: 'clock' in p ? p.clock : null })
  })

  r.post('/mocks/:mid/pause', (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    return c.json(mockPayload(ctx, course, pauseMock(ctx, course, m)))
  })

  r.post('/mocks/:mid/resume', (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    const s = settle(ctx, course, m)
    return c.json(mockPayload(ctx, course, resumeMock(ctx, s)))
  })

  r.post('/mocks/:mid/submit', async (c) => {
    const b = parseOr400(SubmitBody, await jsonBody(c), '交卷')
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    const at = ctx.now().toISOString()
    // 时间到交卷时带来的最后几秒作答：后端可能也已经到点，先在宽限内存下，再结算、判分（不然会被自动交卷丢掉）
    if (b.timeUp && (b.answers || b.flags) && m.status === 'doing' && mock.settleClock(m.clock, at).event === 'timeout'
        && mock.overdueSec(m.clock, at) <= TIME_UP_GRACE_SEC) {
      writeLateAnswers(ctx, m, b)
    }
    let cur = settle(ctx, course, m, at)
    if (cur.status === 'doing' || cur.status === 'paused') {
      if (b.timeUp && (cur.status === 'paused' || mock.remainingAt(cur.clock, at) > TIME_UP_GRACE_SEC)) {
        throw new ApiError(409, cur.status === 'paused' ? '考试已暂停' : '考试时间还没到', { status: cur.status, clock: clockView(ctx, cur, at) })
      }
      // 交卷时带上最后一次没来得及存的作答
      if (b.answers || b.flags) writeLateAnswers(ctx, cur, b)
      cur = submitMock(ctx, course, cur, b.timeUp ? 'timeout' : 'manual', b.selfGrade)
    } else if (cur.status === 'draft') throw new ApiError(409, '还没开考', { status: cur.status, clock: clockView(ctx, cur, at) })
    return c.json(mockPayload(ctx, course, cur))
  })

  r.post('/mocks/:mid/grade', async (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    if (m.status !== 'submitted') throw new ApiError(409, '交卷以后才能判分')
    const pending = listItems(ctx.db, m.id).some((it) => it.grade?.status === 'pending_ai')
    if (pending && !ctx.llm()) needKey()
    const r2 = pending ? await aiGradeMock(ctx, course, m.id) : { failed: 0 }
    const fresh = mockOr404(ctx, m.id)
    return c.json({ ...mockPayload(ctx, course, fresh.m), graded: { failed: r2.failed, ...(r2.error ? { error: r2.error } : {}) } })
  })

  r.patch('/mocks/:mid/items/:ord', async (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    const ord = Number(parseOr400(Ord, c.req.param('ord'), '题号'))
    const b = parseOr400(ScoreBody, await jsonBody(c), '分数')
    const next = setItemScore(ctx, course, m, ord, b.score)
    return c.json(mockPayload(ctx, course, next))
  })

  r.post('/mocks/:mid/confirm', (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    if (m.status !== 'submitted') throw new ApiError(409, '交卷以后才能确认')
    return c.json(mockPayload(ctx, course, confirmAll(ctx, course, m)))
  })

  r.delete('/mocks/:mid', (c) => {
    const { m, course } = mockOr404(ctx, c.req.param('mid'))
    const cur = settle(ctx, course, m)
    if (cur.status === 'submitted') throw new ApiError(409, '交过卷的模拟卷留着看复盘，不能删')
    deleteMock(ctx.db, m.id)
    return c.json({ ok: true })
  })

  r.get('/mock/next', c => {
    const courses = listCourses(ctx.db)
    const now = ctx.now()
    const candidates = c.req.query('regular') === '1'
      ? courses.filter(co => examStage(makeupOf(ctx, co)?.known === false ? null : co.examAt, now).phase === 'regular')
      : courses
    const next = nextMock(ctx, candidates)
    // 自己的课进入考前阶段后，仍可接着做示例卷，但不推荐新开一张示例卷。
    const sampleOnly = next?.kind === 'new' && candidates.every(co => sampleMark(co)) && courses.some(co => !sampleMark(co))
    return c.json({ next: sampleOnly ? null : next })
  })

  return r
}
