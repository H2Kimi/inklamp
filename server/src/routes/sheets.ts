/**
 * 自测单与一页纸（M2-G）：形状见 server/README.md「自测单与一页纸」。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppContext, courseOr404, jsonBody } from '../context.ts'
import { Id, parseOr400 } from '../schemas.ts'
import { generateSelfTest, markGroup, selfTestStatus, selfTestView } from '../sheets/selftest.ts'
import { generateOnePage, onePageView, setExamForm } from '../sheets/onepage.ts'
import { pruneOrphanSheets } from '../sheets/store.ts'
import { examEveRoutes } from './exam-eve.ts'

const GenerateBody = z.object({ regenerate: z.boolean().optional() }).default({})
const MarkBody = z.object({
  pointId: Id,
  mark: z.enum(['know', 'dontknow']),
  /** 看到这一组到标完的秒数（夹在 5 秒到 10 分钟之间） */
  seconds: z.number().min(0).max(24 * 3600).optional(),
})
const FormBody = z.object({ form: z.enum(['closed', 'half', 'open']) })

export function sheetRoutes(ctx: AppContext): Hono {
  // 删除课程的路由不知道 meta 里的自测单和一页纸：启动时把没有课程的清掉
  pruneOrphanSheets(ctx.db)
  const r = new Hono()
  r.route('/', examEveRoutes(ctx))

  r.get('/courses/:id/sheet', (c) => c.json(selfTestView(ctx, courseOr404(ctx, c.req.param('id')))))

  /** 写自测单（同步，约半分钟）：已有且考点没变 200 原样返回；新写 201 */
  r.post('/courses/:id/sheet', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(GenerateBody, await jsonBody(c), '参数')
    const { view, created } = await generateSelfTest(ctx, co, b)
    return c.json(view, created ? 201 : 200)
  })

  r.get('/courses/:id/sheet/status', (c) => c.json(selfTestStatus(ctx, courseOr404(ctx, c.req.param('id')))))

  /** 屏幕上标「会 / 不会」 */
  r.post('/courses/:id/sheet/marks', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(MarkBody, await jsonBody(c), '自评')
    return c.json(markGroup(ctx, co, b))
  })

  r.get('/courses/:id/onepage', (c) => c.json(onePageView(ctx, courseOr404(ctx, c.req.param('id')))))

  r.post('/courses/:id/onepage', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(GenerateBody, await jsonBody(c), '参数')
    const { view, created } = await generateOnePage(ctx, co, b)
    return c.json(view, created ? 201 : 200)
  })

  /** 考试形式（卷头读不到时学生选一次；读得到也可以改） */
  r.put('/courses/:id/onepage/form', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(FormBody, await jsonBody(c), '考试形式')
    return c.json({ form: setExamForm(ctx, co, b.form) })
  })

  return r
}
