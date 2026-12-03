/**
 * 考后回忆与转补考的表（迁移见 migration.ts）：exam_recalls、course_makeup。
 */
import { randomUUID } from 'node:crypto'
import type { Tier } from '@exam/core'
import type { RecallKind, RecallMark, RecallPointMark } from '@exam/core/afterexam/index.ts'
import { type Db, all, fromJson, get, run, toJson } from '../db.ts'

export type RecallStatus = 'draft' | 'done' | 'skipped'

/** 补充文字里拆出来的一条 */
export interface RecallItem {
  text: string
  /** 对上的考点（status 为 added 时是新加的考点） */
  pointId: string | null
  /** 对不上时模型起的名字 */
  name?: string
  /** matched 对上已有考点；new 对不上、等学生决定；added 学生加进了考点；ignored 学生说不用 */
  status: 'matched' | 'new' | 'added' | 'ignored'
}

export interface RecallRow {
  id: string
  courseId: string
  origin: 'local' | 'pack'
  kind: RecallKind
  examAt: string | null
  month: string | null
  term: string
  status: RecallStatus
  predicted: Record<Tier, number>
  marks: RecallPointMark[]
  notes: string
  items: RecallItem[]
  /** 回忆时新加进考点的 id */
  added: string[]
  extra: number
  score: number | null
  createdAt: string
  updatedAt: string
}

interface RecallDbRow {
  id: string
  course_id: string
  origin: 'local' | 'pack'
  kind: RecallKind
  exam_at: string | null
  month: string | null
  term: string
  status: RecallStatus
  predicted_json: string
  marks_json: string
  notes: string
  items_json: string
  added_json: string
  extra: number
  score: number | null
  created_at: string
  updated_at: string
}

const EMPTY_PREDICTED: Record<Tier, number> = { must: 0, key: 0, low: 0, none: 0 }

function toRow(r: RecallDbRow): RecallRow {
  return {
    id: r.id,
    courseId: r.course_id,
    origin: r.origin,
    kind: r.kind,
    examAt: r.exam_at,
    month: r.month,
    term: r.term,
    status: r.status,
    predicted: { ...EMPTY_PREDICTED, ...fromJson<Partial<Record<Tier, number>>>(r.predicted_json, {}) },
    marks: fromJson<RecallPointMark[]>(r.marks_json, []),
    notes: r.notes,
    items: fromJson<RecallItem[]>(r.items_json, []),
    added: fromJson<string[]>(r.added_json, []),
    extra: Number(r.extra) || 0,
    score: r.score === null ? null : Number(r.score),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

/** 一门课的全部回忆，新的在前 */
export function listRecalls(db: Db, courseId: string): RecallRow[] {
  return all<RecallDbRow>(db, 'SELECT * FROM exam_recalls WHERE course_id = ? ORDER BY created_at DESC, rowid DESC', courseId).map(toRow)
}

/** 本机记的、某一场考试的回忆（考试日期没定时 examAt 为 null） */
export function findLocalRecall(db: Db, courseId: string, examAt: string | null, kind: RecallKind): RecallRow | undefined {
  const r = get<RecallDbRow>(
    db,
    `SELECT * FROM exam_recalls WHERE course_id = ? AND origin = 'local' AND kind = ? AND exam_at IS ?
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    courseId, kind, examAt,
  )
  return r ? toRow(r) : undefined
}

export function insertRecall(db: Db, r: Omit<RecallRow, 'id'> & { id?: string }): RecallRow {
  const id = r.id ?? randomUUID()
  run(
    db,
    `INSERT INTO exam_recalls (id, course_id, origin, kind, exam_at, month, term, status, predicted_json, marks_json, notes, items_json,
       added_json, extra, score, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, r.courseId, r.origin, r.kind, r.examAt, r.month, r.term, r.status, toJson(r.predicted), toJson(r.marks), r.notes,
    toJson(r.items), toJson(r.added), r.extra, r.score, r.createdAt, r.updatedAt,
  )
  return { ...r, id }
}

export function saveRecall(db: Db, r: RecallRow): void {
  run(
    db,
    `UPDATE exam_recalls SET status = ?, term = ?, month = ?, predicted_json = ?, marks_json = ?, notes = ?, items_json = ?, added_json = ?,
       extra = ?, score = ?, updated_at = ? WHERE id = ? AND course_id = ?`,
    r.status, r.term, r.month, toJson(r.predicted), toJson(r.marks), r.notes, toJson(r.items), toJson(r.added), r.extra, r.score, r.updatedAt,
    r.id, r.courseId,
  )
}

/* ============================== 转补考 ============================== */

export interface MakeupRow {
  courseId: string
  /** 原来的期末考试日期（「不转了」时恢复） */
  finalExamAt: string | null
  /** 补考日期不知道时先按哪天排；学生定了日期后课程上的日期就不等于它了 */
  assumedAt: string | null
  passOnlyBefore: boolean
  createdAt: string
  updatedAt: string
}

interface MakeupDbRow {
  course_id: string
  final_exam_at: string | null
  assumed_at: string | null
  pass_only_before: number
  created_at: string
  updated_at: string
}

export function getMakeup(db: Db, courseId: string): MakeupRow | undefined {
  const r = get<MakeupDbRow>(db, 'SELECT * FROM course_makeup WHERE course_id = ?', courseId)
  return r
    ? { courseId: r.course_id, finalExamAt: r.final_exam_at, assumedAt: r.assumed_at, passOnlyBefore: !!r.pass_only_before, createdAt: r.created_at, updatedAt: r.updated_at }
    : undefined
}

export function listMakeups(db: Db): MakeupRow[] {
  return all<{ course_id: string }>(db, 'SELECT course_id FROM course_makeup').map((r) => getMakeup(db, r.course_id)!)
}

export function upsertMakeup(db: Db, m: MakeupRow): void {
  run(
    db,
    `INSERT INTO course_makeup (course_id, final_exam_at, assumed_at, pass_only_before, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(course_id) DO UPDATE SET assumed_at = excluded.assumed_at, updated_at = excluded.updated_at`,
    m.courseId, m.finalExamAt, m.assumedAt, m.passOnlyBefore ? 1 : 0, m.createdAt, m.updatedAt,
  )
}

export function deleteMakeup(db: Db, courseId: string): void {
  run(db, 'DELETE FROM course_makeup WHERE course_id = ?', courseId)
}

export type { RecallMark }
