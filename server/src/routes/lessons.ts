/**
 * 课堂：课程表、课的状态、开课、会话、每一轮（SSE）、下课。形状见 server/README.md「课堂」。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppContext, courseOr404, jsonBody } from '../context.ts'
import { Id, parseOr400 } from '../schemas.ts'
import { flagRoutes, replyStream, withFlags } from '../lessons/flags.ts'
import { finishSession, openSession, prepareTurn, runTurn, sessionPayload } from '../lessons/session.ts'
import { generateSyllabus, setStatus, syllabusView } from '../lessons/syllabus.ts'

const SyllabusBody = z.object({ regenerate: z.boolean().optional() }).default({})
const LessonPatch = z.object({ status: z.enum(['todo', 'doing', 'done', 'skip']) })
const SessionBody = z.object({ restart: z.boolean().optional() }).default({})
const TurnBody = z.object({
  action: z.enum(['start', 'answer', 'ask', 'next', 'rephrase', 'hint', 'check', 'skip']),
  text: z.string().max(2000, '最多 2000 字').optional(),
  checkId: Id.optional(),
  answer: z.string().max(2000, '答案最多 2000 字').optional(),
  confidence: z.enum(['sure', 'maybe', 'guess']).optional(),
  seconds: z.number().min(0).max(24 * 3600).optional(),
})

export function lessonRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  r.route('/', flagRoutes(ctx))
  const marked = (payload: ReturnType<typeof sessionPayload>) => ({
    ...payload, turns: withFlags(ctx.db, 'lesson', payload.session, payload.turns),
  })

  r.get('/courses/:id/syllabus', (c) => c.json(syllabusView(ctx, courseOr404(ctx, c.req.param('id')))))

  /** 排课（同步）：已有且不 regenerate 时直接返回 200；新排 201 */
  r.post('/courses/:id/syllabus', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(SyllabusBody, await jsonBody(c), '排课参数')
    const { view, created } = await generateSyllabus(ctx, co, b)
    return c.json(view, created ? 201 : 200)
  })

  r.patch('/courses/:id/lessons/:lid', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(LessonPatch, await jsonBody(c), '课的状态')
    return c.json({ lesson: setStatus(ctx, co, c.req.param('lid'), b.status) })
  })

  /** 开课：返回进行中的会话（200）或新开一个（201）；restart 时旧的置 abandoned */
  r.post('/courses/:id/lessons/:lid/sessions', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(SessionBody, await jsonBody(c), '开课参数')
    const { payload, created } = await openSession(ctx, co.id, c.req.param('lid'), b)
    return c.json(marked(payload), created ? 201 : 200)
  })

  r.get('/lessons/sessions/:sid', (c) => c.json(marked(sessionPayload(ctx, c.req.param('sid')))))

  /** 一轮（SSE）：student → delta… → check? → done，或 error */
  r.post('/lessons/sessions/:sid/turns', async (c) => {
    const b = parseOr400(TurnBody, await jsonBody(c), '这一轮')
    const prep = prepareTurn(ctx, c.req.param('sid'), b)
    return replyStream(c, ctx, 'lesson', prep.session, prep.release, (emit, signal) => runTurn(ctx, prep, emit, signal))
  })

  r.post('/lessons/sessions/:sid/finish', async (c) => {
    const { written, payload } = await finishSession(ctx, c.req.param('sid'))
    return c.json({ written, ...marked(payload) })
  })

  return r
}
