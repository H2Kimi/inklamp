/** 照片合页、页面图、报价、识别和核对。 */
import { existsSync, readFileSync } from 'node:fs'
import { Hono } from 'hono'
import type { SourceDoc } from '@exam/core'
import { ingest, llm, vision } from '@exam/core'
import { z } from 'zod'
import { type AppContext, courseOr404, formBody, formFiles, formString, jsonBody } from '../context.ts'
import { budgetErrorExtra } from '../budget.ts'
import { tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { getPages, getSource, insertSource } from '../repo.ts'
import { parseOr400, RoleSchema } from '../schemas.ts'
import { filePath, guessRole, safeFileName, storeFile } from '../uploads.ts'
import { type VisionOptions, quoteVision } from '../vision-quote.ts'
import { attachPageImage, getPageAsset, type PreparedImage, prepareImage, reviewVisionPage } from '../vision-store.ts'

const pagesSchema = z.array(z.number().int().positive()).min(1).max(200)
const startSchema = z.object({ quote: z.string().regex(/^[a-f0-9]{64}$/), double: z.boolean(), again: z.boolean(), pages: pagesSchema.optional() })

/** ?pages=1,3 → [1, 3]；不传或写错就是全部 */
function pagesQuery(raw: string | undefined): number[] | undefined {
  if (!raw) return undefined
  const r = pagesSchema.safeParse(raw.split(',').map(Number))
  return r.success ? r.data : undefined
}
const reviewSchema = z.object({ revision: z.number().int().nonnegative(), text: z.string().max(vision.MAX_VISION_TEXT).optional(), confirmed: z.boolean() })
const photoFormats = /\.(?:jpe?g|png|webp|heic|heif)$/i
const originalTypes: Record<string, string> = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic' }

function photoExtension(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return '.jpg'
  if (bytes[0] === 0x89 && bytes.toString('ascii', 1, 4) === 'PNG') return '.png'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return '.webp'
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1)$/.test(bytes.toString('ascii', 8, 12))) return '.heic'
  return ''
}

const ROOT = '/courses/:id/sources'
const VISION = `${ROOT}/:sid/vision` as const

