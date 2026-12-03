/**
 * 示例课的接口（形状见 server/README.md「示例课」）：
 *   GET  /api/sample                         有没有示例课可导入、已经导入的是哪一门
 *   POST /api/sample                         导入示例课（已经有了就返回它）
 *   GET  /api/courses/:id/sample/replay      示例课堂回放（只读，不调模型）
 */
import { Hono } from 'hono'
import { type AppContext, courseOr404 } from '../context.ts'
import { courseView } from '../routes/courses.ts'
import { withFlags } from '../lessons/flags.ts'
import { cleanupOrphanReplays, findSampleCourse, importSample, sampleAvailable, sampleMark, sampleReplay } from './index.ts'

export function sampleRoutes(ctx: AppContext, packPath?: string): Hono {
  const r = new Hono()

  r.get('/sample', (c) => {
    cleanupOrphanReplays(ctx)
    const co = findSampleCourse(ctx)
    return c.json({
      available: sampleAvailable(packPath),
      courseId: co?.id ?? null,
      lessonId: co ? sampleMark(co)!.lessonId : null,
    })
  })

  r.post('/sample', async (c) => {
    const res = await importSample(ctx, packPath)
    return c.json(
      { course: courseView(ctx, res.course), lessonId: res.lessonId, created: res.created, ...(res.counts ? { counts: res.counts } : {}) },
      res.created ? 201 : 200,
    )
  })

  r.get('/courses/:id/sample/replay', (c) => {
    const replay = sampleReplay(ctx, courseOr404(ctx, c.req.param('id')))
    return c.json({ ...replay, turns: withFlags(ctx.db, 'lesson', replay.session, replay.turns) })
  })

  return r
}
