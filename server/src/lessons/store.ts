/**
 * 课堂、记忆、助教的表（迁移第 4 条）↔ 对象。全部同步（node:sqlite）。
 */
import { randomUUID } from 'node:crypto'
import { tutor } from '@exam/core'
import { type Db, all, fromJson, get, run, toJson, tx } from '../db.ts'

type Syllabus = tutor.Syllabus
type LessonPlan = tutor.LessonPlan
type LessonStatus = tutor.LessonStatus
type MemoryFactKind = tutor.MemoryFactKind

export const newId = (prefix: string) => `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`

/* ============================== 课程表 ============================== */

export interface SyllabusRow {
  syllabus: Syllabus
  pointsHash: string
  origin: 'model' | 'pack'
  createdAt: string
  updatedAt: string
}

export function getSyllabus(db: Db, courseId: string): SyllabusRow | undefined {
  const r = get<{ json: string; points_hash: string; origin: 'model' | 'pack'; created_at: string; updated_at: string }>(
    db, 'SELECT * FROM syllabus WHERE course_id = ?', courseId,
  )
  if (!r) return undefined
  return { syllabus: fromJson<Syllabus>(r.json, { version: 1, chapters: [] }), pointsHash: r.points_hash, origin: r.origin, createdAt: r.created_at, updatedAt: r.updated_at }
}

export function saveSyllabus(db: Db, courseId: string, s: Syllabus, pointsHash: string, origin: 'model' | 'pack', at: string): void {
  run(
    db,
    `INSERT INTO syllabus (course_id, json, points_hash, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(course_id) DO UPDATE SET json = excluded.json, points_hash = excluded.points_hash, origin = excluded.origin, updated_at = excluded.updated_at`,
    courseId, toJson(s), pointsHash, origin, at, at,
  )
}

/* ============================== 分段计划 ============================== */

export function getPlan(db: Db, courseId: string, lessonId: string): LessonPlan | undefined {
  const r = get<{ json: string }>(db, 'SELECT json FROM lesson_plans WHERE course_id = ? AND lesson_id = ?', courseId, lessonId)
  return r ? fromJson<LessonPlan | undefined>(r.json, undefined) : undefined
}

export function savePlan(db: Db, courseId: string, lessonId: string, plan: LessonPlan, origin: 'model' | 'pack', at: string): void {
  run(
    db,
    `INSERT INTO lesson_plans (course_id, lesson_id, json, origin, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(course_id, lesson_id) DO UPDATE SET json = excluded.json, origin = excluded.origin, created_at = excluded.created_at`,
    courseId, lessonId, toJson(plan), origin, at,
  )
}

export function deletePlan(db: Db, courseId: string, lessonId: string): void {
  run(db, 'DELETE FROM lesson_plans WHERE course_id = ? AND lesson_id = ?', courseId, lessonId)
}

/** 一门课全部的分段计划（课 id → 计划） */
export function listPlans(db: Db, courseId: string): Map<string, LessonPlan> {
  const out = new Map<string, LessonPlan>()
  for (const r of all<{ lesson_id: string; json: string }>(db, 'SELECT lesson_id, json FROM lesson_plans WHERE course_id = ?', courseId)) {
    const p = fromJson<LessonPlan | undefined>(r.json, undefined)
    if (p) out.set(r.lesson_id, p)
  }
  return out
}

export function planLessonIds(db: Db, courseId: string): Set<string> {
  return new Set(all<{ lesson_id: string }>(db, 'SELECT lesson_id FROM lesson_plans WHERE course_id = ?', courseId).map((r) => r.lesson_id))
}

/* ============================== 课的状态 ============================== */

export function lessonStatuses(db: Db, courseId: string): Map<string, LessonStatus> {
  return new Map(
    all<{ lesson_id: string; status: LessonStatus }>(db, 'SELECT lesson_id, status FROM lesson_status WHERE course_id = ?', courseId).map((r) => [
      r.lesson_id,
      r.status,
    ]),
  )
}

