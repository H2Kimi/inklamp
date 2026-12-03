import { Hono } from 'hono'
import { z } from 'zod'
import type { PlanItem } from '@exam/core'
import { type AppContext, courseOr404 } from '../context.ts'
import { ApiError } from '../errors.ts'
import { PlanQuery } from '../schemas.ts'
import { SCOPES, MAX_CODE } from '../offline/format.ts'
import { READER_FILE, readerScript, renderOfflineHtml } from '../offline/html.ts'
import { importScores } from '../offline/import.ts'
import { makePack } from '../offline/pack.ts'
import { learnRoutes } from './learn.ts'

const exportBody = z.strictObject({
  scope: z.enum(['today', 'mistakes', 'must', 'all']),
  plan: PlanQuery.pick({ budgetMin: true, startTime: true, bedtime: true }).strict().optional(),
  asset: z.string().max(100).regex(READER_FILE).optional(),
})
const actions = new Set(['pretest', 'practice', 'review', 'interleave', 'mock'])

export function offlineRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const plans = learnRoutes(ctx)
  r.post('/courses/:id/offline/export', async c => {
    const course = courseOr404(ctx, c.req.param('id'))
    const body = exportBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw new ApiError(400, '请选择练习范围，重新导出')
    const { scope, plan, asset } = body.data
    const today = new Set<string>()
    if (scope === 'today') {
      // 复用桌面当天计划的完整排程（含跨课预算、休息、补考加权），全程在进程内。
      const query = new URLSearchParams()
      for (const [k, value] of Object.entries(plan ?? {})) query.set(k, String(value))
      const res = await plans.request('/plan?' + query)
      if (!res.ok) throw new ApiError(400, '暂时排不出今天的任务，请换个范围')
      const data = await res.json() as { plan: { items: PlanItem[] } }
      for (const item of data.plan.items) {
        if (item.courseId === course.id && actions.has(item.action)) today.add(item.pointId)
      }
    }
    const pack = makePack(ctx, course, scope, today)
    const html = renderOfflineHtml(pack, await readerScript(ctx.config, asset))
    const name = course.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 60)
    const filename = `${name}－${SCOPES[scope]}－手机练习.html`
    return c.body(html, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `attachment; filename="Inklamp.html"; filename*=UTF-8''${encodeURIComponent(Buffer.from(filename).toString('utf8'))}`,
    })
  })
  r.post('/courses/:id/offline/import', async c => {
    const course = courseOr404(ctx, c.req.param('id'))
    const raw = await c.req.text()
    if (Buffer.byteLength(raw) > MAX_CODE + 64) throw new ApiError(413, '成绩文字太长，请一次粘贴一段')
    let body: unknown
    try { body = JSON.parse(raw) } catch { throw new ApiError(400, '请粘贴手机导出的成绩文字') }
    const parsed = z.strictObject({ code: z.string().min(1) }).safeParse(body)
    if (!parsed.success) throw new ApiError(400, '请粘贴手机导出的成绩文字')
    return c.json(importScores(ctx, course, parsed.data.code))
  })
  return r
}
