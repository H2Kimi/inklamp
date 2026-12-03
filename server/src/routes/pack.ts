/**
 * 课程包：导出（下载 .cpack）、预览、导入。
 */
import { Hono } from 'hono'
import { type AppContext, courseOr404, formBody, formFiles, formString } from '../context.ts'
import { ApiError } from '../errors.ts'
import { exportPack, importPack, packCounts, readPack, requireSharedPack } from '../pack.ts'
import { PackImportFields, parseOr400 } from '../schemas.ts'
import { courseView } from './courses.ts'

async function packBytes(form: FormData): Promise<Uint8Array> {
  const files = formFiles(form)
  if (files.length !== 1) throw new ApiError(400, '请上传一个 .cpack 文件（表单字段名用 file）')
  return new Uint8Array(await files[0].arrayBuffer())
}

export function packRoutes(ctx: AppContext): Hono {
  const r = new Hono()

  r.get('/courses/:id/pack', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const { bytes, fileName } = await exportPack(ctx.db, co.id, ctx.now())
    const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    })
  })

  /** 只解析、不写库：给导入前的确认页用 */
  r.post('/packs/inspect', async (c) => {
    const form = await formBody(c)
    const pack = await readPack(await packBytes(form), ctx.config.limits)
    requireSharedPack(pack)
    return c.json({ manifest: pack.manifest, counts: packCounts(pack) })
  })

  /** 导入成一门新课。可选字段：name、examAt、base */
  r.post('/packs/import', async (c) => {
    const form = await formBody(c)
    const fields = parseOr400(
      PackImportFields,
      { name: formString(form, 'name'), examAt: formString(form, 'examAt'), base: formString(form, 'base') },
      '导入参数',
    )
    const bytes = await packBytes(form)
    const opts: Parameters<typeof importPack>[3] = { base: fields.base, now: ctx.now() }
    if (fields.name) opts.name = fields.name
    if (fields.examAt) opts.examAt = fields.examAt
    const res = await importPack(ctx.db, bytes, ctx.config.limits, opts)
    return c.json({ course: courseView(ctx, res.course), counts: res.counts }, 201)
  })

  return r
}
