import { randomUUID } from 'node:crypto'
import { math, tutor } from '@exam/core'
import { plotHistory } from '@exam/core/plot/stream.ts'
import { courseOr404, type AppContext } from '../context.ts'
import { all, run, type Db } from '../db.ts'
import { ApiError } from '../errors.ts'
import { trackLlm } from '../llm.ts'
import { sampleReplay } from '../sample/index.ts'
import { loadLessonCtx, pastQuestionExcerpts, slideSnippets } from './common.ts'
import type { SessionState, StudentTurnData } from './session.ts'
import { checkExample } from './questions.ts'
import { getSession, getSyllabus, type SessionRow } from './store.ts'
import { resolveQuestion } from './tutor.ts'

interface FlagRow {
  courseId: string; courseName: string; kind: 'lesson' | 'tutor'; conversationId: string; seq: number; reply: string; note: string
  lessonTitle: string | null; segmentKey: string | null; segmentTitle: string | null; questionId: string | null
}
export type SavedAudit = tutor.AuditResult & { model: string; version: string; checkedAt: string }

function matchingQuotes(lines: { text: string }[], reply: string) {
  const words = (s: string) => new Set(Array.from(s.matchAll(/(?=([\p{Script=Han}]{2}))/gu), m => m[1]))
  const target = words(reply)
  return [...new Set(lines.flatMap(r => plotHistory(r.text).split(/[。！？\n]/)).map(s => s.trim()).filter(Boolean))]
    .map(text => ({ text, score: [...words(text)].filter(w => target.has(w)).length }))
    .filter(s => s.score >= 2).sort((a, b) => b.score - a.score).slice(0, 3).map(s => s.text.slice(0, 450))
}

/** 老师确实提到前课时，按当时的课号查已结束的课堂。重排后的同号异课不作依据。 */
function recalledQuotes(db: Db, session: SessionRow<SessionState>, seq: number, reply: string) {
  const excerpts: string[] = []
  const references = [...reply.matchAll(/第\s*(\d+)\s*(?:节)?课/g)].map(m => Number(m[1]))
  const syllabus = references.length && getSyllabus(db, session.courseId)?.syllabus
  if (syllabus) for (const l of tutor.syllabusLessons(syllabus).filter(l => references.includes(l.no))) {
    const reference = `本课：第 ${l.no} 课「${l.title}」`
    const lines = all<{ text: string }>(db, `SELECT text FROM lesson_turns WHERE role='tutor' AND session_id=(
      SELECT id FROM lesson_sessions WHERE course_id=? AND lesson_id=? AND finished_at<=? AND instr(state_json ->> '$.context',?)>0
      AND rowid<(SELECT rowid FROM lesson_sessions WHERE id=?) ORDER BY rowid DESC LIMIT 1) ORDER BY seq`,
    session.courseId, l.id, session.startedAt, reference, session.id)
    for (const line of matchingQuotes(lines, reply)) excerpts.push(`第 ${l.no} 课已结束课堂的老师原话：${line}`)
  }
  if (/上次|前面|上一段/.test(reply)) {
    const lines = all<{ text: string }>(db, "SELECT text FROM lesson_turns WHERE session_id=? AND seq<? AND role='tutor' ORDER BY seq DESC LIMIT 8", session.id, seq)
    for (const line of matchingQuotes(lines, reply)) excerpts.push('本次课之前的老师原话：' + line)
  }
  return excerpts
}
export function sessionEvidence(db: Db, session: SessionRow<SessionState>, seq: number, segmentKey?: string | null, reply = '') {
  const state = session.state
  const seg = state.plan.segments.find(s => s.key === segmentKey)
  const program = state.examples?.find(e => e.segmentKey === segmentKey)
  const materials = (state.excerpts ?? []).map(e => [e.source, e.text, e.computed].filter(Boolean).join('　'))
  const recalling = reply.split(/[。！？\n]/).filter(s => /第\s*\d+\s*(?:节)?课|上次|前面|上一段/.test(s))
  for (const item of state.recap?.items ?? []) materials.push(`开课时的课程记录：第 ${item.no} 课「${item.title}」，状态 ${item.state}。`)
  if (recalling.length) materials.push(...recalledQuotes(db, session, seq, recalling.join('。')))
  const previous = all<{ text: string; role: string; meta_json: string }>(db,
    'SELECT role,text,meta_json FROM lesson_turns WHERE session_id=? AND seq<? ORDER BY seq DESC LIMIT 2', session.id, seq).reverse()
  for (const row of previous) {
    materials.push(`前文${row.role === 'tutor' ? '老师' : '学生'}：${plotHistory(row.text)}`)
    if (row.role !== 'student') continue
    const data = JSON.parse(row.meta_json) as StudentTurnData
    const receipt = data.receivedState
    if (receipt?.gate) materials.push(`当轮程序回执：${receipt.segmentKey} 的状态是${({ passed: '已过关', deferred: '暂缓', remedy: '补练中', waiting: '等作答', teaching: '讲解中' })[receipt.gate.phase]}。`)
    const check = state.checks?.find(c => c.id === data.submissionFor)
    if (data.check) materials.push(`当轮作答判定：${data.check.correct ? '正确' : '有误'}。${data.check.reason ?? ''}`)
    if (check && data.check && check.step === undefined) {
      const ex = checkExample(check, state)
      materials.push('刚作答的独立检查题：' + (ex ? math.exampleStepsText(ex) : state.anchor?.reference ?? ''))
    }
  }
  return { segment: seg && `${seg.title}：${seg.goal}`, example: program && math.exampleSteps(program.family, program.seed), materials }
}

