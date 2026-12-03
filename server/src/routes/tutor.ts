/**
 * 错题本助教：一道题一个对话。GET 找对话；POST 建（已有就返回）；POST messages（SSE）。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppContext, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { Id, parseOr400 } from '../schemas.ts'
import { replyStream, withFlags } from '../lessons/flags.ts'
import { createThread, prepareMessage, runMessage, threadPayload } from '../lessons/tutor.ts'

const ThreadQuery = z.object({ courseId: Id, questionId: Id })
const MessageBody = z.object({
  mode: z.enum(['guide', 'explain']),
  text: z.string().max(2000, '最多 2000 字').optional(),
  quick: z.enum(['where_wrong', 'why_step', 'explain_point']).optional(),
})

export function tutorRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const marked = (payload: ReturnType<typeof threadPayload>) => ({
    ...payload, messages: payload.thread ? withFlags(ctx.db, 'tutor', payload.thread, payload.messages) : payload.messages,
  })

  r.get('/tutor/thread', (c) => {
    const q = parseOr400(ThreadQuery, c.req.query(), '参数')
    return c.json(marked(threadPayload(ctx, q.courseId, q.questionId)))
  })

  r.post('/tutor/threads', async (c) => {
    const b = parseOr400(ThreadQuery, await jsonBody(c), '参数')
    const { payload, created } = createThread(ctx, b.courseId, b.questionId)
    return c.json(marked(payload), created ? 201 : 200)
  })

  r.post('/tutor/threads/:tid/messages', async (c) => {
    const b = parseOr400(MessageBody, await jsonBody(c), '消息')
    if (b.text !== undefined && b.text.trim() === '' && !b.quick) throw new ApiError(400, '要写点内容，或者选一个快捷追问')
    const prep = prepareMessage(ctx, c.req.param('tid'), b)
    return replyStream(c, ctx, 'tutor', prep.thread, prep.release, (emit, signal) => runMessage(ctx, prep, emit, signal))
  })

  return r
}