export function visionRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const { db, config, jobs } = ctx

  function sourceFor(courseId: string, sourceId: string) {
    courseOr404(ctx, courseId)
    const s = getSource(db, courseId, sourceId)
    if (!s) throw new ApiError(404, '资料不存在')
    return s
  }

  function pageFor(courseId: string, sourceId: string, raw: string) {
    const page = getPages(db, courseId, sourceId).find((p) => String(p.page) === raw)
    if (!page) throw new ApiError(404, '资料没有这一页')
    return page
  }

  function assertIdle(courseId: string) {
    if (jobs.activeJobFor(courseId)) throw new ApiError(409, '这门课有任务在跑，等它结束后再改')
  }

  r.post(`${ROOT}/photos`, async (c) => {
    const courseId = courseOr404(ctx, c.req.param('id')).id
    const form = await formBody(c)
    const originals = formFiles(form)
    const images = formFiles(form, 'image')
    if (!originals.length || originals.length !== images.length || originals.length > config.limits.filesPerUpload) {
      throw new ApiError(400, `请按页上传原图和页面图，一份资料最多 ${config.limits.filesPerUpload} 页`)
    }
    const roleRaw = formString(form, 'role')
    const role = roleRaw ? parseOr400(RoleSchema, roleRaw, '资料角色') : undefined
    const name = safeFileName(formString(form, 'name') ?? originals[0].name)
    const entries: { bytes: Uint8Array; sha: string; image: PreparedImage }[] = []
    for (const [i, file] of originals.entries()) {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!bytes.length || !photoFormats.test(file.name) || await ingest.detectKind(bytes, '') !== 'image') {
        throw new ApiError(400, `第 ${i + 1} 页原图无效，请上传 JPG、PNG 或 WebP`)
      }
      if (images[i].size > vision.MAX_VISION_IMAGE_BYTES) throw new ApiError(413, '每张页面图最多 2 MB')
      entries.push({ bytes, sha: ingest.sha256Hex(bytes), image: prepareImage(new Uint8Array(await images[i].arrayBuffer())) })
    }
    const id = entries.length === 1 ? entries[0].sha : ingest.sha256Hex(new TextEncoder().encode('photos:' + entries.map((p) => p.sha).join(':')))
    assertIdle(courseId)
    const existing = getSource(db, courseId, id)
    if (existing && (existing.kind !== 'image' || existing.visionTextOnly)) {
      throw new ApiError(409, '同一份资料已经存在，可在资料中查看')
    }
    const doc: SourceDoc = {
      id, fileName: name, kind: 'image', role,
      pages: entries.map((_, i) => ({ page: i + 1, text: '', charCount: 0, garbled: false, needsVision: true })),
      blocks: [], warnings: [],
    }
    doc.role ??= guessRole(name, doc)
    for (const entry of entries) storeFile(config.dataDir, entry.sha, entry.bytes)
    tx(db, () => {
      if (!existing) insertSource(db, courseId, doc, {
        size: entries.reduce((sum, e) => sum + e.bytes.length, 0), converted: false, at: ctx.now().toISOString(),
      })
      entries.forEach((entry, i) => attachPageImage(db, courseId, id, i + 1, entry.image, entry.sha))
    })
    return c.json({ sources: [{ ...getSource(db, courseId, id)!, duplicate: !!existing }], errors: [] }, 201)
  })

  r.get(`${VISION}/original`, (c) => {
    const s = sourceFor(c.req.param('id'), c.req.param('sid'))
    if (s.visionTextOnly || (s.kind !== 'pdf' && s.kind !== 'image')) throw new ApiError(404, '这份资料没有本地原件')
    const rawPage = c.req.query('page')
    const page = rawPage === undefined ? 1 : pageFor(s.courseId, s.id, rawPage).page
    const sha = s.kind === 'image' ? getPageAsset(db, s.courseId, s.id, page)?.original_sha ?? s.id : s.id
    const path = filePath(config.dataDir, sha)
    if (!existsSync(path)) throw new ApiError(404, '这份资料没有本地原件')
    const bytes = readFileSync(path)
    const ext = s.kind === 'image' ? photoExtension(bytes) : ''
    const fileName = ext && sha !== s.id ? `${s.fileName}-第 ${page} 页${ext}`
      : ext && !photoFormats.test(s.fileName) ? s.fileName + ext : s.fileName
    return c.body(bytes, 200, {
      'Content-Type': s.kind === 'pdf' ? 'application/pdf' : originalTypes[ext] ?? 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16))}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
  })

  r.get(`${VISION}/images/:page`, (c) => {
    const s = sourceFor(c.req.param('id'), c.req.param('sid'))
    const page = pageFor(s.courseId, s.id, c.req.param('page'))
    const img = getPageAsset(db, s.courseId, s.id, page.page)?.jpeg
    if (!img) throw new ApiError(404, '这一页还没有页面图')
    return c.body(new Uint8Array(img), 200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
  })

  r.post(`${VISION}/images/:page`, async (c) => {
    const courseId = c.req.param('id')
    const sourceId = c.req.param('sid')
    const rawPage = c.req.param('page')
    sourceFor(courseId, sourceId)
    const images = formFiles(await formBody(c), 'image')
    if (images.length !== 1) throw new ApiError(400, '请上传一张页面图')
    if (images[0].size > vision.MAX_VISION_IMAGE_BYTES) throw new ApiError(413, '每张页面图最多 2 MB')
    const image = prepareImage(new Uint8Array(await images[0].arrayBuffer()))
    assertIdle(courseId)
    const s = sourceFor(courseId, sourceId)
    const page = pageFor(courseId, sourceId, rawPage)
    if (s.visionTextOnly || (!vision.needsPageVision(s.kind, page) && !page.vision?.recognized)) {
      throw new ApiError(400, '这一页不需要视觉识别')
    }
    const old = getPageAsset(db, courseId, sourceId, page.page)
    if (old?.image_sha && old.image_sha !== image.sha) throw new ApiError(409, '这一页已经有页面图，刷新资料后继续')
    attachPageImage(db, courseId, sourceId, page.page, image, s.kind === 'image' ? sourceId : undefined)
    return c.json({ ok: true }, 201)
  })

  r.get(`${VISION}/quote`, async (c) => {
    const s = sourceFor(c.req.param('id'), c.req.param('sid'))
    const options: VisionOptions = { double: c.req.query('double') === '1', again: c.req.query('again') === '1' }
    const pages = pagesQuery(c.req.query('pages'))
    if (pages) options.pages = pages
    return c.json(await quoteVision(ctx, s, options))
  })

  r.post(`${VISION}/start`, async (c) => {
    const s = sourceFor(c.req.param('id'), c.req.param('sid'))
    assertIdle(s.courseId)
    const { quote: signature, ...options } = parseOr400(startSchema, await jsonBody(c), '识别报价')
    const quote = await quoteVision(ctx, s, options)
    sourceFor(s.courseId, s.id)
    assertIdle(s.courseId)
    if (signature !== quote.quote) throw new ApiError(409, '页面或识别设置已变化，请重新报价')
    if (!ctx.llm()) throw new ApiError(400, '没有模型 Key：到设置页填写后再识别', { needKey: true })
    if (quote.expectedYuan > 0 && quote.spentYuan + quote.expectedYuan > quote.budgetYuan + 1e-9) {
      // 状态码沿用 400；文字和字段同其他额度不够的报错（前端据此给「调高上限」）
      throw new ApiError(400, llm.budgetMessage(quote.spentYuan, quote.budgetYuan), budgetErrorExtra(ctx, { ...quote, neededYuan: quote.expectedYuan }))
    }
    return c.json({ job: jobs.createVisionJob(s.courseId, s.id, quote.pages, options.double) }, 202)
  })

  r.patch(`${VISION}/review/:page`, async (c) => {
    const read = parseOr400(reviewSchema, await jsonBody(c), '核对结果')
    const s = sourceFor(c.req.param('id'), c.req.param('sid'))
    if (s.visionTextOnly) throw new ApiError(400, '课程包里的识别文字没有页图，无法核对')
    assertIdle(s.courseId)
    const page = pageFor(s.courseId, s.id, c.req.param('page'))
    if (read.text !== undefined) {
      try {
        read.text = vision.validateVisionText(read.text, true)
      } catch (e) {
        throw new ApiError(400, (e as Error).message)
      }
    }
    return c.json({ page: reviewVisionPage(db, s.courseId, s.id, page, read) })
  })

  return r
}
