/** 讲解问题只存本机。写入时从课程自己的老师回合取快照，改备注时只改备注。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { llm, tutor } from '@exam/core'
import { Hono, type Context } from 'hono'
import { contextStorage } from 'hono/context-storage'
import { z } from 'zod'
import { type AppContext, courseOr404, jsonBody } from '../context.ts'
import { all, type Db, fromJson, get, run, tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { Id, parseOr400 } from '../schemas.ts'
import { sampleReplay } from '../sample/index.ts'
import { type Emit, sseRun } from './common.ts'
import { auditFlags, type SavedAudit } from './audit.ts'
import { getSyllabus } from './store.ts'

type Kind = 'lesson' | 'tutor'
type Owner = { id: string; courseId: string }
interface Origin {
  origin: 'model' | 'program' | 'recording' | 'unknown'
  promptVersion: string | null
  provider: string | null
  model: string | null
}

const noModel = { promptVersion: null, provider: null, model: null }
const current = new AsyncLocalStorage<{ db: Db; kind: Kind; id: string; source?: Origin }>()

/** 每个流有自己的用量回执。把来源随老师回合同事务保存，断线、重发和同时上课均不会串用。 */
function trackOrigins(db: Db) {
  db.function('inklamp_flag_usage', (step, model) => {
    const turn = current.getStore()
    if (turn?.db === db && step === (turn.kind === 'lesson' ? tutor.TURN_STEP : tutor.TUTOR_STEP)) {
      // llm_calls 用第一个冒号分隔服务商和型号。旧客户端可能只返回型号。
      const name = typeof model === 'string' ? model : ''
      const prefix = name.split(':', 1)[0]
      const provider = name.includes(':') && llm.isProviderId(prefix) ? prefix : null
      turn.source = { origin: 'model', promptVersion: turn.kind === 'lesson' ? tutor.TURN_VERSION : tutor.TUTOR_VERSION,
        provider, model: (provider ? name.slice(prefix.length + 1) : name) || null }
    }
    return null
  })
  db.function('inklamp_flag_source', (kind, id, local) => {
    const turn = current.getStore()
    if (turn?.db !== db || turn.kind !== kind || turn.id !== id) return null
    // 课堂的程序回执耗时和用量都为零。缺少账本的模型回合只记已知的版本。
    return JSON.stringify(turn.source ?? (local ? { origin: 'program', ...noModel } : {
      origin: 'model', ...noModel, promptVersion: kind === 'lesson' ? tutor.TURN_VERSION : tutor.TUTOR_VERSION,
    }))
  })
  // 触发器只属于当前服务连接。备份、迁移和其他 SQLite 阅读器不需要注册函数。
  db.exec(`CREATE TEMP TRIGGER flag_call AFTER INSERT ON main.llm_calls
    WHEN NEW.ok = 1 AND NEW.step IN ('lesson_turn', 'tutor_turn')
    BEGIN SELECT inklamp_flag_usage(NEW.step, NEW.model); END`)
  for (const kind of ['lesson', 'tutor'] as const) {
    const table = kind === 'lesson' ? 'lesson_turns' : 'tutor_messages'
    const key = kind === 'lesson' ? 'session_id' : 'thread_id'
    const local = kind === 'tutor' ? '0' : `(NEW.meta_json ->> '$.stats.ms' = 0 AND NEW.meta_json ->> '$.stats.cached' = 0
      AND NEW.meta_json ->> '$.stats.firstTokenMs' IS NULL AND NEW.meta_json ->> '$.stats.promptTokens' = 0
      AND NEW.meta_json ->> '$.stats.completionTokens' = 0)`
    const source = `inklamp_flag_source('${kind}', NEW.${key}, ${local})`
    db.exec(`CREATE TEMP TRIGGER flag_${table} AFTER INSERT ON main.${table}
      WHEN NEW.role = 'tutor' AND ${source} IS NOT NULL
      BEGIN UPDATE ${table} SET meta_json = json_set(NEW.meta_json, '$.replyOrigin', json(${source}))
        WHERE ${key} = NEW.${key} AND seq = NEW.seq; END`)
  }
}

type Reply = { role: string; seq: number }

