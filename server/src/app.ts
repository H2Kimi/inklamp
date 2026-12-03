/**
 * 组装后端：数据库、任务、安全中间件、各组接口、静态托管。
 * main.ts 负责读环境变量和监听端口；测试直接用 createApp() + app.request()。
 */
import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { serveStatic } from '@hono/node-server/serve-static'
import { ingest } from '@exam/core'
import type { LlmClient } from '@exam/core'
import type { ServerConfig } from './config.ts'
import type { AppContext } from './context.ts'
import { type Db, openDb, schemaVersion } from './db.ts'
import { ApiError } from './errors.ts'
import { JobRunner } from './jobs.ts'
import { syllabusAfterAnalysis } from './lessons/syllabus.ts'
import type { LlmEnvInfo } from './llm.ts'
import { getMeta, llmUsage, setMeta } from './repo.ts'
import { consumeLoginCode, launchInfo, launchMode, loginFailedHtml, safeNext } from './login.ts'
import { modelHealth } from './model-key.ts'
import { clearSessionCookie, hasSession, newToken, securityMiddleware, setSessionCookie } from './security.ts'
import { mountBackupRoutes } from './routes/backup.ts'
import { analysisRoutes } from './routes/analysis.ts'
import { courseRoutes } from './routes/courses.ts'
import { learnRoutes } from './routes/learn.ts'
import { codeRoutes } from './routes/code.ts'
import { mathRoutes } from './routes/math.ts'
import { mistakeRoutes } from './routes/mistakes.ts'
import { mockRoutes } from './routes/mock.ts'
import { modelKeyRoutes } from './routes/model-key.ts'
import { packRoutes } from './routes/pack.ts'
import { practiceRoutes } from './routes/practice.ts'
import { clipRoutes } from './routes/clips.ts'
import { lessonRoutes } from './routes/lessons.ts'
import { memoryRoutes } from './routes/memory.ts'
import { tutorRoutes } from './routes/tutor.ts'
import { visionRoutes } from './routes/vision.ts'
import { sampleRoutes } from './sample/routes.ts'
import { publicCourseRoutes } from './public-courses/routes.ts'
import { publicCourseHooks } from './public-courses/hooks.ts'
import { sheetRoutes } from './routes/sheets.ts'
import { afterExamRoutes } from './routes/afterexam.ts'
import { photoGradeRoutes } from './routes/photo-grade.ts'
import { offlineRoutes } from './routes/offline.ts'

export interface CreateAppOptions {
  config: ServerConfig
  /** 模型客户端；不传或 null = 没配 Key */
  llm?: LlmClient | null
  llmInfo?: LlmEnvInfo
  /** 时钟（测试注入） */
  now?: () => Date
}

export interface AppHandle {
  app: Hono
  ctx: AppContext
  close: () => void
}

const isApi = (path: string) => path === '/api' || path.startsWith('/api/')

/**
 * 数据目录只给当前系统用户：目录 0700，库文件（含 -wal、-shm）0600。
 * 库里有会话 token，files/ 下是上传的原件；默认 umask 下目录是 0755、库是 0644，同机其他系统用户能直接读。
 * 已有的目录也收紧（DATA_DIR 应该是本服务专用的目录）。Windows 上 chmod 基本无效，跳过。
 */
export function restrictDataDir(dataDir: string, dbFile: string) {
  if (process.platform === 'win32') return
  const tighten = (path: string, mode: number) => {
    try {
      if (existsSync(path) && (statSync(path).mode & 0o777) !== mode) chmodSync(path, mode)
    } catch {
      /* 不是自己的文件等：保持原样，不影响启动 */
    }
  }
  tighten(dataDir, 0o700)
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) tighten(f, 0o600)
}

