/**
 * 模拟卷的存取（迁移第 7 条的 mock_papers、mock_items）。
 */
import type { AnswerSpec, ResponseType, mock } from '@exam/core'
import { all, type Db, fromJson, get, run, toJson, tx } from '../db.ts'

export type MockStatus = 'draft' | 'doing' | 'paused' | 'submitted'

export interface MockOptions {
  /** 简答题我自己对照答案打分（不用 AI 判） */
  selfGrade?: boolean
}

export interface MockRow {
  id: string
  courseId: string
  length: mock.MockLength
  status: MockStatus
  seed: number
  blueprint: mock.Blueprint
  clock: mock.ExamClock
  options: MockOptions
  report: MockSummary | null
  submitReason: 'manual' | 'timeout' | null
  createdAt: string
  startedAt: string | null
  submittedAt: string | null
  updatedAt: string
}

/** 交卷后的汇总（历史列表、分数走势用；详细成绩单读时现算） */
export interface MockSummary {
  score: number
  total: number
  pending: number
}

/** 考场里的输入方式 */
export type InputShape =
  | { type: 'choice'; count: number; multi: boolean }
  | { type: 'line'; placeholder: string; rule: string }
  | { type: 'matrix'; rows: number; cols: number; prefix?: string }
  | { type: 'lines'; placeholder: string; rule: string }
  | { type: 'essay' }

/** 一道题的题面、参考答案和判法（key 交卷前不下发） */
export interface ItemData {
  kind: mock.ItemKind
  response: ResponseType
  stem: string
  options?: string[]
  /** 换数题 */
  family?: string
  seed?: number
  /** 往年原题、习题的出处 */
  origin?: { year?: string; code?: string; section?: string; no?: number; exercise?: true }
  /** AI 出的题；verified 为程序核对过 */
  ai?: { verified: boolean }
  /** null：还没准备好（等 AI 出题或配答案） */
  key: mock.ItemKey | null
  input: InputShape
  /** 思路（AI 出题、AI 配答案时写的一两句话） */
  brief?: string
}

export interface ItemRow {
  mockId: string
  ord: number
  section: number
  no: number
  score: number
  pointId: string
  source: 'variant' | 'past' | 'exercise' | 'ai' | 'generate'
  questionId: string | null
  data: ItemData
  answer: mock.MockAnswer | null
  flagged: boolean
  grade: mock.ItemGrade | null
  attemptId: string | null
}

interface MockDbRow {
  id: string
  course_id: string
  length: string
  status: string
  seed: number
  blueprint_json: string
  clock_json: string
  options_json: string
  report_json: string | null
  submit_reason: string | null
  created_at: string
  started_at: string | null
  submitted_at: string | null
  updated_at: string
}

const toMock = (r: MockDbRow): MockRow => ({
  id: r.id,
  courseId: r.course_id,
  length: r.length as mock.MockLength,
  status: r.status as MockStatus,
  seed: r.seed,
  blueprint: fromJson<mock.Blueprint>(r.blueprint_json, null as unknown as mock.Blueprint),
  clock: fromJson<mock.ExamClock>(r.clock_json, null as unknown as mock.ExamClock),
  options: fromJson<MockOptions>(r.options_json, {}),
  report: fromJson<MockSummary | null>(r.report_json, null),
  submitReason: (r.submit_reason as MockRow['submitReason']) ?? null,
  createdAt: r.created_at,
  startedAt: r.started_at,
  submittedAt: r.submitted_at,
  updatedAt: r.updated_at,
})

interface ItemDbRow {
  mock_id: string
  ord: number
  section: number
  no: number
  score: number
  point_id: string
  source: string
  question_id: string | null
  data_json: string
  answer_json: string | null
  flagged: number
  grade_json: string | null
  attempt_id: string | null
}

const toItem = (r: ItemDbRow): ItemRow => ({
  mockId: r.mock_id,
  ord: r.ord,
  section: r.section,
  no: r.no,
  score: r.score,
  pointId: r.point_id,
  source: r.source as ItemRow['source'],
  questionId: r.question_id,
  data: fromJson<ItemData>(r.data_json, null as unknown as ItemData),
  answer: fromJson<mock.MockAnswer | null>(r.answer_json, null),
  flagged: !!r.flagged,
  grade: fromJson<mock.ItemGrade | null>(r.grade_json, null),
  attemptId: r.attempt_id,
})

