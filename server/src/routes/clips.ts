/**
 * B 站片段接口：找片段（后台）、片段列表、隐藏（换一个）、记观看、扫码登录。
 * 实现在 server/src/bili/。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { tutor } from '@exam/core'
import type { AppContext } from '../context.ts'
import { courseOr404, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { parseOr400 } from '../schemas.ts'
import {
  ClipSearchError,
  getClip,
  lessonClipsView,
  queueClipSearch,
  recordView,
  setClipHidden,
} from '../bili/index.ts'
import { BiliLogin } from '../bili/login.ts'
import { getPlan, getSyllabus } from '../lessons/store.ts'

const SearchBody = z.object({ lessonId: z.string().trim().min(1).max(128), force: z.boolean().optional() })
const HideBody = z.object({ hidden: z.boolean().optional() })
const ViewBody = z.object({ seconds: z.number().int().min(0).max(86400).optional() })
const BiliSettingsBody = z.object({ cookie: z.string().max(8192) })
const BiliQrPollBody = z.object({ id: z.uuid() })

/**
 * 观看记录要带考点，复测效果才算得出来。片段自己没记考点时（以前导入的课程包片段）按这节课的分段计划现补：
 * 计划里的那一段；没有计划的整节课一段 lesson 用课程表里这节课的考点。
 */
function clipPointIds(ctx: AppContext, clip: { courseId: string; lessonId: string; segmentKey: string; pointIds: string[] }): string[] {
  if (clip.pointIds.length) return clip.pointIds
  const seg = getPlan(ctx.db, clip.courseId, clip.lessonId)?.segments.find((s) => s.key === clip.segmentKey)
  if (seg) return seg.pointIds
  if (clip.segmentKey !== 'lesson') return []
  const syl = getSyllabus(ctx.db, clip.courseId)
  return (syl && tutor.syllabusLessons(syl.syllabus).find((l) => l.id === clip.lessonId)?.pointIds) || []
}

export function clipRoutes(ctx: AppContext): Hono {
  const r = new Hono()

  /** 后台给一节课找片段：{ lessonId, force? } → 202 { status: 'running' } 或 200 { status: 'done' | 'failed' | 'running' } */
  r.post('/courses/:id/clips/search', async (c) => {
    courseOr404(ctx, c.req.param('id'))
    const body = parseOr400(SearchBody, await jsonBody(c))
    try {
      const q = queueClipSearch(ctx, { courseId: c.req.param('id'), lessonId: body.lessonId, force: body.force })
      return c.json({ status: q.status }, q.started ? 202 : 200)
    } catch (e) {
      if (e instanceof ClipSearchError) throw new ApiError(e.status, e.message)
      throw e
    }
  })

  /** 一节课的片段：{ status, error, updatedAt, segments: { [key]: Clip[] }, searchUrl, searchUrls } */
  r.get('/courses/:id/clips', (c) => {
    courseOr404(ctx, c.req.param('id'))
    const lessonId = (c.req.query('lessonId') ?? '').trim()
    if (!lessonId || lessonId.length > 128) throw new ApiError(400, '要带 lessonId')
    const view = lessonClipsView(ctx, c.req.param('id'), lessonId)
    if (!view) throw new ApiError(404, '课程不存在')
    return c.json(view)
  })

  /** 一个片段（开场回顾的「回看片段」按 id 取）：{ clip }；隐藏了的也返回（hidden: true） */
  r.get('/clips/:id', (c) => {
    const clip = getClip(ctx.db, c.req.param('id'))
    if (!clip) throw new ApiError(404, '片段不存在')
    return c.json({ clip })
  })

  /** 换一个：隐藏这个片段（{ hidden: false } 取消隐藏） */
  r.post('/clips/:id/hide', async (c) => {
    const body = parseOr400(HideBody, await jsonBody(c))
    const id = c.req.param('id')
    if (!getClip(ctx.db, id)) throw new ApiError(404, '片段不存在')
    const hidden = body.hidden ?? true
    setClipHidden(ctx.db, id, hidden)
    return c.json({ ok: true, hidden })
  })

  /** 记一次观看（{ seconds? } 是按点了播放后的计时估的观看秒数） */
  r.post('/clips/:id/view', async (c) => {
    const body = parseOr400(ViewBody, await jsonBody(c))
    const clip = getClip(ctx.db, c.req.param('id'))
    if (!clip) throw new ApiError(404, '片段不存在')
    const viewId = recordView(ctx.db, { ...clip, pointIds: clipPointIds(ctx, clip) }, ctx.now().toISOString(), body.seconds ?? null)
    return c.json({ ok: true, viewId })
  })

  const login = new BiliLogin(ctx)
  r.get('/settings/bili', async (c) => c.json(await login.account()))
  // 轮询成功会保存凭证，和生成二维码一样需通过本机 Origin 校验。
  r.post('/settings/bili/qr', async (c) => c.json(await login.start()))
  r.post('/settings/bili/qr/poll', async (c) => {
    const { id } = parseOr400(BiliQrPollBody, await jsonBody(c))
    return c.json(await login.poll(id))
  })
  /** 开发用接口，沿用原请求和响应形状。 */
  r.put('/settings/bili', async (c) => {
    const body = parseOr400(BiliSettingsBody, await jsonBody(c))
    if (!login.saveDevelopmentCookie(body.cookie)) throw new ApiError(400, '没找到有效的 B 站登录凭证')
    return c.json({ configured: true })
  })
  r.delete('/settings/bili', (c) => c.json(login.logout()))

  return r
}