export function createApp(opts: CreateAppOptions): AppHandle {
  const { config } = opts
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  mkdirSync(join(config.dataDir, 'files'), { recursive: true, mode: 0o700 })
  mkdirSync(join(config.dataDir, 'cache'), { recursive: true, mode: 0o700 })
  const dbFile = join(config.dataDir, 'app.db')
  const db: Db = openDb(dbFile)
  restrictDataDir(config.dataDir, dbFile)

  // 会话 token 存库：重启后浏览器里已有的 cookie 仍然有效（cookie 只通过一次性登录链接下发，见 login.ts）
  let token = getMeta(db, 'session_token')
  if (!token) {
    token = newToken()
    setMeta(db, 'session_token', token)
  }

  const now = opts.now ?? (() => new Date())
  let llm: LlmClient | null = opts.llm ?? null
  const jobs = new JobRunner({ db, llm: () => llm, now, mergeBatch: config.mergeBatch })
  jobs.recoverInterrupted()

  const ctx: AppContext = {
    config,
    db,
    jobs,
    now,
    llm: () => llm,
    setLlm: (c) => {
      llm = c
    },
    llmInfo: opts.llmInfo ?? { configured: !!opts.llm, model: 'deepseek-flash', budgetYuan: 0 },
    token,
  }
  // 分析完排课程表（M2-B，学习流程线挂的）
  if (config.autoSyllabus) jobs.syllabusHook = (courseId) => syllabusAfterAnalysis(ctx, courseId)
  publicCourseHooks(ctx)

  const app = new Hono()
  app.use('*', securityMiddleware({ port: config.port, token, extraOrigins: config.extraOrigins }))

  const closeBackup = mountBackupRoutes(app, ctx)

  // 请求体大小：上传和课程包单独放宽，其余 JSON 请求 1 MB
  const tooLarge = (what: string, max: number) => (c: Parameters<Parameters<typeof bodyLimit>[0]['onError'] & {}>[0]) =>
    c.json({ error: `${what}太大（上限 ${Math.round(max / 1024 / 1024)} MB）` }, 413)
  const { limits } = config
  const uploadLimit = bodyLimit({ maxSize: limits.uploadBytes, onError: tooLarge('上传的文件', limits.uploadBytes) })
  const packLimit = bodyLimit({ maxSize: limits.packBytes + 1024 * 1024, onError: tooLarge('课程包', limits.packBytes) })
  const jsonLimit = bodyLimit({ maxSize: limits.jsonBytes, onError: tooLarge('请求体', limits.jsonBytes) })
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next()
    const p = c.req.path
    if (/^\/api\/courses\/[^/]+\/sources\/(?:photos|[^/]+\/vision\/images\/\d+)$/.test(p)) return uploadLimit(c, next)
    if (/^\/api\/courses\/[^/]+\/sources$/.test(p)) return uploadLimit(c, next)
    if (/^\/api\/courses\/[^/]+\/afterexam\/photo\/(?:quote|read)$/.test(p)) return uploadLimit(c, next)
    if (/^\/api\/courses\/[^/]+\/photo-grades$/.test(p)) return uploadLimit(c, next)
    if (p === '/api/packs/import' || p === '/api/packs/inspect') return packLimit(c, next)
    return jsonLimit(c, next)
  })

  /**
   * 一次性登录链接：码有效 → 删掉这个码、下发会话 cookie、302 到 next（只接受站内路径，默认 /）。
   * 码无效或过期 → 401 的中文说明页；但如果浏览器已经登录着（例如同一个链接点了两次），直接跳过去。
   * HEAD 不消耗登录码（链接预览之类的请求不能把码用掉）。
   */
  app.get('/login', (c) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.method !== 'GET') return c.body(null, 405, { Allow: 'GET' })
    const next = safeNext(c.req.query('next'))
    if (consumeLoginCode(db, c.req.query('code'), now())) {
      setSessionCookie(c, token)
      return c.redirect(next, 302)
    }
    if (hasSession(c, token)) return c.redirect(next, 302)
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
    return c.html(loginFailedHtml(launchMode(db)), 401)
  })
  /** 「需要登录」页用：这次是便携版还是从源码启动（不要登录，只回启动方式） */
  app.get('/login/launch', (c) => c.json(launchInfo(db), 200, { 'Cache-Control': 'no-store' }))

  const api = new Hono()
  /** 退出登录：清掉这个浏览器的 cookie（会话 token 不换，其他已登录的浏览器不受影响） */
  api.post('/logout', (c) => {
    clearSessionCookie(c)
    return c.json({ ok: true })
  })
  api.get('/health', (c) =>
    c.json({
      ok: true,
      schemaVersion: schemaVersion(db),
      llm: { configured: !!llm, model: ctx.llmInfo.model, budgetYuan: ctx.llmInfo.budgetYuan, ...modelHealth(ctx) },
      soffice: !!ingest.findSoffice(),
      web: !!config.webDist,
    }),
  )
  api.get('/llm/usage', (c) => c.json(llmUsage(db, c.req.query('courseId') || undefined)))
  api.route('/', courseRoutes(ctx))
  api.route('/', analysisRoutes(ctx))
  api.route('/', learnRoutes(ctx))
  api.route('/', mathRoutes(ctx))
  api.route('/', codeRoutes(ctx))
  api.route('/', packRoutes(ctx))
  api.route('/', practiceRoutes(ctx))
  api.route('/', mistakeRoutes(ctx))
  api.route('/', clipRoutes(ctx))
  api.route('/', lessonRoutes(ctx))
  api.route('/', memoryRoutes(ctx))
  api.route('/', tutorRoutes(ctx))
  api.route('/', modelKeyRoutes(ctx))
  api.route('/', visionRoutes(ctx))
  api.route('/', sampleRoutes(ctx))
  api.route('/', publicCourseRoutes(ctx))
  api.route('/', sheetRoutes(ctx))
  api.route('/', afterExamRoutes(ctx))
  api.route('/', mockRoutes(ctx))
  api.route('/', photoGradeRoutes(ctx))
  api.route('/', offlineRoutes(ctx))
  app.route('/api', api)

  // 静态托管前端（web/dist 存在时），前端路由回落到 index.html
  if (config.webDist) {
    const files = serveStatic({ root: config.webDist })
    const index = serveStatic({ root: config.webDist, path: 'index.html' })
    app.use('*', async (c, next) => (isApi(c.req.path) ? next() : files(c, next)))
    // 构建产物（/assets/ 下带哈希的文件）找不到时直接 404，不能回落成 index.html：
    // 程序更新后旧标签页会去要旧文件名，拿到 HTML 会报 MIME 错，前端靠 404 提示「重新打开这一页」
    app.get('/assets/*', (c) => c.json({ error: '文件不存在' }, 404))
    app.get('*', async (c, next) => (isApi(c.req.path) ? next() : index(c, next)))
  } else {
    app.get('/', (c) =>
      c.html('<!doctype html><meta charset="utf-8"><title>Inklamp</title><p>Inklamp 后端已启动。前端还没有构建（web/dist 不存在）。</p>'),
    )
  }

  app.notFound((c) => (isApi(c.req.path) ? c.json({ error: '接口不存在' }, 404) : c.text('Not Found', 404)))

  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: err.message, ...(err.extra ?? {}) }, err.status as ContentfulStatusCode)
    if (err instanceof HTTPException) return c.json({ error: err.message || '请求出错' }, err.status)
    console.error('[server] 未处理的错误：', err instanceof Error ? (err.stack ?? err.message) : err)
    return c.json({ error: '服务器内部错误' }, 500)
  })

  return {
    app,
    ctx,
    close: () => {
      closeBackup()
      try {
        db.close()
      } catch {
        /* 已经关了 */
      }
    },
  }
}
