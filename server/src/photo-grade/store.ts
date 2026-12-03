/**
 * 拍照判分记录和照片的存取（迁移第 9 条的 photo_grades、photo_grade_images）。
 */
import type { PhotoGradeResult } from '@exam/core/photo-grade/index.ts'
import { all, type Db, fromJson, get, run, toJson, tx } from '../db.ts'
import type { PreparedImage } from '../vision-store.ts'

export type PhotoStatus = 'draft' | 'graded' | 'confirmed'

export interface PhotoRecord {
  id: string
  courseId: string
  questionId: string
  pointId: string | null
  mockId: string | null
  mockOrd: number | null
  status: PhotoStatus
  recognized: string | null
  transcript: string | null
  result: PhotoGradeResult | null
  score: number | null
  attemptId: string | null
  seconds: number | null
  costYuan: number
  createdAt: string
  gradedAt: string | null
  confirmedAt: string | null
  updatedAt: string
}

interface Row {
  id: string
  course_id: string
  question_id: string
  point_id: string | null
  mock_id: string | null
  mock_ord: number | null
  status: PhotoStatus
  recognized: string | null
  transcript: string | null
  result_json: string | null
  score: number | null
  attempt_id: string | null
  seconds: number | null
  cost_yuan: number
  created_at: string
  graded_at: string | null
  confirmed_at: string | null
  updated_at: string
}

const toRecord = (r: Row): PhotoRecord => ({
  id: r.id,
  courseId: r.course_id,
  questionId: r.question_id,
  pointId: r.point_id,
  mockId: r.mock_id,
  mockOrd: r.mock_ord === null ? null : Number(r.mock_ord),
  status: r.status,
  recognized: r.recognized,
  transcript: r.transcript,
  result: fromJson<PhotoGradeResult | null>(r.result_json, null),
  score: r.score === null ? null : Number(r.score),
  attemptId: r.attempt_id,
  seconds: r.seconds === null ? null : Number(r.seconds),
  costYuan: Number(r.cost_yuan),
  createdAt: r.created_at,
  gradedAt: r.graded_at,
  confirmedAt: r.confirmed_at,
  updatedAt: r.updated_at,
})

export function insertRecord(db: Db, rec: PhotoRecord, images: PreparedImage[]): void {
  tx(db, () => {
    run(
      db,
      `INSERT INTO photo_grades (id, course_id, question_id, point_id, mock_id, mock_ord, status, recognized, transcript, result_json, score, attempt_id,
         seconds, cost_yuan, created_at, graded_at, confirmed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rec.id, rec.courseId, rec.questionId, rec.pointId, rec.mockId, rec.mockOrd, rec.status, rec.recognized, rec.transcript,
      rec.result ? toJson(rec.result) : null, rec.score, rec.attemptId, rec.seconds, rec.costYuan, rec.createdAt, rec.gradedAt, rec.confirmedAt, rec.updatedAt,
    )
    images.forEach((im, i) => {
      run(db, 'INSERT INTO photo_grade_images (grade_id, ord, sha, width, height, jpeg) VALUES (?, ?, ?, ?, ?, ?)', rec.id, i, im.sha, im.width, im.height, im.jpeg)
    })
  })
}

export function saveRecord(db: Db, rec: PhotoRecord): void {
  run(
    db,
    `UPDATE photo_grades SET point_id = ?, status = ?, recognized = ?, transcript = ?, result_json = ?, score = ?, attempt_id = ?, cost_yuan = ?,
       graded_at = ?, confirmed_at = ?, updated_at = ? WHERE id = ?`,
    rec.pointId, rec.status, rec.recognized, rec.transcript, rec.result ? toJson(rec.result) : null, rec.score, rec.attemptId, rec.costYuan,
    rec.gradedAt, rec.confirmedAt, rec.updatedAt, rec.id,
  )
}

const COLS = 'id, course_id, question_id, point_id, mock_id, mock_ord, status, recognized, transcript, result_json, score, attempt_id, seconds, cost_yuan, created_at, graded_at, confirmed_at, updated_at'

export function getRecord(db: Db, courseId: string, id: string): PhotoRecord | undefined {
  const r = get<Row>(db, `SELECT ${COLS} FROM photo_grades WHERE id = ? AND course_id = ?`, id, courseId)
  return r ? toRecord(r) : undefined
}

/** 一道题的拍照判分（新的在前） */
export function listByQuestion(db: Db, courseId: string, questionId: string): PhotoRecord[] {
  return all<Row>(db, `SELECT ${COLS} FROM photo_grades WHERE course_id = ? AND question_id = ? AND mock_id IS NULL ORDER BY created_at DESC, rowid DESC`, courseId, questionId).map(toRecord)
}

/** 一套模拟卷里的拍照判分（每道题至多一份） */
export function listByMock(db: Db, mockId: string): PhotoRecord[] {
  return all<Row>(db, `SELECT ${COLS} FROM photo_grades WHERE mock_id = ? ORDER BY mock_ord`, mockId).map(toRecord)
}

export function mockRecord(db: Db, mockId: string, ord: number): PhotoRecord | undefined {
  const r = get<Row>(db, `SELECT ${COLS} FROM photo_grades WHERE mock_id = ? AND mock_ord = ? ORDER BY created_at DESC LIMIT 1`, mockId, ord)
  return r ? toRecord(r) : undefined
}

export function deleteRecord(db: Db, id: string): void {
  run(db, 'DELETE FROM photo_grades WHERE id = ?', id)
}

export interface StoredImage {
  ord: number
  sha: string
  width: number
  height: number
  jpeg: Uint8Array | null
}

export function listImages(db: Db, gradeId: string): StoredImage[] {
  return all<{ ord: number; sha: string; width: number; height: number; jpeg: Uint8Array | null }>(
    db,
    'SELECT ord, sha, width, height, jpeg FROM photo_grade_images WHERE grade_id = ? ORDER BY ord',
    gradeId,
  ).map((r) => ({ ord: Number(r.ord), sha: r.sha, width: Number(r.width), height: Number(r.height), jpeg: r.jpeg ?? null }))
}

/** 还在的照片张数 */
export function imageCount(db: Db, gradeId: string): number {
  return Number(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM photo_grade_images WHERE grade_id = ? AND jpeg IS NOT NULL', gradeId)?.n ?? 0)
}

/** 删掉照片（只留尺寸和指纹，判分结果和文字照旧） */
export function clearImages(db: Db, gradeId: string): number {
  return run(db, 'UPDATE photo_grade_images SET jpeg = NULL WHERE grade_id = ? AND jpeg IS NOT NULL', gradeId).changes
}

/** 练习页、错题本里选了照片又没判的：一天后清掉（模拟卷里的跟着卷子走） */
export function pruneDrafts(db: Db, beforeIso: string): number {
  return run(db, "DELETE FROM photo_grades WHERE status = 'draft' AND mock_id IS NULL AND created_at < ?", beforeIso).changes
}

/** 改作答记录里学生写的字（识别的字改过、重新判过之后） */
export function updateAttemptInput(db: Db, courseId: string, attemptId: string, input: string | null): void {
  run(db, 'UPDATE attempts SET input = ? WHERE id = ? AND course_id = ?', input, attemptId, courseId)
}
