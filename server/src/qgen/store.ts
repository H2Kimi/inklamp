/**
 * AI 出的题（qgen_questions）和 AI 给往年原题配的参考答案（qgen_keys）的存取。迁移第 7 条建的表，删课时级联删掉。
 */
import { all, type Db, fromJson, get, run, toJson, tx } from '../db.ts'
import { setMeta } from '../repo.ts'
import { PUBLIC_SOURCE } from '../public-courses/format.ts'
import { solutionKey } from '../solutions.ts'
import type { GenKey, GenQuestion } from './validate.ts'

export interface StoredGen {
  q: GenQuestion
  verified: boolean
  costYuan: number
  createdAt: string
}

interface GenRow {
  data_json: string
  verified: number
  cost_yuan: number
  created_at: string
}

const toGen = (r: GenRow): StoredGen => ({
  q: fromJson<GenQuestion>(r.data_json, null as unknown as GenQuestion),
  verified: !!r.verified,
  costYuan: r.cost_yuan,
  createdAt: r.created_at,
})

interface GenMeta {
  model?: string
  promptVersion: string
  costYuan: number
  at: string
  origin?: 'model' | 'pack'
}

/** 本地出题和导入共用，同步存好离线可看的答案和思路。 */
export function insertGen(db: Db, courseId: string, q: GenQuestion, meta: GenMeta): boolean {
  return tx(db, () => {
    const r = run(
      db,
      `INSERT OR IGNORE INTO qgen_questions (course_id, id, point_id, response, data_json, verified, origin, model, prompt_version, cost_yuan, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      courseId, q.id, q.pointId, q.response, toJson(q), q.verified ? 1 : 0, meta.origin ?? 'model', meta.model ?? null, meta.promptVersion, meta.costYuan, meta.at,
    )
    if (!r.changes) return false
    setMeta(db, solutionKey(courseId, q.id), toJson({
      v: 1, questionId: q.id, text: solutionText(q), model: meta.model ?? 'pack',
      promptVersion: meta.promptVersion, costYuan: meta.costYuan, createdAt: meta.at,
    }))
    return true
  })
}

function solutionText(q: GenQuestion): string {
  const lines: string[] = []
  if (q.reference) lines.push(q.reference)
  else if (q.solution) lines.push(q.solution)
  const answer = q.options?.length ? q.answer.split(',').join('、') : q.answer
  if (q.reference && q.solution) lines.push('', q.solution)
  lines.push('', `答案：${answer}`)
  return lines.join('\n').trim()
}

export function getGen(db: Db, courseId: string, id: string): StoredGen | undefined {
  const r = get<GenRow>(db, 'SELECT data_json, verified, cost_yuan, created_at FROM qgen_questions WHERE course_id = ? AND id = ?', courseId, id)
  return r ? toGen(r) : undefined
}

export function listGen(db: Db, courseId: string, pointId?: string): StoredGen[] {
  const rows = pointId
    ? all<GenRow>(db, 'SELECT data_json, verified, cost_yuan, created_at FROM qgen_questions WHERE course_id = ? AND point_id = ? ORDER BY created_at, id', courseId, pointId)
    : all<GenRow>(db, 'SELECT data_json, verified, cost_yuan, created_at FROM qgen_questions WHERE course_id = ? ORDER BY created_at, id', courseId)
  return rows.map(toGen)
}

export function upsertKey(db: Db, courseId: string, k: GenKey, meta: { model?: string; promptVersion: string; costYuan: number; at: string }): void {
  run(
    db,
    `INSERT INTO qgen_keys (course_id, question_id, data_json, model, prompt_version, cost_yuan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(course_id, question_id) DO UPDATE SET data_json = excluded.data_json, model = excluded.model,
       prompt_version = excluded.prompt_version, cost_yuan = excluded.cost_yuan, created_at = excluded.created_at`,
    courseId, k.questionId, toJson(k), meta.model ?? null, meta.promptVersion, meta.costYuan, meta.at,
  )
}

export function getKey(db: Db, courseId: string, questionId: string): (GenKey & { publicPack?: true }) | undefined {
  const r = get<{ data_json: string; model: string | null }>(db, 'SELECT data_json, model FROM qgen_keys WHERE course_id = ? AND question_id = ?', courseId, questionId)
  if (!r) return undefined
  const key = fromJson<GenKey>(r.data_json, null as unknown as GenKey)
  return r.model === PUBLIC_SOURCE ? { ...key, publicPack: true } : key
}
