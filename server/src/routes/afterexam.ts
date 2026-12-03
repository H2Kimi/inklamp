/**
 * 考后回忆与转补考（M2-H）。接口说明见 server/README.md「考后回忆与转补考」。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { RECALL_NOTES_MAX } from '@exam/core/afterexam/index.ts'
import { type AppContext, courseOr404, formBody, formFiles, formString, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { listCourses } from '../repo.ts'
import { ExamAt, parseOr400 } from '../schemas.ts'
import { prepareImage } from '../vision-store.ts'
import { briefOf, convertMakeup, itemAction, matchRecall, patchRecall, undoMakeup, viewOf } from '../afterexam/service.ts'
import { quotePhoto, readPhoto } from '../afterexam/photo.ts'

const Mark = z.enum(['hit', 'miss', 'unsure'])
const RecallBody = z.object({
  marks: z.record(z.string().min(1).max(128), Mark.nullable()).optional(),
  notes: z.string().max(RECALL_NOTES_MAX).optional(),
  score: z.number().min(0).max(1000).nullable().optional(),
  status: z.enum(['draft', 'done', 'skipped']).optional(),
})
const MatchBody = z.object({ notes: z.string().max(RECALL_NOTES_MAX) })
const ItemBody = z.discriminatedUnion('do', [
  z.object({ do: z.literal('add'), name: z.string().trim().min(1).max(40).optional() }),
  z.object({ do: z.literal('ignore') }),
  z.object({ do: z.literal('restore') }),
])
const MakeupBody = z.object({ examAt: ExamAt.nullable() })

export function afterExamRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const C = '/courses/:id/afterexam'

  /** 每门课的摘要：首页、课程页头、「考完了？」提示用 */
  r.get('/afterexam', (c) => c.json({ courses: listCourses(ctx.db).map((co) => briefOf(ctx, co)) }))

  r.get(C, (c) => c.json(viewOf(ctx, courseOr404(ctx, c.req.param('id')))))

  /** 记回忆（自动保存）：标记只传改了的（null = 清掉），也可以带补充文字、估分、状态 */
  r.put(`${C}/recall`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(RecallBody, await jsonBody(c), '回忆')
    if (Object.keys(b.marks ?? {}).length > 2000) throw new ApiError(400, '一次标记太多')
    patchRecall(ctx, co, b)
    return c.json(viewOf(ctx, co))
  })

  /** 补充文字对到考点上（调一次便宜模型） */
  r.post(`${C}/recall/match`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(MatchBody, await jsonBody(c), '补充的文字')
    const res = await matchRecall(ctx, co, b.notes)
    return c.json({ ...viewOf(ctx, courseOr404(ctx, co.id)), costYuan: res.costYuan })
  })

  /** 补充里对不上的一条：加进考点 / 不用 / 恢复 */
  r.post(`${C}/recall/items/:i`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const i = Number(c.req.param('i'))
    if (!Number.isInteger(i) || i < 0) throw new ApiError(404, '这一条不存在，刷新一下')
    itemAction(ctx, co, i, parseOr400(ItemBody, await jsonBody(c), '操作'))
    return c.json(viewOf(ctx, courseOr404(ctx, co.id)))
  })

  /** 拍一张记下的题：先报价（multipart image：预处理好的 JPEG） */
  r.post(`${C}/photo/quote`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const images = formFiles(await formBody(c), 'image')
    if (images.length !== 1) throw new ApiError(400, '请上传一张照片')
    return c.json(await quotePhoto(ctx, co.id, prepareImage(new Uint8Array(await images[0].arrayBuffer()))))
  })

  /** 按报价识别（multipart image + quote），返回识别出的文字 */
  r.post(`${C}/photo/read`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const form = await formBody(c)
    const images = formFiles(form, 'image')
    const quote = formString(form, 'quote')
    if (images.length !== 1 || !quote || !/^[a-f0-9]{64}$/.test(quote)) throw new ApiError(400, '请上传一张照片并带上报价')
    return c.json(await readPhoto(ctx, co.id, prepareImage(new Uint8Array(await images[0].arrayBuffer())), quote))
  })

  /** 转成补考复习，或改补考日期：{ examAt: 'YYYY-MM-DD' | null }（null = 还不知道，先按 4 周后排） */
  r.post(`${C}/makeup`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(MakeupBody, await jsonBody(c), '补考日期')
    convertMakeup(ctx, co, b.examAt)
    return c.json(viewOf(ctx, courseOr404(ctx, co.id)))
  })

  /** 不转了：考试日期和只求及格恢复成转之前的 */
  r.delete(`${C}/makeup`, (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    undoMakeup(ctx, co)
    return c.json(viewOf(ctx, courseOr404(ctx, co.id)))
  })

  return r
}