interface StoredFlag { note: string; audit_json: string | null }
function flagRef(kind: Kind, owner: Owner, saved?: StoredFlag) {
  return { courseId: owner.courseId, kind, conversationId: owner.id, note: saved?.note ?? null,
    ...(saved?.audit_json && { audit: JSON.parse(saved.audit_json) as SavedAudit }) }
}

/** 随已有的对话一次带回所有淡标记。空串是已经记下但没写备注，null 是尚未标记。 */
export function withFlags<T extends Reply>(db: Db, kind: Kind, owner: Owner, messages: T[]): Array<T & { flag?: ReturnType<typeof flagRef> }> {
  const notes = new Map(all<StoredFlag & { seq: number }>(db,
    'SELECT seq, note, audit_json FROM explanation_flags WHERE course_id = ? AND kind = ? AND conversation_id = ?',
    owner.courseId, kind, owner.id).map(r => [r.seq, r]))
  return messages.map(m => m.role === 'tutor' ? { ...m, flag: flagRef(kind, owner, notes.get(m.seq)) } : m)
}

/** 正常结束和旧回合重发都带回这一条的标记。学生消息和流中的增量照常发送。 */
function flagDone(db: Db, kind: Kind, owner: Owner, emit: Emit): Emit {
  return (event, data) => {
    if (event !== 'done') return emit(event, data)
    const key = kind === 'lesson' ? 'turn' : 'message'
    const done = data as Record<string, Reply>
    const reply = done[key]
    const saved = get<StoredFlag>(db, 'SELECT note, audit_json FROM explanation_flags WHERE course_id = ? AND kind = ? AND conversation_id = ? AND seq = ?',
      owner.courseId, kind, owner.id, reply.seq)
    return emit(event, { ...done, [key]: { ...reply, flag: flagRef(kind, owner, saved) } })
  }
}

/** 只跟踪正在生成的这一条。由原来的流处理器校验、提交或重放回合。 */
export function replyStream(c: Context, ctx: AppContext, kind: Kind, owner: Owner, release: () => void,
  write: (emit: Emit, signal: AbortSignal) => Promise<void>) {
  return sseRun(c, release, (emit, signal) => current.run({ db: ctx.db, kind, id: owner.id },
    () => write(flagDone(ctx.db, kind, owner, emit), signal)), ctx)
}

const Target = z.object({
  courseId: Id, kind: z.enum(['lesson', 'tutor']), conversationId: Id,
  seq: z.string().regex(/^[1-9]\d{0,14}$/, '消息序号不对').transform(Number),
})
type Target = z.infer<typeof Target>
const Note = z.strictObject({ note: z.string().trim().max(300, '最多写 300 字').regex(/^[^\r\n]*$/, '请写成一行').default('') })
const Format = z.enum(['md', 'json'])

interface ReplySnapshot {
  courseName: string
  lessonId: string | null
  segmentKey: string | null
  segmentTitle: string | null
  questionId: string | null
  reply: string
  replyAt: string | null
  source: string | null
}

function findReply(ctx: AppContext, target: Target): ReplySnapshot {
  if (target.kind === 'lesson' && target.conversationId === 'sample-replay') {
    const course = courseOr404(ctx, target.courseId)
    const replay = sampleReplay(ctx, course)
    const turn = replay.turns.find(t => t.seq === target.seq && t.role === 'tutor')
    if (!turn) throw new ApiError(404, '没有找到这条讲解')
    const segment = turn.segment === undefined ? undefined : replay.plan.segments[turn.segment]
    return { courseName: course.name, lessonId: replay.lesson.id, segmentKey: segment?.key ?? null,
      segmentTitle: segment?.title ?? null, questionId: null, reply: turn.text, replyAt: null,
      source: JSON.stringify({ ...noModel, origin: 'recording', promptVersion: course.pack?.promptVersions?.lesson_turn ?? null }) }
  }
  const query = target.kind === 'lesson' ? `
    SELECT c.name AS courseName, s.lesson_id AS lessonId, seg.value ->> '$.key' AS segmentKey,
      seg.value ->> '$.title' AS segmentTitle, NULL AS questionId, m.text AS reply, m.created_at AS replyAt,
      m.meta_json ->> '$.replyOrigin' AS source
    FROM lesson_turns m JOIN lesson_sessions s ON s.id = m.session_id JOIN courses c ON c.id = s.course_id
    LEFT JOIN json_each(s.state_json, '$.plan.segments') seg ON seg.key = m.meta_json ->> '$.segment'
    WHERE c.id = ? AND s.id = ? AND m.seq = ? AND m.role = 'tutor'` : `
    SELECT c.name AS courseName, NULL AS lessonId, NULL AS segmentKey, NULL AS segmentTitle,
      t.question_id AS questionId, m.text AS reply, m.created_at AS replyAt, m.meta_json ->> '$.replyOrigin' AS source
    FROM tutor_messages m JOIN tutor_threads t ON t.id = m.thread_id JOIN courses c ON c.id = t.course_id
    WHERE c.id = ? AND t.id = ? AND m.seq = ? AND m.role = 'tutor'`
  const row = get<ReplySnapshot>(ctx.db, query, target.courseId, target.conversationId, target.seq)
  if (!row) throw new ApiError(404, '没有找到这条讲解')
  return row
}