export function setLessonStatus(db: Db, courseId: string, lessonId: string, status: LessonStatus, at: string): void {
  run(
    db,
    `INSERT INTO lesson_status (course_id, lesson_id, status, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(course_id, lesson_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
    courseId, lessonId, status, at,
  )
}

/* ============================== 会话与轮次 ============================== */

export type SessionStatus = 'open' | 'finished' | 'abandoned'

export interface SessionRow<S> {
  id: string
  courseId: string
  lessonId: string
  status: SessionStatus
  segment: number
  state: S
  startedAt: string
  finishedAt: string | null
}

interface SessionDbRow {
  id: string
  course_id: string
  lesson_id: string
  status: SessionStatus
  segment: number
  state_json: string
  started_at: string
  finished_at: string | null
}

function toSession<S>(r: SessionDbRow): SessionRow<S> {
  return {
    id: r.id,
    courseId: r.course_id,
    lessonId: r.lesson_id,
    status: r.status,
    segment: Number(r.segment),
    state: fromJson<S>(r.state_json, {} as S),
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  }
}

export function getSession<S>(db: Db, id: string): SessionRow<S> | undefined {
  const r = get<SessionDbRow>(db, 'SELECT * FROM lesson_sessions WHERE id = ?', id)
  return r ? toSession<S>(r) : undefined
}

export function openSessionOf<S>(db: Db, courseId: string, lessonId: string): SessionRow<S> | undefined {
  const r = get<SessionDbRow>(
    db,
    "SELECT * FROM lesson_sessions WHERE course_id = ? AND lesson_id = ? AND status = 'open' ORDER BY started_at DESC LIMIT 1",
    courseId, lessonId,
  )
  return r ? toSession<S>(r) : undefined
}

export function latestSessionOf<S>(db: Db, courseId: string, lessonId: string): SessionRow<S> | undefined {
  const r = get<SessionDbRow>(
    db, 'SELECT * FROM lesson_sessions WHERE course_id = ? AND lesson_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1', courseId, lessonId,
  )
  return r ? toSession<S>(r) : undefined
}

export function insertSession<S>(db: Db, s: SessionRow<S>): void {
  run(
    db,
    `INSERT INTO lesson_sessions (id, course_id, lesson_id, status, segment, state_json, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    s.id, s.courseId, s.lessonId, s.status, s.segment, toJson(s.state), s.startedAt, s.finishedAt,
  )
}

export function updateSession<S>(db: Db, id: string, patch: { status?: SessionStatus; segment?: number; state?: S; finishedAt?: string | null }): void {
  const cur = get<SessionDbRow>(db, 'SELECT * FROM lesson_sessions WHERE id = ?', id)
  if (!cur) return
  run(
    db,
    'UPDATE lesson_sessions SET status = ?, segment = ?, state_json = ?, finished_at = ? WHERE id = ?',
    patch.status ?? cur.status,
    patch.segment ?? cur.segment,
    patch.state !== undefined ? toJson(patch.state) : cur.state_json,
    patch.finishedAt !== undefined ? patch.finishedAt : cur.finished_at,
    id,
  )
}

/** 一门课（或其中一节课）的全部会话，按开课时间从早到晚 */
export function listSessionsOf<S>(db: Db, courseId: string, lessonId?: string): SessionRow<S>[] {
  const rows = lessonId
    ? all<SessionDbRow>(db, 'SELECT * FROM lesson_sessions WHERE course_id = ? AND lesson_id = ? ORDER BY started_at, rowid', courseId, lessonId)
    : all<SessionDbRow>(db, 'SELECT * FROM lesson_sessions WHERE course_id = ? ORDER BY started_at, rowid', courseId)
  return rows.map((r) => toSession<S>(r))
}

/** 这节课一共开过几次课（含放弃的） */
export function countSessions(db: Db, courseId: string, lessonId: string): number {
  return Number(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM lesson_sessions WHERE course_id = ? AND lesson_id = ?', courseId, lessonId)?.n ?? 0)
}

export function abandonOpenSessions(db: Db, courseId: string, lessonId: string, at: string): number {
  return run(
    db,
    "UPDATE lesson_sessions SET status = 'abandoned', finished_at = ? WHERE course_id = ? AND lesson_id = ? AND status = 'open'",
    at, courseId, lessonId,
  ).changes
}

export interface TurnRow<M> {
  seq: number
  role: 'tutor' | 'student'
  action: string | null
  text: string
  data: M
  costYuan: number
  createdAt: string
}

export function listTurns<M>(db: Db, sessionId: string): TurnRow<M>[] {
  return all<{ seq: number; role: 'tutor' | 'student'; action: string | null; text: string; meta_json: string; cost_yuan: number; created_at: string }>(
    db, 'SELECT * FROM lesson_turns WHERE session_id = ? ORDER BY seq', sessionId,
  ).map((r) => ({
    seq: Number(r.seq), role: r.role, action: r.action, text: r.text, data: fromJson<M>(r.meta_json, {} as M), costYuan: Number(r.cost_yuan), createdAt: r.created_at,
  }))
}

export function insertTurn<M>(db: Db, sessionId: string, t: TurnRow<M>): void {
  run(
    db,
    'INSERT INTO lesson_turns (session_id, seq, role, action, text, meta_json, cost_yuan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    sessionId, t.seq, t.role, t.action, t.text, toJson(t.data), t.costYuan, t.createdAt,
  )
}

export function nextTurnSeq(db: Db, sessionId: string): number {
  return Number(get<{ n: number }>(db, 'SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM lesson_turns WHERE session_id = ?', sessionId)?.n ?? 1)
}

export function turnsCost(db: Db, sessionId: string): number {
  return Number(get<{ c: number }>(db, 'SELECT COALESCE(SUM(cost_yuan), 0) AS c FROM lesson_turns WHERE session_id = ?', sessionId)?.c ?? 0)
}

/* ============================== 记忆：课堂记录 ============================== */

export interface LessonLogRow {
  id: string
  lessonId: string
  sessionId: string | null
  /** 本课要点（存库时一行一条） */
  summary: string[]
  performance: string | null
  createdAt: string
  updatedAt: string
}

/*
 * 读记忆时去掉没闭合的公式：以前下课写回按字数硬截，库里有 `…\begin{pmatrix}3&0\\1` 这种半截公式，
 * 记忆抽屉会露出原始 LaTeX，下一节课的记忆上下文也会带着它。新写的已经不会截在公式中间。
 */
const fixMath = tutor.repairMath

type LogDb = { id: string; lesson_id: string; session_id: string | null; summary: string; performance: string | null; created_at: string; updated_at: string }
const toLog = (r: LogDb): LessonLogRow => ({
  id: r.id,
  lessonId: r.lesson_id,
  sessionId: r.session_id,
  summary: r.summary.split('\n').map((s) => fixMath(s.trim())).filter((s) => s),
  performance: r.performance === null ? null : fixMath(r.performance),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export function listLessonLogs(db: Db, courseId: string): LessonLogRow[] {
  return all<LogDb>(db, 'SELECT * FROM lesson_log WHERE course_id = ? ORDER BY created_at DESC, rowid DESC', courseId).map(toLog)
}

export function getLessonLog(db: Db, courseId: string, id: string): LessonLogRow | undefined {
  const r = get<LogDb>(db, 'SELECT * FROM lesson_log WHERE course_id = ? AND id = ?', courseId, id)
  return r ? toLog(r) : undefined
}

export function insertLessonLog(db: Db, courseId: string, x: { lessonId: string; sessionId: string | null; summary: string[]; performance: string | null }, at: string): LessonLogRow {
  const id = newId('log_')
  run(
    db,
    'INSERT INTO lesson_log (id, course_id, lesson_id, session_id, summary, performance, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, courseId, x.lessonId, x.sessionId, x.summary.join('\n'), x.performance, at, at,
  )
  return getLessonLog(db, courseId, id)!
}

export function updateLessonLog(db: Db, courseId: string, id: string, patch: { summary?: string[]; performance?: string | null }, at: string): boolean {
  const cur = getLessonLog(db, courseId, id)
  if (!cur) return false
  run(
    db,
    'UPDATE lesson_log SET summary = ?, performance = ?, updated_at = ? WHERE course_id = ? AND id = ?',
    (patch.summary ?? cur.summary).join('\n'), patch.performance !== undefined ? patch.performance : cur.performance, at, courseId, id,
  )
  return true
}

/* ============================== 记忆：偏好、记号、易错点、笔记 ============================== */

export interface FactRow {
  id: string
  kind: MemoryFactKind
  text: string
  /** lesson:<sessionId> | tutor:<threadId> | student */
  source: string
  lessonId: string | null
  pointIds: string[]
  createdAt: string
  updatedAt: string
}

type FactDb = { id: string; kind: MemoryFactKind; text: string; source: string; lesson_id: string | null; point_ids: string; created_at: string; updated_at: string }
const toFact = (r: FactDb): FactRow => ({
  id: r.id, kind: r.kind, text: fixMath(r.text), source: r.source, lessonId: r.lesson_id, pointIds: fromJson<string[]>(r.point_ids, []), createdAt: r.created_at, updatedAt: r.updated_at,
})

export function listFacts(db: Db, courseId: string): FactRow[] {
  return all<FactDb>(db, 'SELECT * FROM memory_fact WHERE course_id = ? ORDER BY created_at DESC, rowid DESC', courseId).map(toFact)
}

export function getFact(db: Db, courseId: string, id: string): FactRow | undefined {
  const r = get<FactDb>(db, 'SELECT * FROM memory_fact WHERE course_id = ? AND id = ?', courseId, id)
  return r ? toFact(r) : undefined
}

export function insertFact(db: Db, courseId: string, x: { kind: MemoryFactKind; text: string; source: string; lessonId: string | null; pointIds: string[] }, at: string): FactRow {
  const id = newId('fact_')
  run(
    db,
    'INSERT INTO memory_fact (id, course_id, kind, text, source, lesson_id, point_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, courseId, x.kind, x.text, x.source, x.lessonId, toJson(x.pointIds), at, at,
  )
  return getFact(db, courseId, id)!
}

export function updateFact(db: Db, courseId: string, id: string, patch: { kind?: MemoryFactKind; text?: string }, at: string): boolean {
  const cur = getFact(db, courseId, id)
  if (!cur) return false
  run(db, 'UPDATE memory_fact SET kind = ?, text = ?, updated_at = ? WHERE course_id = ? AND id = ?', patch.kind ?? cur.kind, patch.text ?? cur.text, at, courseId, id)
  return true
}

/* ============================== 记忆：问过、没讲透的问题 ============================== */

export interface OpenQuestionRow {
  id: string
  text: string
  lessonId: string | null
  pointIds: string[]
  status: 'open' | 'answered'
  answer: string | null
  createdAt: string
  answeredAt: string | null
}

type QDb = { id: string; text: string; lesson_id: string | null; point_ids: string; status: 'open' | 'answered'; answer: string | null; created_at: string; answered_at: string | null }
const toQ = (r: QDb): OpenQuestionRow => ({
  id: r.id, text: fixMath(r.text), lessonId: r.lesson_id, pointIds: fromJson<string[]>(r.point_ids, []), status: r.status, answer: r.answer, createdAt: r.created_at, answeredAt: r.answered_at,
})

export function listOpenQuestions(db: Db, courseId: string): OpenQuestionRow[] {
  return all<QDb>(db, 'SELECT * FROM open_question WHERE course_id = ? ORDER BY created_at DESC, rowid DESC', courseId).map(toQ)
}

export function getOpenQuestion(db: Db, courseId: string, id: string): OpenQuestionRow | undefined {
  const r = get<QDb>(db, 'SELECT * FROM open_question WHERE course_id = ? AND id = ?', courseId, id)
  return r ? toQ(r) : undefined
}

export function insertOpenQuestion(db: Db, courseId: string, x: { text: string; lessonId: string | null; pointIds: string[] }, at: string): OpenQuestionRow {
  const id = newId('q_')
  run(
    db,
    "INSERT INTO open_question (id, course_id, text, lesson_id, point_ids, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)",
    id, courseId, x.text, x.lessonId, toJson(x.pointIds), at,
  )
  return getOpenQuestion(db, courseId, id)!
}

export function updateOpenQuestion(
  db: Db,
  courseId: string,
  id: string,
  patch: { text?: string; status?: 'open' | 'answered'; answer?: string | null },
  at: string,
): boolean {
  const cur = getOpenQuestion(db, courseId, id)
  if (!cur) return false
  const status = patch.status ?? cur.status
  const answeredAt = status === 'answered' ? (cur.status === 'answered' ? cur.answeredAt : at) : null
  run(
    db,
    'UPDATE open_question SET text = ?, status = ?, answer = ?, answered_at = ? WHERE course_id = ? AND id = ?',
    patch.text ?? cur.text, status, patch.answer !== undefined ? patch.answer : cur.answer, answeredAt, courseId, id,
  )
  return true
}

/** 按 id 前缀删一条记忆（log_ / fact_ / q_）；返回是否删掉 */
export function deleteMemory(db: Db, courseId: string, id: string): boolean {
  if (id.startsWith('log_')) return run(db, 'DELETE FROM lesson_log WHERE course_id = ? AND id = ?', courseId, id).changes > 0
  if (id.startsWith('fact_')) return run(db, 'DELETE FROM memory_fact WHERE course_id = ? AND id = ?', courseId, id).changes > 0
  if (id.startsWith('q_')) return run(db, 'DELETE FROM open_question WHERE course_id = ? AND id = ?', courseId, id).changes > 0
  return false
}

/** 清空这门课的记忆（三张表），不动作答和掌握度 */
export function clearMemory(db: Db, courseId: string): { lessonLogs: number; facts: number; questions: number } {
  return tx(db, () => ({
    lessonLogs: run(db, 'DELETE FROM lesson_log WHERE course_id = ?', courseId).changes,
    facts: run(db, 'DELETE FROM memory_fact WHERE course_id = ?', courseId).changes,
    questions: run(db, 'DELETE FROM open_question WHERE course_id = ?', courseId).changes,
  }))
}

/* ============================== 课堂里模型出的题 ============================== */

export interface LessonQuestionRow {
  id: string
  lessonId: string
  sessionId: string | null
  pointId: string
  stem: string
  reference: string | null
  createdAt: string
}

type LQDb = { id: string; lesson_id: string; session_id: string | null; point_id: string; stem: string; reference: string | null; created_at: string }
const toLQ = (r: LQDb): LessonQuestionRow => ({
  id: r.id, lessonId: r.lesson_id, sessionId: r.session_id, pointId: r.point_id, stem: r.stem, reference: r.reference, createdAt: r.created_at,
})

export function insertLessonQuestion(db: Db, courseId: string, x: Omit<LessonQuestionRow, 'id' | 'createdAt'>, at: string): LessonQuestionRow {
  const id = `lesson:${randomUUID().replace(/-/g, '').slice(0, 12)}`
  run(
    db,
    'INSERT INTO lesson_questions (id, course_id, lesson_id, session_id, point_id, stem, reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, courseId, x.lessonId, x.sessionId, x.pointId, x.stem, x.reference, at,
  )
  return { ...x, id, createdAt: at }
}

export function getLessonQuestion(db: Db, courseId: string, id: string): LessonQuestionRow | undefined {
  const r = get<LQDb>(db, 'SELECT * FROM lesson_questions WHERE course_id = ? AND id = ?', courseId, id)
  return r ? toLQ(r) : undefined
}

export function listLessonQuestions(db: Db, courseId: string): LessonQuestionRow[] {
  return all<LQDb>(db, 'SELECT * FROM lesson_questions WHERE course_id = ? ORDER BY created_at', courseId).map(toLQ)
}

/* ============================== 错题本助教 ============================== */

export interface ThreadRow<S> {
  id: string
  courseId: string
  questionId: string
  pointId: string | null
  state: S
  createdAt: string
  updatedAt: string
}

type ThreadDb = { id: string; course_id: string; question_id: string; point_id: string | null; state_json: string; created_at: string; updated_at: string }
const toThread = <S>(r: ThreadDb): ThreadRow<S> => ({
  id: r.id, courseId: r.course_id, questionId: r.question_id, pointId: r.point_id, state: fromJson<S>(r.state_json, {} as S), createdAt: r.created_at, updatedAt: r.updated_at,
})

export function getThreadFor<S>(db: Db, courseId: string, questionId: string): ThreadRow<S> | undefined {
  const r = get<ThreadDb>(db, 'SELECT * FROM tutor_threads WHERE course_id = ? AND question_id = ? ORDER BY updated_at DESC LIMIT 1', courseId, questionId)
  return r ? toThread<S>(r) : undefined
}

export function getThread<S>(db: Db, id: string): ThreadRow<S> | undefined {
  const r = get<ThreadDb>(db, 'SELECT * FROM tutor_threads WHERE id = ?', id)
  return r ? toThread<S>(r) : undefined
}

export function insertThread<S>(db: Db, t: ThreadRow<S>): void {
  run(
    db,
    'INSERT INTO tutor_threads (id, course_id, question_id, point_id, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    t.id, t.courseId, t.questionId, t.pointId, toJson(t.state), t.createdAt, t.updatedAt,
  )
}

export function updateThread<S>(db: Db, id: string, state: S, at: string): void {
  run(db, 'UPDATE tutor_threads SET state_json = ?, updated_at = ? WHERE id = ?', toJson(state), at, id)
}

export interface MessageRow<M> {
  seq: number
  role: 'tutor' | 'student'
  mode: string | null
  text: string
  data: M
  costYuan: number
  createdAt: string
}

export function listMessages<M>(db: Db, threadId: string): MessageRow<M>[] {
  return all<{ seq: number; role: 'tutor' | 'student'; mode: string | null; text: string; meta_json: string; cost_yuan: number; created_at: string }>(
    db, 'SELECT * FROM tutor_messages WHERE thread_id = ? ORDER BY seq', threadId,
  ).map((r) => ({ seq: Number(r.seq), role: r.role, mode: r.mode, text: r.text, data: fromJson<M>(r.meta_json, {} as M), costYuan: Number(r.cost_yuan), createdAt: r.created_at }))
}

export function insertMessage<M>(db: Db, threadId: string, m: MessageRow<M>): void {
  run(
    db,
    'INSERT INTO tutor_messages (thread_id, seq, role, mode, text, meta_json, cost_yuan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    threadId, m.seq, m.role, m.mode, m.text, toJson(m.data), m.costYuan, m.createdAt,
  )
}

export function nextMessageSeq(db: Db, threadId: string): number {
  return Number(get<{ n: number }>(db, 'SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM tutor_messages WHERE thread_id = ?', threadId)?.n ?? 1)
}
