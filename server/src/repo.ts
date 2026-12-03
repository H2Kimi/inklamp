/**
 * 数据访问：表行 ↔ 共用类型。所有函数都是同步的（node:sqlite）。
 */
import { USAGE_GROUP_LABEL, usageGroupOf, type UsageGroupKey } from '@exam/core/llm/usage-groups.ts'
import { createHash } from 'node:crypto'
import type {
  AnalysisBasis, Attempt, Base, ExamHeader, ExamPoint, Override, PackManifest, Paper, Question, SourceDoc, SourceKind,
  SourcePage, SourceRole, VisionPageState,
} from '@exam/core'
import { vision } from '@exam/core'
import type { learner } from '@exam/core'
import { countChars } from '../../packages/core/src/ingest/util.ts'
import { type Db, all, fromJson, get, run, toJson, tx } from './db.ts'

type LearnerState = learner.LearnerState

/* ============================== meta ============================== */

export function getMeta(db: Db, key: string): string | undefined {
  return get<{ value: string }>(db, 'SELECT value FROM meta WHERE key = ?', key)?.value
}

export function setMeta(db: Db, key: string, value: string): void {
  run(db, 'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)
}

/* ============================== 课程 ============================== */

export interface Course {
  id: string
  name: string
  /** YYYY-MM-DD 或 ISO 时间；null = 还不知道 */
  examAt: string | null
  base: Base
  passOnly: boolean
  weight: number
  origin: 'local' | 'pack'
  pack?: PackManifest
  createdAt: string
  updatedAt: string
}

interface CourseRow {
  id: string
  name: string
  exam_at: string | null
  base: Base
  pass_only: number
  weight: number
  origin: 'local' | 'pack'
  pack_json: string | null
  created_at: string
  updated_at: string
}

function toCourse(r: CourseRow): Course {
  const c: Course = {
    id: r.id,
    name: r.name,
    examAt: r.exam_at,
    base: r.base,
    passOnly: !!r.pass_only,
    weight: r.weight,
    origin: r.origin,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
  if (r.pack_json) c.pack = fromJson<PackManifest>(r.pack_json, undefined as unknown as PackManifest)
  return c
}

export function insertCourse(db: Db, c: Course): void {
  run(
    db,
    `INSERT INTO courses (id, name, exam_at, base, pass_only, weight, origin, pack_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.id, c.name, c.examAt, c.base, c.passOnly ? 1 : 0, c.weight, c.origin, c.pack ? toJson(c.pack) : null,
    c.createdAt, c.updatedAt,
  )
}

export function getCourse(db: Db, id: string): Course | undefined {
  const r = get<CourseRow>(db, 'SELECT * FROM courses WHERE id = ?', id)
  return r ? toCourse(r) : undefined
}

export function listCourses(db: Db): Course[] {
  return all<CourseRow>(db, 'SELECT * FROM courses ORDER BY created_at, id').map(toCourse)
}

export function updateCourse(
  db: Db,
  id: string,
  patch: Partial<Pick<Course, 'name' | 'examAt' | 'base' | 'passOnly' | 'weight'>>,
  at: string,
): void {
  const c = getCourse(db, id)
  if (!c) return
  const n = { ...c, ...patch }
  run(
    db,
    'UPDATE courses SET name = ?, exam_at = ?, base = ?, pass_only = ?, weight = ?, updated_at = ? WHERE id = ?',
    n.name, n.examAt, n.base, n.passOnly ? 1 : 0, n.weight, at, id,
  )
}

export function deleteCourse(db: Db, id: string): void {
  // pages / questions 的外键挂在 sources / papers 上，级联删除即可
  run(db, 'DELETE FROM courses WHERE id = ?', id)
  run(db, 'DELETE FROM meta WHERE key = ?', `analysis:${id}`)
  run(db, 'DELETE FROM meta WHERE key = ?', `syllabus-sources:${id}`)
  const prefix = `source-type-pending:${id}:`
  run(db, 'DELETE FROM meta WHERE substr(key, 1, ?) = ?', prefix.length, prefix)
}

export function courseCounts(db: Db, id: string): { sources: number; papers: number; questions: number; points: number; generated?: number } {
  const n = (sql: string) => Number(get<{ n: number }>(db, sql, id)?.n ?? 0)
  const generated = n('SELECT COUNT(*) AS n FROM qgen_questions WHERE course_id = ?')
  return {
    ...(generated ? { generated } : {}),
    sources: n('SELECT COUNT(*) AS n FROM sources WHERE course_id = ?'),
    papers: n(`SELECT COUNT(*) AS n FROM papers p WHERE p.course_id = ? AND ${LIVE_EXAM}`),
    questions: n(`SELECT COUNT(*) AS n FROM questions q JOIN papers p
      ON p.course_id = q.course_id AND p.id = q.paper_id
      WHERE p.course_id = ? AND ((${LIVE_EXAM}) OR (${LIVE_EXERCISES}))`),
    points: n('SELECT COUNT(*) AS n FROM points WHERE course_id = ?'),
  }
}

interface AnalysisRecord {
  basis: AnalysisBasis
  sourceStamp: string
  outlineStamp?: string
  /** 这次分析时每份划重点的指纹（资料 id → 指纹）；以前的都还在、没改过时，卷子归并给的必考 / 不考标记照留 */
  outlineSources?: Record<string, string>
}

export function readAnalysis(db: Db, courseId: string): AnalysisRecord | undefined {
  return fromJson(getMeta(db, `analysis:${courseId}`), undefined)
}

export function analysisBasis(db: Db, courseId: string): AnalysisBasis | null {
  return readAnalysis(db, courseId)?.basis
    ?? (get(db, `SELECT 1 FROM papers p WHERE p.course_id = ? AND ${LIVE_EXAM} LIMIT 1`, courseId) ? 'papers' : null)
}

export function saveAnalysis(db: Db, courseId: string, record: AnalysisRecord): void {
  setMeta(db, `analysis:${courseId}`, toJson(record))
}

/* ============================== 资料与页面 ============================== */

export interface SourceInfo {
  id: string
  courseId: string
  fileName: string
  kind: SourceKind
  role?: SourceRole
  size: number
  header?: ExamHeader
  warnings: string[]
  converted: boolean
  pageCount: number
  charCount: number
  /** 仍需视觉识别的页数（扫描件、乱码、公式密集页） */
  visionPages: number
  visionRecognized?: number
  visionDirty?: true
  visionTextOnly?: true
  createdAt: string
}

interface SourceRow {
  course_id: string
  id: string
  file_name: string
  kind: SourceKind
  role: SourceRole | null
  size: number
  header_json: string | null
  warnings_json: string
  converted: number
  created_at: string
  page_count: number
  char_count: number | null
  vision_pages: number | null
  vision_recognized: number
  vision_dirty: number
  vision_text_only: number
}

const SOURCE_SELECT = `
  SELECT s.*,
    (SELECT COUNT(*) FROM pages p WHERE p.course_id = s.course_id AND p.source_id = s.id) AS page_count,
    (SELECT SUM(CASE WHEN v.override_text IS NULL THEN p.char_count
                     ELSE length(replace(replace(replace(v.override_text, ' ', ''), char(10), ''), char(9), '')) END)
       FROM pages p LEFT JOIN vision_pages v USING(course_id, source_id, page)
       WHERE p.course_id = s.course_id AND p.source_id = s.id) AS char_count,
    (SELECT COUNT(*) FROM pages p LEFT JOIN vision_pages v USING(course_id, source_id, page)
      WHERE p.course_id = s.course_id AND p.source_id = s.id
        AND (p.needs_vision = 1 OR p.garbled = 1 OR p.math_heavy = 1) AND v.result_json IS NULL) AS vision_pages,
    (SELECT COUNT(*) FROM vision_pages v WHERE v.course_id = s.course_id AND v.source_id = s.id AND v.result_json IS NOT NULL) AS vision_recognized
  FROM sources s`

function toSource(r: SourceRow): SourceInfo {
  const s: SourceInfo = {
    id: r.id,
    courseId: r.course_id,
    fileName: r.file_name,
    kind: r.kind,
    size: r.size,
    warnings: fromJson<string[]>(r.warnings_json, []),
    converted: !!r.converted,
    pageCount: Number(r.page_count),
    charCount: Number(r.char_count ?? 0),
    visionPages: Number(r.vision_pages ?? 0),
    createdAt: r.created_at,
  }
  if (r.role) s.role = r.role
  if (r.vision_recognized) s.visionRecognized = r.vision_recognized
  if (r.vision_dirty) s.visionDirty = true
  if (r.vision_text_only) s.visionTextOnly = true
  const header = fromJson<ExamHeader | null>(r.header_json, null)
  if (header) s.header = header
  return s
}

export function insertSource(
  db: Db,
  courseId: string,
  doc: SourceDoc,
  meta: { size: number; converted: boolean; at: string },
): void {
  tx(db, () => {
    const ord = Number(get<{ n: number }>(db, 'SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM sources WHERE course_id = ?', courseId)?.n ?? 1)
    run(
      db,
      `INSERT INTO sources (course_id, id, file_name, kind, role, size, header_json, warnings_json, converted, ord, created_at, text_header_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      courseId, doc.id, doc.fileName, doc.kind, doc.role ?? null, meta.size, doc.header ? toJson(doc.header) : null,
      toJson(doc.warnings), meta.converted ? 1 : 0, ord, meta.at, doc.header ? toJson(doc.header) : null,
    )
    const byPage = new Map<number, SourceDoc['blocks']>()
    for (const b of doc.blocks) {
      const list = byPage.get(b.page) ?? []
      list.push(b)
      byPage.set(b.page, list)
    }
    for (const p of doc.pages) {
      run(
        db,
        `INSERT INTO pages (course_id, source_id, page, text, char_count, garbled, needs_vision, blocks_json, math_heavy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        courseId, doc.id, p.page, p.text, p.charCount, p.garbled ? 1 : 0, p.needsVision ? 1 : 0, toJson(byPage.get(p.page) ?? []),
        p.mathHeavy ? 1 : 0,
      )
    }
  })
}

export function listSources(db: Db, courseId: string): SourceInfo[] {
  return all<SourceRow>(db, `${SOURCE_SELECT} WHERE s.course_id = ? ORDER BY s.ord`, courseId).map(toSource)
}

export function getSource(db: Db, courseId: string, id: string): SourceInfo | undefined {
  const r = get<SourceRow>(db, `${SOURCE_SELECT} WHERE s.course_id = ? AND s.id = ?`, courseId, id)
  return r ? toSource(r) : undefined
}

export type PageWithBlocks = SourcePage & { blocks: SourceDoc['blocks']; vision?: VisionPageState }

interface PageRow {
  page: number
  text: string
  char_count: number
  garbled: number
  needs_vision: number
  math_heavy: number
  blocks_json: string
  image_sha: string | null
  result_json: string | null
  revision: number | null
  override_text: string | null
  confirmed: number | null
}

export function getPages(db: Db, courseId: string, sourceId: string): PageWithBlocks[] {
  return all<PageRow>(
    db,
    `SELECT p.*, v.image_sha, v.result_json, v.revision, v.override_text, v.confirmed
       FROM pages p LEFT JOIN vision_pages v USING(course_id, source_id, page)
       WHERE p.course_id = ? AND p.source_id = ? ORDER BY p.page`,
    courseId, sourceId,
  ).map((r) => {
    const text = r.override_text ?? r.text
    const result = fromJson<Pick<VisionPageState, 'compared' | 'differences'>>(r.result_json, { compared: false, differences: [] })
    const differences = r.override_text === null ? result.differences : vision.carryVisionDifferences(r.text, text, result.differences)
    const page: PageWithBlocks = {
      page: r.page,
      text,
      charCount: r.override_text === null ? r.char_count : countChars(text),
      garbled: !!r.garbled,
      needsVision: !!r.needs_vision,
      blocks: r.override_text === null ? fromJson(r.blocks_json, []) : vision.visionBlocks(sourceId, r.page, text, differences),
      ...(r.math_heavy ? { mathHeavy: true } : {}),
    }
    if (r.revision !== null) {
      page.vision = {
        hasImage: r.image_sha !== null, recognized: r.result_json !== null, confirmed: !!r.confirmed, revision: r.revision,
        compared: result.compared, differences,
        ...(r.override_text === null ? {} : { baseText: r.text }),
      }
    }
    return page
  })
}

export function setSourceRole(db: Db, courseId: string, id: string, role: SourceRole): void {
  run(db, 'UPDATE sources SET role = ? WHERE course_id = ? AND id = ?', role, courseId, id)
}

export function writeSourceHeader(db: Db, courseId: string, sourceId: string, header: ExamHeader): void {
  const value = Object.keys(header).length ? toJson(header) : null
  run(db, 'UPDATE sources SET header_json = ?, text_header_json = ? WHERE course_id = ? AND id = ?', value, value, courseId, sourceId)
}

export function sourceTypePending(db: Db, courseId: string, id: string): boolean {
  return getMeta(db, `source-type-pending:${courseId}:${id}`) === '1'
}

export function setSourceTypePending(db: Db, courseId: string, id: string, pending: boolean): void {
  const key = `source-type-pending:${courseId}:${id}`
  if (pending) setMeta(db, key, '1')
  else run(db, 'DELETE FROM meta WHERE key = ?', key)
}

/** 同一任务只续跑同一批输入；核对文字、改类型、添加和删除资料都会改变指纹。 */
export function analysisSourceStamp(db: Db, courseId: string, role?: SourceRole): string {
  const sources = all<{ id: string; role: SourceRole | null }>(db, 'SELECT id, role FROM sources WHERE course_id = ? ORDER BY ord', courseId)
    .filter((s) => !role || s.role === role)
  const ids = new Set(sources.map((s) => s.id))
  const versions = all<{ source_id: string; page: number; revision: number }>(db,
    'SELECT source_id, page, revision FROM vision_pages WHERE course_id = ? ORDER BY source_id, page', courseId)
    .filter((p) => ids.has(p.source_id))
  return createHash('sha256').update(toJson([sources, versions])).digest('hex')
}

/** 每份划重点各自的指纹（资料 id → 指纹；识别文字改过也会变） */
export function outlineSourceStamps(db: Db, courseId: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of all<{ id: string }>(db, "SELECT id FROM sources WHERE course_id = ? AND role = 'outline' ORDER BY ord", courseId)) {
    const versions = all<{ page: number; revision: number }>(db,
      'SELECT page, revision FROM vision_pages WHERE course_id = ? AND source_id = ? ORDER BY page', courseId, s.id)
    out[s.id] = createHash('sha256').update(toJson([s.id, versions])).digest('hex').slice(0, 32)
  }
  return out
}

/** 删资料：连同它的页面、提取出的试卷和题目（题目归属留着无害，统计时会忽略） */
export function deleteSource(db: Db, courseId: string, id: string): void {
  tx(db, () => {
    setSourceTypePending(db, courseId, id, false)
    run(db, 'DELETE FROM papers WHERE course_id = ? AND source_id = ?', courseId, id)
    run(db, 'DELETE FROM sources WHERE course_id = ? AND id = ?', courseId, id)
  })
}

export function isFileReferenced(db: Db, sha: string): boolean {
  return !!get(db, 'SELECT 1 FROM sources WHERE id = ? UNION ALL SELECT 1 FROM vision_pages WHERE original_sha = ? LIMIT 1', sha, sha)
}

/* ============================== 试卷与题目 ============================== */

interface PaperRow {
  id: string
  source_id: string
  year: string | null
  code: string | null
  kind: Paper['kind'] | 'exercises'
  header_json: string
  score_check_json: string
}

const LIVE_EXAM = `p.kind <> 'exercises' AND NOT EXISTS (SELECT 1 FROM sources s
  WHERE s.course_id = p.course_id AND s.id = p.source_id AND s.role <> 'past_paper')`
const LIVE_EXERCISES = `p.kind = 'exercises' AND NOT EXISTS (SELECT 1 FROM sources s
  WHERE s.course_id = p.course_id AND s.id = p.source_id AND s.role <> 'exercises')`

/** 保存一套卷（同 id 的旧卷和题目先删掉） */
export function savePaper(db: Db, courseId: string, paper: Paper, at: string): void {
  tx(db, () => {
    run(db, 'DELETE FROM papers WHERE course_id = ? AND id = ?', courseId, paper.id)
    run(
      db,
      `INSERT INTO papers (course_id, id, source_id, year, code, kind, header_json, score_check_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      courseId, paper.id, paper.sourceId, paper.year ?? null, paper.code ?? null, paper.sourceRole ?? paper.kind, toJson(paper.header),
      toJson(paper.scoreCheck), at,
    )
    paper.questions.forEach((q, i) => {
      run(
        db,
        `INSERT INTO questions (course_id, paper_id, id, ord, section, no, score, response, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        courseId, paper.id, q.id, i, q.section, q.no, q.score, q.response, toJson({ ...q, paperId: paper.id }),
      )
    })
  })
}

export function hasPaper(db: Db, courseId: string, id: string): boolean {
  return !!get(db, `SELECT 1 FROM papers p WHERE p.course_id = ? AND p.id = ? AND ${LIVE_EXAM}`, courseId, id)
}

/** 课程里的全部卷子（含题目），按年份、卷号排序 */
export function loadPapers(db: Db, courseId: string): Paper[] {
  return loadQuestionSets(db, courseId, LIVE_EXAM)
}

export function loadExercises(db: Db, courseId: string): Paper[] {
  return loadQuestionSets(db, courseId, LIVE_EXERCISES)
}

function loadQuestionSets(db: Db, courseId: string, where: string): Paper[] {
  const rows = all<PaperRow>(db, `SELECT * FROM papers p WHERE course_id = ? AND ${where} ORDER BY year, code, created_at, id`, courseId)
  if (!rows.length) return []
  const ids = new Set(rows.map((r) => r.id))
  const qs = all<{ paper_id: string; data_json: string }>(
    db,
    'SELECT paper_id, data_json FROM questions WHERE course_id = ? ORDER BY paper_id, ord',
    courseId,
  )
  const byPaper = new Map<string, Question[]>()
  const pending = new Set(all<{ source_id: string; page: number }>(db,
    'SELECT source_id, page FROM vision_pages WHERE course_id = ? AND result_json IS NOT NULL AND confirmed = 0', courseId,
  ).map((r) => `${r.source_id}:${r.page}`))
  for (const r of qs) {
    if (!ids.has(r.paper_id)) continue
    const list = byPaper.get(r.paper_id) ?? []
    const question = fromJson<Question>(r.data_json, null as unknown as Question)
    if (question.srcBlockIds?.some((id) => pending.has(id.slice(0, id.lastIndexOf(':'))))) question.unreviewed = true
    list.push(question)
    byPaper.set(r.paper_id, list)
  }
  return rows.map((r) => {
    const p: Paper = {
      id: r.id,
      sourceId: r.source_id,
      kind: r.kind === 'exercises' ? 'unknown' : r.kind,
      header: fromJson<ExamHeader>(r.header_json, {}),
      questions: byPaper.get(r.id) ?? [],
      scoreCheck: fromJson(r.score_check_json, { expected: null, actual: 0, ok: false }),
    }
    if (r.kind === 'exercises') p.sourceRole = 'exercises'
    if (r.year) p.year = r.year
    if (r.code) p.code = r.code
    return p
  })
}

/* ============================== 考点与归属（基础层） ============================== */

export function loadAssignment(db: Db, courseId: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of all<{ question_id: string; point_id: string }>(
    db,
    'SELECT question_id, point_id FROM assignments WHERE course_id = ? ORDER BY rowid',
    courseId,
  )) out[r.question_id] = r.point_id
  return out
}

/** 基础层考点；questionIds 按归属表重建（归属表是唯一来源） */
export function loadBasePoints(db: Db, courseId: string): ExamPoint[] {
  const asg = loadAssignment(db, courseId)
  const points = all<{ data_json: string }>(db, 'SELECT data_json FROM points WHERE course_id = ? ORDER BY ord', courseId).map(
    (r) => fromJson<ExamPoint>(r.data_json, null as unknown as ExamPoint),
  )
  const byId = new Map(points.map((p) => [p.id, p]))
  for (const p of points) p.questionIds = []
  for (const [qid, pid] of Object.entries(asg)) byId.get(pid)?.questionIds.push(qid)
  return points
}

export function insertPoint(db: Db, courseId: string, p: ExamPoint, at: string): void {
  const ord = Number(get<{ n: number }>(db, 'SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM points WHERE course_id = ?', courseId)?.n ?? 1)
  run(
    db,
    'INSERT INTO points (course_id, id, ord, name, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    courseId, p.id, ord, p.name, toJson({ ...p, questionIds: [] }), at,
  )
}

export function updatePointData(db: Db, courseId: string, p: ExamPoint): void {
  run(db, 'UPDATE points SET name = ?, data_json = ? WHERE course_id = ? AND id = ?', p.name, toJson({ ...p, questionIds: [] }), courseId, p.id)
}

/** 只在这道题还没有归属时写入（基础层归属一旦定下就不被后续分析改动） */
export function insertAssignment(db: Db, courseId: string, questionId: string, pointId: string): boolean {
  return run(db, 'INSERT OR IGNORE INTO assignments (course_id, question_id, point_id) VALUES (?, ?, ?)', courseId, questionId, pointId).changes > 0
}

export function setExerciseAssignment(db: Db, courseId: string, questionId: string, pointId: string): void {
  run(db, `INSERT INTO assignments (course_id, question_id, point_id) VALUES (?, ?, ?)
    ON CONFLICT(course_id, question_id) DO UPDATE SET point_id = excluded.point_id`, courseId, questionId, pointId)
}

/* ============================== 学生修正 ============================== */

export interface OverrideRow {
  seq: number
  op: Override
  createdAt: string
}

export function listOverrides(db: Db, courseId: string): OverrideRow[] {
  return all<{ seq: number; op_json: string; created_at: string }>(
    db,
    'SELECT seq, op_json, created_at FROM overrides WHERE course_id = ? ORDER BY seq',
    courseId,
  ).map((r) => ({ seq: Number(r.seq), op: fromJson<Override>(r.op_json, null as unknown as Override), createdAt: r.created_at }))
}

export function addOverride(db: Db, courseId: string, op: Override, at: string): number {
  return run(db, 'INSERT INTO overrides (course_id, op_json, created_at) VALUES (?, ?, ?)', courseId, toJson(op), at).lastInsertRowid
}

export function deleteOverride(db: Db, courseId: string, seq: number): boolean {
  return run(db, 'DELETE FROM overrides WHERE course_id = ? AND seq = ?', courseId, seq).changes > 0
}

/* ============================== 掌握度与作答 ============================== */

export function loadStates(db: Db, courseId?: string): LearnerState[] {
  const rows = courseId
    ? all<{ state_json: string }>(db, 'SELECT state_json FROM mastery WHERE course_id = ? ORDER BY point_id', courseId)
    : all<{ state_json: string }>(db, 'SELECT state_json FROM mastery ORDER BY course_id, point_id')
  return rows.map((r) => fromJson<LearnerState>(r.state_json, null as unknown as LearnerState))
}

export function getState(db: Db, courseId: string, pointId: string): LearnerState | undefined {
  const r = get<{ state_json: string }>(db, 'SELECT state_json FROM mastery WHERE course_id = ? AND point_id = ?', courseId, pointId)
  return r ? fromJson<LearnerState>(r.state_json, null as unknown as LearnerState) : undefined
}

/** 整个状态对象原样保存（learner 的扩展字段不能丢） */
export function saveState(db: Db, s: LearnerState, at: string): void {
  run(
    db,
    `INSERT INTO mastery (course_id, point_id, state_json, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(course_id, point_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
    s.courseId, s.pointId, toJson(s), at,
  )
}

/** 作答记录：共用类型 Attempt + 学生写的答案（存在 attempts.input 列，不在 data_json 里） */
export type StoredAttempt = Attempt & { input?: string }

export function insertAttempt(db: Db, courseId: string, a: Attempt, input?: string | null): void {
  run(
    db,
    'INSERT INTO attempts (id, course_id, point_id, question_id, at, correct, data_json, input) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    a.id, courseId, a.pointId, a.questionId, a.at, a.correct ? 1 : 0, toJson(a), input ?? null,
  )
}

function toStoredAttempt(r: { data_json: string; input: string | null }): StoredAttempt {
  const a: StoredAttempt = fromJson<Attempt>(r.data_json, null as unknown as Attempt)
  if (r.input !== null && r.input !== undefined) a.input = r.input
  return a
}

export function listAttempts(db: Db, courseId: string, limit: number): StoredAttempt[] {
  return all<{ data_json: string; input: string | null }>(
    db,
    'SELECT data_json, input FROM attempts WHERE course_id = ? ORDER BY at DESC, rowid DESC LIMIT ?',
    courseId, limit,
  ).map(toStoredAttempt)
}

/** 一门课的全部作答，按时间升序（练习数据、错题本用） */
export function listCourseAttempts(db: Db, courseId: string): StoredAttempt[] {
  return all<{ data_json: string; input: string | null }>(
    db,
    'SELECT data_json, input FROM attempts WHERE course_id = ? ORDER BY at ASC, rowid ASC',
    courseId,
  ).map(toStoredAttempt)
}

/** 某个时间之后的全部作答（跨课程，按时间升序），给排程算「刚连续学了多久」 */
export function listAttemptsSince(db: Db, sinceIso: string): { courseId: string; at: string; seconds: number }[] {
  return all<{ course_id: string; data_json: string }>(
    db,
    'SELECT course_id, data_json FROM attempts WHERE at >= ? ORDER BY at ASC, rowid ASC LIMIT 2000',
    sinceIso,
  ).map((r) => {
    const a = fromJson<Attempt>(r.data_json, null as unknown as Attempt)
    return { courseId: r.course_id, at: a.at, seconds: Math.max(0, Number(a.seconds) || 0) }
  })
}

/* ============================== 模型调用记录 ============================== */

export interface LlmCallRecord {
  at: string
  courseId?: string
  jobId?: string
  step: string
  model?: string
  cached: boolean
  ok: boolean
  promptTokens: number
  completionTokens: number
  cachedPromptTokens: number
  costYuan: number
  ms: number
  error?: string
}

export function insertLlmCall(db: Db, r: LlmCallRecord): void {
  run(
    db,
    `INSERT INTO llm_calls (at, course_id, job_id, step, model, cached, ok, prompt_tokens, completion_tokens,
       cached_prompt_tokens, cost_yuan, ms, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    r.at, r.courseId ?? null, r.jobId ?? null, r.step, r.model ?? null, r.cached ? 1 : 0, r.ok ? 1 : 0, r.promptTokens,
    r.completionTokens, r.cachedPromptTokens, r.costYuan, Math.round(r.ms), r.error ?? null,
  )
}

/** 这个数据目录累计记下的模型花费（元），给花费上限做起点 */
export function totalLlmCost(db: Db): number {
  const r = get<{ cost: number }>(db, 'SELECT COALESCE(SUM(cost_yuan), 0) AS cost FROM llm_calls')
  return Number(r?.cost ?? 0)
}

export function llmUsage(db: Db, courseId?: string) {
  const where = courseId ? 'WHERE course_id = ?' : ''
  const params = courseId ? [courseId] : []
  const total = get<{ calls: number; cached: number; failed: number; prompt: number; completion: number; cost: number }>(
    db,
    `SELECT COUNT(*) AS calls, COALESCE(SUM(cached), 0) AS cached, COALESCE(SUM(1 - ok), 0) AS failed,
       COALESCE(SUM(CASE WHEN cached = 0 THEN prompt_tokens ELSE 0 END), 0) AS prompt,
       COALESCE(SUM(CASE WHEN cached = 0 THEN completion_tokens ELSE 0 END), 0) AS completion,
       COALESCE(SUM(cost_yuan), 0) AS cost
     FROM llm_calls ${where}`,
    ...params,
  )!
  const bySteps = all<{ step: string; calls: number; cost: number }>(
    db,
    `SELECT step, COUNT(*) AS calls, COALESCE(SUM(cost_yuan), 0) AS cost FROM llm_calls ${where} GROUP BY step ORDER BY step`,
    ...params,
  )
  return {
    calls: Number(total.calls),
    cachedCalls: Number(total.cached),
    failedCalls: Number(total.failed),
    promptTokens: Number(total.prompt),
    completionTokens: Number(total.completion),
    costYuan: Math.round(Number(total.cost) * 10000) / 10000,
    bySteps: bySteps.map((r) => ({ step: r.step, calls: Number(r.calls), costYuan: Math.round(Number(r.cost) * 10000) / 10000 })),
    groups: usageGroups(bySteps),
  }
}

export { usageGroupOf, type UsageGroupKey } from '@exam/core/llm/usage-groups.ts'

function usageGroups(bySteps: { step: string; calls: number; cost: number }[]) {
  const sums = new Map<UsageGroupKey, { calls: number; cost: number }>()
  for (const r of bySteps) {
    const k = usageGroupOf(r.step)
    const g = sums.get(k) ?? { calls: 0, cost: 0 }
    g.calls += Number(r.calls)
    g.cost += Number(r.cost)
    sums.set(k, g)
  }
  return (Object.keys(USAGE_GROUP_LABEL) as UsageGroupKey[])
    .filter((k) => sums.has(k))
    .map((k) => ({ key: k, label: USAGE_GROUP_LABEL[k], calls: sums.get(k)!.calls, costYuan: Math.round(sums.get(k)!.cost * 10000) / 10000 }))
}
