/**
 * 拍照作答判分（M2-L）。接口说明见 server/README.md「拍照作答判分」，逻辑在 src/photo-grade/。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { vision } from '@exam/core'
import { STUDENT_TEXT_MAX } from '@exam/core/photo-grade/index.ts'
import { type AppContext, courseOr404, formBody, formFiles, formString, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { parseOr400 } from '../schemas.ts'
import { prepareImage } from '../vision-store.ts'
import {
  MAX_PHOTOS, confirmRecord, createDraft, deletePhotos, discardDraft, gradeRecord, listRecords, mockView, recordOr404, regradeRecord, viewOf,
} from '../photo-grade/service.ts'
import { listImages } from '../photo-grade/store.ts'

const GradeBody = z.object({ quote: z.string().regex(/^[a-f0-9]{64}$/) })
const RegradeBody = z.object({ text: z.string().max(STUDENT_TEXT_MAX + 200) })
const ConfirmBody = z.object({ score: z.number().min(0).max(1000) })
const QUESTION_ID = /^[\s\S]{1,300}$/

export function photoGradeRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const C = '/courses/:id/photo-grades'

  /** 一道题的拍照判分（练习页、错题本：?questionId=，新的在前、最多 5 份）；一套模拟卷的（?mockId=&ord=） */
  r.get(C, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const ordRaw = c.req.query('ord')
    const ord = ordRaw !== undefined && ordRaw !== '' ? Number(ordRaw) : undefined
    if (ord !== undefined && (!Number.isInteger(ord) || ord < 0)) throw new ApiError(400, 'ord 不对')
    const recs = listRecords(ctx, co, { questionId: c.req.query('questionId') || undefined, mockId: c.req.query('mockId') || undefined, ord })
    return c.json({ grades: await Promise.all(recs.map((rec) => viewOf(ctx, co, rec))) })
  })

  /**
   * 选好照片（multipart：image 1–3 张浏览器处理过的 JPEG；questionId [+ pointId、seconds]，或 mockId + ord）：
   * 存在本机，返回带报价的草稿
   */
  r.post(C, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const form = await formBody(c)
    const files = formFiles(form, 'image')
    if (files.length < 1 || files.length > MAX_PHOTOS) throw new ApiError(400, `一次选 1 到 ${MAX_PHOTOS} 张照片`)
    if (files.some((f) => f.size > vision.MAX_VISION_IMAGE_BYTES)) throw new ApiError(413, '每张照片最多 2 MB')
    const images = []
    for (const f of files) images.push(prepareImage(new Uint8Array(await f.arrayBuffer())))
    const questionId = formString(form, 'questionId')
    const mockId = formString(form, 'mockId')
    const ordRaw = formString(form, 'ord')
    const secondsRaw = formString(form, 'seconds')
    if (questionId && !QUESTION_ID.test(questionId)) throw new ApiError(400, '题目 id 不对')
    const ord = ordRaw !== undefined ? Number(ordRaw) : undefined
    if (ord !== undefined && (!Number.isInteger(ord) || ord < 0)) throw new ApiError(400, 'ord 不对')
    const pointId = formString(form, 'pointId')
    const rec = createDraft(ctx, co, {
      ...(mockId ? { mockId, ...(ord !== undefined ? { ord } : {}) } : questionId ? { questionId } : {}),
      ...(pointId && pointId.length <= 128 ? { pointId } : {}),
      ...(secondsRaw !== undefined && Number.isFinite(Number(secondsRaw)) ? { seconds: Number(secondsRaw) } : {}),
      images,
    })
    return c.json({ grade: await viewOf(ctx, co, rec) }, 201)
  })

  r.get(`${C}/:gid`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json({ grade: await viewOf(ctx, co, recordOr404(ctx, co, c.req.param('gid'))) })
  })

  /** 第 n 张照片（只在本机，看完对照识别出的字） */
  r.get(`${C}/:gid/images/:n`, (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const rec = recordOr404(ctx, co, c.req.param('gid'))
    const n = Number(c.req.param('n'))
    const img = listImages(ctx.db, rec.id).find((i) => i.ord === n)?.jpeg
    if (!img) throw new ApiError(404, '这张照片已经删了')
    return c.body(new Uint8Array(img), 200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
  })

  /** 按报价判：{ quote } → { grade, mock? }（模拟卷里的题带上整套卷） */
  r.post(`${C}/:gid/grade`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(GradeBody, await jsonBody(c), '报价')
    const rec = await gradeRecord(ctx, co, c.req.param('gid'), b.quote)
    const mock = rec.mockId ? mockView(ctx, co, rec.mockId) : undefined
    return c.json({ grade: await viewOf(ctx, co, rec), ...(mock ? { mock } : {}) })
  })

  /** 识别错了，改完字再判：{ text } → { grade, mock? } */
  r.post(`${C}/:gid/regrade`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(RegradeBody, await jsonBody(c), '解答')
    const rec = await regradeRecord(ctx, co, c.req.param('gid'), b.text)
    const mock = rec.mockId ? mockView(ctx, co, rec.mockId) : undefined
    return c.json({ grade: await viewOf(ctx, co, rec), ...(mock ? { mock } : {}) })
  })

  /** 确认 AI 的分或改分：{ score } → { grade, result?, mock? }（result 同 POST /attempts 的返回，第一次确认才有） */
  r.post(`${C}/:gid/confirm`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(ConfirmBody, await jsonBody(c), '分数')
    const out = confirmRecord(ctx, co, c.req.param('gid'), b.score)
    return c.json({ grade: await viewOf(ctx, co, out.rec), ...(out.attempt ? { result: out.attempt } : {}), ...(out.mock ? { mock: out.mock } : {}) })
  })

  /** 删照片（判分结果和识别出的字留着） */
  r.delete(`${C}/:gid/images`, async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const rec = recordOr404(ctx, co, c.req.param('gid'))
    deletePhotos(ctx, rec)
    return c.json({ grade: await viewOf(ctx, co, rec) })
  })

  /** 不判了：删掉草稿（照片一起删）；判过的 409 */
  r.delete(`${C}/:gid`, (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    discardDraft(ctx, recordOr404(ctx, co, c.req.param('gid')))
    return c.json({ ok: true })
  })

  return r
}
