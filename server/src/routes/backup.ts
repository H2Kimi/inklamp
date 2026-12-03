import { randomUUID } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { type AppContext, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { backgroundIdle } from '../lessons/prefetch.ts'
import { gradingIdle } from '../mock/grading.ts'
import { prepareIdle } from '../mock/prepare.ts'
import { sheetsIdle } from '../sheets/common.ts'
import { solutionsIdle } from '../solutions.ts'
import { getMeta } from '../repo.ts'
import { clearSessionCookie } from '../security.ts'
import { MAX_BYTES, tooLarge, unpackArchive } from '../backup/archive.ts'
import { makeBackup, prepareSnapshot, restoredPreferences } from '../backup/database.ts'
import { studyPreferences } from '../backup/preferences.ts'
import { cleanInterruptedWork, newWork, recoverRestore, removeWork, RESTORE_ID, restoreSnapshot } from '../backup/restore.ts'
import { clearRestoreCookie, mountSessionGuard } from '../backup/session.ts'

interface Preview {
  id: string
  dir: string
  preferences: Record<string, string>
  timer: NodeJS.Timeout
}

/** 挂在本机登录校验之后。上传直接写入私有临时目录，预览十分钟有效，每台电脑最多留一份。 */
export function mountBackupRoutes(app: Hono, ctx: AppContext) {
  recoverRestore(ctx)
  try { cleanInterruptedWork(ctx.config.dataDir) } catch { /* 临时目录暂不可读时，其余学习功能照常启动 */ }
  const guard = mountSessionGuard(app, ctx)
  const r = new Hono()
  const small = bodyLimit({ maxSize: ctx.config.limits.jsonBytes, onError: c => c.json({ error: '这台浏览器保存的学习设置太大了。' }, 413) })
  let preview: Preview | undefined
  let busy = false
  function discard() {
    if (!preview) return
    clearTimeout(preview.timer)
    removeWork(preview.dir)
    preview = undefined
  }
  r.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message }, error.status as 400 | 409 | 413)
    const e = error as NodeJS.ErrnoException & { errcode?: number }
    const full = e.code === 'ENOSPC' || (Number(e.errcode) & 255) === 13
    return c.json({ error: full ? '电脑空间不够了，腾出一些空间再试。' : '没能读写备份，请检查可用空间和文件夹权限后再试。' }, 500)
  })
  r.get('/preferences', c => c.json({ revision: getMeta(ctx.db, RESTORE_ID) ?? null, preferences: restoredPreferences(ctx.db) }))
  r.use('*', async (c, next) => {
    if (busy) return c.json({ error: '另一份备份正在处理，请稍后再试。' }, 409)
    busy = true
    try { await next() } finally { busy = false }
  })
  r.post('/export', small, async c => {
    const body = await jsonBody(c) as { preferences?: unknown } | null
    const dir = newWork(ctx.config.dataDir)
    try {
      const { path, header } = makeBackup(ctx.db, ctx.config.dataDir, dir, ctx.now().toISOString(), studyPreferences(body?.preferences))
      const file = createReadStream(path)
      file.once('close', () => removeWork(dir))
      const name = 'Inklamp-' + header.createdAt.replace(/[:.]/g, '-') + '.inklamp-backup'
      return new Response(Readable.toWeb(file, { strategy: { highWaterMark: 256 * 1024, size: block => block.length } }) as ReadableStream<Uint8Array>, { headers: {
        'Content-Type': 'application/octet-stream', 'Content-Length': String(statSync(path).size),
        'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store',
      } })
    } catch (error) { removeWork(dir); throw error }
  })
  r.post('/inspect', async c => {
    const length = c.req.header('content-length')
    const declared = length === undefined ? undefined : Number(length)
    if (declared !== undefined && (!Number.isSafeInteger(declared) || declared < 0 || declared > MAX_BYTES)) throw tooLarge()
    if (!c.req.raw.body || !/^application\/octet-stream(?:;|$)/i.test(c.req.header('content-type') ?? '') ||
        (c.req.header('content-encoding') ?? 'identity') !== 'identity') throw new ApiError(400, '请选择 Inklamp 的完整备份文件。')
    discard()
    const dir = newWork(ctx.config.dataDir)
    try {
      const h = await unpackArchive(c.req.raw.body, dir, declared)
      const preferences = prepareSnapshot(dir, h)
      const info = { version: h.version, appVersion: h.appVersion, migration: h.migration, courseCount: h.courseCount, createdAt: h.createdAt, checksum: h.checksum }
      const id = randomUUID()
      preview = { id, dir, preferences, timer: setTimeout(discard, 10 * 60_000).unref() }
      return c.json({ id, ...info })
    } catch (error) { removeWork(dir); throw error }
  })
  r.delete('/preview/:id', c => {
    if (preview?.id === c.req.param('id')) discard()
    return c.json({ ok: true })
  })
  r.post('/restore', small, async c => {
    const b = await jsonBody(c) as { id?: unknown; confirm?: unknown; preferences?: unknown } | null
    if (b?.confirm !== true) throw new ApiError(400, '请先确认替换这台电脑上的数据。')
    if (!preview || b.id !== preview.id) throw new ApiError(409, '备份预览已过期，请重新选择文件。')
    if (!guard.begin()) throw new ApiError(409, '有学习记录正在保存，请稍后再恢复。')
    const selected = preview
    clearTimeout(selected.timer)
    try {
      // 等已经开始的后台写入结算，避免旧任务把结果写回刚恢复的同名课程。
      await ctx.jobs.idle()
      await Promise.all([backgroundIdle(ctx), prepareIdle(ctx), gradingIdle(ctx), sheetsIdle(ctx), solutionsIdle(ctx)])
      restoreSnapshot(ctx, selected.dir, studyPreferences(b.preferences))
      clearSessionCookie(c)
      clearRestoreCookie(c)
      return c.json({ ok: true, revision: getMeta(ctx.db, RESTORE_ID), preferences: selected.preferences })
    } finally {
      guard.end()
      discard()
    }
  })
  app.route('/api/backup', r)
  return discard
}