function saveFlag(ctx: AppContext, target: Target, note: string) {
  const { db } = ctx
  const { courseId, kind, conversationId, seq } = target
  return tx(db, () => {
    const row = findReply(ctx, target)
    const syllabus = row.lessonId && getSyllabus(db, courseId)
    const lesson = syllabus ? tutor.syllabusLessons(syllabus.syllabus).find(l => l.id === row.lessonId) : null
    const src = fromJson<Origin>(row.source, { origin: 'unknown', ...noModel })
    const now = ctx.now().toISOString()
    run(db, `INSERT INTO explanation_flags
      (course_id, kind, conversation_id, seq, course_name, lesson_id, lesson_title, segment_key, segment_title, question_id,
       reply, note, origin, prompt_version, provider, model, reply_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(course_id, kind, conversation_id, seq) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at, audit_json = NULL, audit_ticket = NULL
      WHERE explanation_flags.note <> excluded.note`,
    courseId, kind, conversationId, seq, row.courseName, row.lessonId, lesson?.title ?? null, row.segmentKey, row.segmentTitle,
    row.questionId, row.reply, note, src.origin, src.promptVersion, src.provider, src.model, row.replyAt, now, now)
    return { note }
  })
}

interface ExportItem extends Origin, Omit<ReplySnapshot, 'source'>, Target {
  lessonTitle: string | null
  audit?: SavedAudit
  note: string
  createdAt: string
  updatedAt: string
}