function flagContext(ctx: AppContext, f: FlagRow): tutor.AuditContext {
  const base = { course: f.courseName, lesson: f.lessonTitle ?? undefined, segment: f.segmentTitle ?? undefined, note: f.note }
  if (f.kind === 'lesson' && f.conversationId !== 'sample-replay') {
    const session = getSession<SessionState>(ctx.db, f.conversationId)
    if (!session || session.courseId !== f.courseId) return base
    const evidence = sessionEvidence(ctx.db, session, f.seq, f.segmentKey, f.reply)
    const script = f.segmentKey && session.state.scripts?.[f.segmentKey]
    if (script) evidence.materials.push('本段审定稿：' + tutor.scriptText(script))
    return { ...base, ...evidence, lesson: [f.lessonTitle, session.state.lessonGoal].filter(Boolean).join('。') }
  }
  const course = courseOr404(ctx, f.courseId)
  const lc = loadLessonCtx(ctx, course)
  try {
    if (f.kind === 'lesson') {
      const replay = sampleReplay(ctx, course)
      const seg = replay.plan.segments.find(s => s.key === f.segmentKey)
      const p = replay.examples.find(e => e.segmentKey === f.segmentKey)
      const family = p && math.variantFamily(p.family)
      return { ...base, lesson: `${replay.lesson.title}：${replay.lesson.goal}`, segment: seg && `${seg.title}：${seg.goal}`,
        example: p && family && math.exampleSteps(family.family, p.seed), materials: [...pastQuestionExcerpts(lc, replay.lesson.pointIds, 3).map(e => e.text),
          ...replay.turns.filter(t => t.seq < f.seq).slice(-2).map(t => `前文${t.role === 'student' ? '学生' : '老师'}：${plotHistory(t.text)}`)] }
    }
    if (!f.questionId) return base
    const q = resolveQuestion(ctx, lc, f.questionId)
    const point = q.pointId && lc.points.get(q.pointId)
    const lesson = lc.lessons.find(l => q.pointId && l.pointIds.includes(q.pointId))
    return { ...base, lesson: lesson && `${lesson.title}：${lesson.goal}`, segment: point ? point.name : undefined,
      example: q.variant ? math.exampleSteps(q.variant.family, q.variant.seed) : math.stemSteps(q.stem) ?? undefined,
      materials: [q.stem, ...(q.options ?? []), q.given, q.answerText, ...slideSnippets(ctx, course.id, point ? [point.name, ...point.aliases] : [], 2).map(e => e.text),
        ...all<{ role: string; text: string }>(ctx.db, 'SELECT role,text FROM tutor_messages WHERE thread_id=? AND seq<? ORDER BY seq DESC LIMIT 2', f.conversationId, f.seq)
          .reverse().map(m => `前文${m.role === 'student' ? '学生' : '老师'}：${plotHistory(m.text)}`)].filter((s): s is string => !!s) }
  } catch (e) {
    // 旧标记对应的题或示例可能已经删除，仍可审当时保存的正文。
    if (e instanceof ApiError && e.status === 404) return base
    throw e
  }
}

const running = new WeakMap<AppContext, Promise<{ checked: number; failed?: number }>>()
export function auditFlags(ctx: AppContext, redact: (s: string) => string) {
  const active = running.get(ctx)
  if (active) return active
  const task = checkPending(ctx, redact).finally(() => running.delete(ctx))
  running.set(ctx, task)
  return task
}
async function checkPending(ctx: AppContext, redact: (s: string) => string) {
  const rows = all<FlagRow>(ctx.db, `SELECT course_id AS courseId, course_name AS courseName, kind, conversation_id AS conversationId, seq,
    reply,note,lesson_title AS lessonTitle,segment_key AS segmentKey,segment_title AS segmentTitle,question_id AS questionId
    FROM explanation_flags WHERE audit_json IS NULL ORDER BY created_at,course_id,kind,conversation_id,seq`)
  if (!rows.length) return { checked: 0 }
  let checked = 0, failed = 0
  for (const f of rows) {
    const client = ctx.llm()
    if (!client || ctx.llmInfo.provider !== 'openai') throw new ApiError(400, '请先在设置里接上 OpenAI，再核对讲解。')
    const key = [f.courseId, f.kind, f.conversationId, f.seq] as const
    const where = 'course_id=? AND kind=? AND conversation_id=? AND seq=?'
    const ticket = randomUUID()
    if (!run(ctx.db, `UPDATE explanation_flags SET audit_ticket=? WHERE ${where} AND audit_json IS NULL AND note=?`, ticket, ...key, f.note).changes) continue
    try {
      const evidence = flagContext(ctx, f)
      // 去除误粘的本机凭据；保留公式的原始反斜线和正文引文位置。
      const safe: tutor.AuditContext = JSON.parse(JSON.stringify(evidence, (_, value) => typeof value === 'string' ? redact(value) : value))
      const result = await tutor.auditExplanation(trackLlm(client, ctx.db, { now: ctx.now, courseId: f.courseId }), redact(f.reply), safe)
      const audit: SavedAudit = { ...result, model: tutor.AUDIT_MODEL, version: tutor.AUDIT_VERSION, checkedAt: ctx.now().toISOString() }
      checked += run(ctx.db, `UPDATE explanation_flags SET audit_json=?,audit_ticket=NULL WHERE ${where} AND audit_ticket=?`, JSON.stringify(audit, (_, v) => typeof v === 'string' ? redact(v) : v), ...key, ticket).changes
    } catch {
      // 此条留待重试，其余标记可以先得到结果。撤销或改备注后的旧票也不再计数。
      failed += run(ctx.db, `UPDATE explanation_flags SET audit_ticket=NULL WHERE ${where} AND audit_ticket=?`, ...key, ticket).changes
    }
  }
  if (failed && !checked) throw new ApiError(503, '核对暂时没完成，稍后再试。')
  return { checked, ...(failed && { failed }) }
}
