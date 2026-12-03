/**
 * 公共课包的接口（形状见 server/README.md「公共课包」）：
 *   GET  /api/public-courses                 这个版本带的公共课（课程名、章节、知识点数、题数、简介，导入过的给出课程 id）
 *   POST /api/public-courses/:id/import      导入一门（填课程名、考试日期、基础）；已经导入过就返回那一门
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppContext, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { courseView } from '../routes/courses.ts'
import { PackImportFields, parseOr400 } from '../schemas.ts'
import { findPublicCourse, importPublicCourse, publicCatalog } from './index.ts'

const PublicId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, '公共课的编号不对')

export function publicCourseRoutes(ctx: AppContext, dir?: string): Hono {
  const r = new Hono()

  r.get('/public-courses', async (c) => {
    const list = await publicCatalog(dir)
    return c.json({
      courses: list.map((e) => ({ ...e.info, courseId: findPublicCourse(ctx, e.info.id)?.id ?? null })),
    })
  })

  r.post('/public-courses/:id/import', async (c) => {
    const id = parseOr400(PublicId, c.req.param('id'), '公共课')
    const body = parseOr400(PackImportFields, await jsonBody(c), '导入设置')
    const res = await importPublicCourse(ctx, id, { base: body.base, ...(body.name ? { name: body.name } : {}), ...(body.examAt ? { examAt: body.examAt } : {}) }, dir)
    if (!res.course) throw new ApiError(500, '导入没成功')
    return c.json({ course: courseView(ctx, res.course), created: res.created, ...(res.counts ? { counts: res.counts } : {}) }, res.created ? 201 : 200)
  })

  return r
}