/** 防止学生把登录链接或密钥粘进备注。下载和外发核对都使用去除凭据的副本。 */
function exportText(text: string, session: string) {
  const hidden = '〔已隐藏凭据〕'
  return text.replaceAll(session, hidden)
    .replace(/(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/login\?[^\s"'<>，。；）]+/gi, hidden)
    .replace(/\b(?:(?:[A-Z\d]+_)*API_KEY|ecw_token|SESSDATA|bili_jct|access_token|refresh_token)\b["']?\s*[:=]\s*["']?[-\w.~+/%|=]+/gi, hidden)
    .replace(/\bBearer\s+[-\w.~+/=]+/gi, hidden)
    .replace(/\b(?:sk-[-\w]{8,}|AIza[-\w]{24,})/g, hidden)
}

function exportItems(ctx: AppContext) {
  const items = all<ExportItem & { audit_json: string | null }>(ctx.db, `SELECT audit_json, course_id AS courseId, course_name AS courseName, kind, conversation_id AS conversationId,
    lesson_id AS lessonId, lesson_title AS lessonTitle, segment_key AS segmentKey, segment_title AS segmentTitle,
    question_id AS questionId, seq, reply, note, origin, prompt_version AS promptVersion, provider, model,
    reply_at AS replyAt, created_at AS createdAt, updated_at AS updatedAt FROM explanation_flags
    ORDER BY created_at, course_id, kind, conversation_id, seq`)
  return items.map(({ audit_json, ...item }) => {
    if (audit_json) item.audit = JSON.parse(audit_json, (_, value) => typeof value === 'string' ? exportText(value, ctx.token) : value)
    for (const key of ['reply', 'note', 'courseName', 'lessonId', 'lessonTitle', 'segmentKey', 'segmentTitle', 'questionId', 'model'] as const) {
      const value = item[key]
      if (value !== null) item[key] = exportText(value, ctx.token)
    }
    return item
  })
}

/** 原文和备注以字面文本展示，即使讲解里有代码围栏、图片链接或标签也能原样阅读。 */
function literal(text: string) {
  let width = 3
  for (const match of text.matchAll(/~+/g)) width = Math.max(width, match[0].length + 1)
  const fence = '~'.repeat(width)
  return `${fence}\n${text}\n${fence}`
}

function markdown(items: ExportItem[]) {
  const lines = ['# 讲解问题', '', `共 ${items.length} 条`]
  for (const [i, f] of items.entries()) {
    const context = [`课程　${f.courseName}（${f.courseId}）`,
      ...(f.kind === 'lesson' ? [`课　${f.lessonTitle ?? ''}（${f.lessonId}）`, `段　${f.segmentTitle ?? '未记录'}（${f.segmentKey ?? '未记录'}）`] : [`错题　${f.questionId}`]),
      `对话　${f.conversationId}　消息序号　${f.seq}`,
      `来源　${{ model: '模型', program: '程序', recording: '示例回放', unknown: '未记录' }[f.origin]}`,
      ...(f.origin === 'program' ? [] : [`提示词版本　${f.promptVersion ?? '未记录'}　服务商　${f.provider ?? '未记录'}　型号　${f.model ?? '未记录'}`]),
      `回复时间　${f.replyAt ?? '未记录'}`, `记下时间　${f.createdAt}`, `最后修改　${f.updatedAt}`]
    lines.push('', `## ${i + 1}. ${f.kind === 'lesson' ? '课堂' : '错题助教'}`, '', literal(context.join('\n')),
      '', '### 讲解原文', '', literal(f.reply), '', '### 学生备注', '', f.note ? literal(f.note) : '（未填写）')
    if (f.audit) {
      const status = { ok: '没有问题', error: '这里有误', uncertain: '拿不准' }[f.audit.status]
      lines.push('', '### 核对结果', '', `核对过：${status}`)
      for (const x of f.audit.errors) lines.push('', literal(`原文：${x.quote}\n错处：${x.reason}\n正确说法：${x.correction}`))
      for (const x of f.audit.uncertain) lines.push('', literal(`原文：${x.quote}\n拿不准：${x.reason}`))
    }
  }
  return lines.join('\n') + '\n'
}

export function flagRoutes(ctx: AppContext) {
  const r = new Hono()
  // 回合入口还要读取本次点击的请求头，限定在课堂这一条路径内。
  r.use('/lessons/sessions/:sid/turns', contextStorage())
  trackOrigins(ctx.db)
  const path = '/courses/:courseId/explanation-flags/:kind/:conversationId/:seq'
  r.put(path, async c => {
    const target = parseOr400(Target, c.req.param(), '讲解位置')
    const { note } = parseOr400(Note, await jsonBody(c), '备注')
    return c.json(saveFlag(ctx, target, note))
  })
  r.delete(path, c => {
    const t = parseOr400(Target, c.req.param(), '讲解位置')
    tx(ctx.db, () => {
      findReply(ctx, t)
      run(ctx.db, 'DELETE FROM explanation_flags WHERE course_id = ? AND kind = ? AND conversation_id = ? AND seq = ?',
        t.courseId, t.kind, t.conversationId, t.seq)
    })
    return c.body(null, 204)
  })
  r.post('/explanation-flags/audit', async c => c.json(await auditFlags(ctx, s => exportText(s, ctx.token))))
  r.get('/explanation-flags/export', c => {
    const format = parseOr400(Format, c.req.query('format'), '导出格式')
    const items = exportItems(ctx)
    const name = encodeURIComponent('讲解问题.' + format)
    return c.body(format === 'md' ? markdown(items) : JSON.stringify({ formatVersion: 1, items }, null, 2) + '\n', 200, {
      'Content-Type': (format === 'md' ? 'text/markdown' : 'application/json') + '; charset=utf-8',
      'Content-Disposition': `attachment; filename="explanation-flags.${format}"; filename*=UTF-8''${name}`,
      'Cache-Control': 'no-store',
    })
  })
  return r
}
