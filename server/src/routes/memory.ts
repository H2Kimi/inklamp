/**
 * 课堂记忆：GET 四类分组；POST 学生自己加一条；PATCH / DELETE 单条；DELETE 清空（不动作答和掌握度）。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppContext, courseOr404, jsonBody } from '../context.ts'
import { Id, parseOr400 } from '../schemas.ts'
import { addFact, clearCourseMemory, memoryPayload, patchMemory, removeMemory } from '../lessons/memory.ts'

const Kind = z.enum(['preference', 'notation', 'misconception', 'note'])
const MemoryPatch = z
  .object({
    summary: z.array(z.string().max(200)).min(1).max(8),
    performance: z.string().max(300).nullable(),
    kind: Kind,
    text: z.string().max(500),
    status: z.enum(['open', 'answered']),
    answer: z.string().max(1000).nullable(),
  })
  .partial()
const FactCreate = z.object({ kind: Kind, text: z.string().trim().min(1).max(500), lessonId: Id.optional(), pointIds: z.array(Id).max(10).optional() })

export function memoryRoutes(ctx: AppContext): Hono {
  const r = new Hono()

  r.get('/courses/:id/memory', (c) => c.json(memoryPayload(ctx, courseOr404(ctx, c.req.param('id')))))

  r.post('/courses/:id/memory', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(FactCreate, await jsonBody(c), '记忆')
    return c.json(addFact(ctx, co, b), 201)
  })

  r.patch('/courses/:id/memory/:mid', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(MemoryPatch, await jsonBody(c), '记忆')
    return c.json(patchMemory(ctx, co, c.req.param('mid'), b))
  })

  r.delete('/courses/:id/memory/:mid', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    removeMemory(ctx, co, c.req.param('mid'))
    return c.json({ ok: true })
  })

  r.delete('/courses/:id/memory', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json({ ok: true, deleted: clearCourseMemory(ctx, co) })
  })

  return r
}