export function insertMock(db: Db, m: MockRow, items: ItemRow[]): void {
  tx(db, () => {
    run(
      db,
      `INSERT INTO mock_papers (id, course_id, length, status, seed, blueprint_json, clock_json, options_json, report_json, submit_reason, created_at, started_at, submitted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      m.id, m.courseId, m.length, m.status, m.seed, toJson(m.blueprint), toJson(m.clock), toJson(m.options), m.report ? toJson(m.report) : null,
      m.submitReason, m.createdAt, m.startedAt, m.submittedAt, m.updatedAt,
    )
    for (const it of items) insertItem(db, it)
  })
}

function insertItem(db: Db, it: ItemRow): void {
  run(
    db,
    `INSERT INTO mock_items (mock_id, ord, section, no, score, point_id, source, question_id, data_json, answer_json, flagged, grade_json, attempt_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    it.mockId, it.ord, it.section, it.no, it.score, it.pointId, it.source, it.questionId, toJson(it.data), it.answer ? toJson(it.answer) : null,
    it.flagged ? 1 : 0, it.grade ? toJson(it.grade) : null, it.attemptId,
  )
}

export function getMock(db: Db, id: string): MockRow | undefined {
  const r = get<MockDbRow>(db, 'SELECT * FROM mock_papers WHERE id = ?', id)
  return r ? toMock(r) : undefined
}

/** 一门课的模拟卷，新的在前 */
export function listMocks(db: Db, courseId: string): MockRow[] {
  return all<MockDbRow>(db, 'SELECT * FROM mock_papers WHERE course_id = ? ORDER BY created_at DESC, id DESC', courseId).map(toMock)
}

export function listAllMocks(db: Db): MockRow[] {
  return all<MockDbRow>(db, 'SELECT * FROM mock_papers ORDER BY created_at DESC, id DESC').map(toMock)
}

export function saveMock(db: Db, m: MockRow): void {
  run(
    db,
    `UPDATE mock_papers SET status = ?, clock_json = ?, options_json = ?, report_json = ?, submit_reason = ?, started_at = ?, submitted_at = ?, updated_at = ?
     WHERE id = ?`,
    m.status, toJson(m.clock), toJson(m.options), m.report ? toJson(m.report) : null, m.submitReason, m.startedAt, m.submittedAt, m.updatedAt, m.id,
  )
}

export function deleteMock(db: Db, id: string): void {
  run(db, 'DELETE FROM mock_papers WHERE id = ?', id)
}

export function listItems(db: Db, mockId: string): ItemRow[] {
  return all<ItemDbRow>(db, 'SELECT * FROM mock_items WHERE mock_id = ? ORDER BY ord', mockId).map(toItem)
}

export function saveItem(db: Db, it: ItemRow): void {
  run(
    db,
    `UPDATE mock_items SET source = ?, question_id = ?, data_json = ?, answer_json = ?, flagged = ?, grade_json = ?, attempt_id = ?
     WHERE mock_id = ? AND ord = ?`,
    it.source, it.questionId, toJson(it.data), it.answer ? toJson(it.answer) : null, it.flagged ? 1 : 0, it.grade ? toJson(it.grade) : null, it.attemptId,
    it.mockId, it.ord,
  )
}

export function saveAnswer(db: Db, mockId: string, ord: number, answer: mock.MockAnswer | null, flagged: boolean | undefined): void {
  if (flagged === undefined) run(db, 'UPDATE mock_items SET answer_json = ? WHERE mock_id = ? AND ord = ?', answer ? toJson(answer) : null, mockId, ord)
  else run(db, 'UPDATE mock_items SET answer_json = ?, flagged = ? WHERE mock_id = ? AND ord = ?', answer ? toJson(answer) : null, flagged ? 1 : 0, mockId, ord)
}

export function saveFlag(db: Db, mockId: string, ord: number, flagged: boolean): void {
  run(db, 'UPDATE mock_items SET flagged = ? WHERE mock_id = ? AND ord = ?', flagged ? 1 : 0, mockId, ord)
}

/** 一门课在模拟卷里出过的题：题目 id → 最近一次的时间（组卷时「最近做过的不重复」） */
export function usedInMocks(db: Db, courseId: string): { questionId: string; at: string; mockId: string }[] {
  return all<{ question_id: string; at: string; mock_id: string }>(
    db,
    `SELECT i.question_id, COALESCE(m.submitted_at, m.started_at, m.created_at) AS at, m.id AS mock_id
     FROM mock_items i JOIN mock_papers m ON m.id = i.mock_id
     WHERE m.course_id = ? AND m.status != 'draft' AND i.question_id IS NOT NULL`,
    courseId,
  ).map((r) => ({ questionId: r.question_id, at: r.at, mockId: r.mock_id }))
}

/** 改作答记录（AI 判的题学生确认或改分后，对错可能变） */
export function updateAttemptRow(db: Db, courseId: string, attempt: { id: string; correct: boolean } & Record<string, unknown>): void {
  run(db, 'UPDATE attempts SET correct = ?, data_json = ? WHERE id = ? AND course_id = ?', attempt.correct ? 1 : 0, toJson(attempt), attempt.id, courseId)
}

export type { AnswerSpec }
