/**
 * 课程包公开层的考后回忆（recalls.jsonl，见 core afterexam/pack.ts）：导出、逐行 zod 校验、导入。
 * 导出：这门课「记好了」的回忆（本机记的和课程包带来的往届的），新的在前，最多 20 份；
 *   只带期末 / 补考、学期、年月、每层考点数、标记和当时分层、新加的考点、不在考点里的题数。不带估分、原话、照片。
 * 导入：没有这个文件（旧包）照常导入；有的话逐行校验，考点 id 都要在包里，不合格整包 400。导入后 origin = pack。
 */
import { z } from 'zod'
import { type PackRecall, RECALL_PACK_FILE, RECALL_PACK_MAX, examMonth, termLabel, toPackRecall } from '@exam/core/afterexam/index.ts'
import type { Db } from '../db.ts'
import { ApiError } from '../errors.ts'
import { loadBasePoints } from '../repo.ts'
import { parseOr400 } from '../schemas.ts'
import { insertRecall, listRecalls } from './store.ts'

export { RECALL_PACK_FILE }

const PointRef = z.string().min(1).max(128)
const Tier = z.enum(['must', 'key', 'low', 'none'])
const Count = z.number().int().min(0).max(5000)

export const PackRecallSchema = z.object({
  version: z.literal(1),
  kind: z.enum(['final', 'makeup']),
  term: z.string().max(40),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable(),
  predicted: z.object({ must: Count, key: Count, low: Count, none: Count }),
  marks: z.array(z.object({ pointId: PointRef, name: z.string().max(60), tier: Tier, mark: z.enum(['hit', 'miss', 'unsure']) })).max(5000),
  added: z.array(PointRef).max(100).default([]),
  extra: z.number().int().min(0).max(200),
})

/** 导出：记好了的回忆，标记只留包里有的考点（基础层） */
export function packRecalls(db: Db, courseId: string): PackRecall[] {
  const ids = new Set(loadBasePoints(db, courseId).map((p) => p.id))
  return listRecalls(db, courseId)
    .filter((r) => r.status === 'done')
    .slice(0, RECALL_PACK_MAX)
    .map((r) =>
      toPackRecall({
        kind: r.kind,
        term: r.term || termLabel(r.examAt ?? r.createdAt),
        month: r.month ?? examMonth(r.examAt),
        predicted: r.predicted,
        marks: r.marks.filter((m) => ids.has(m.pointId)),
        added: r.added.filter((id) => ids.has(id)),
        extra: r.extra,
      }),
    )
}

/** 读包里的回忆（没有这个文件返回 undefined）。pointIds 是包里的考点（基础层） */
export function readPackRecalls(text: string | undefined, pointIds: Set<string>): PackRecall[] | undefined {
  if (text === undefined) return undefined
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (lines.length > RECALL_PACK_MAX) throw new ApiError(400, `课程包的考后回忆太多（最多 ${RECALL_PACK_MAX} 份）`)
  return lines.map((line, i) => {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      throw new ApiError(400, `课程包的考后回忆第 ${i + 1} 行不是合法 JSON`)
    }
    const row = parseOr400(PackRecallSchema, raw, `课程包的考后回忆第 ${i + 1} 行`)
    const seen = new Set<string>()
    for (const m of row.marks) {
      if (!pointIds.has(m.pointId)) throw new ApiError(400, `课程包的考后回忆第 ${i + 1} 行指向不存在的考点`)
      if (seen.has(m.pointId)) throw new ApiError(400, `课程包的考后回忆第 ${i + 1} 行有重复的考点`)
      seen.add(m.pointId)
    }
    for (const id of row.added) if (!pointIds.has(id)) throw new ApiError(400, `课程包的考后回忆第 ${i + 1} 行指向不存在的考点`)
    return { ...row, added: [...new Set(row.added)] } as PackRecall
  })
}

/** 导入（在导入事务里）：一行一份，origin = pack、状态「记好了」；保持包里的先后（新的在前） */
export function importRecalls(db: Db, courseId: string, rows: PackRecall[], at: string): void {
  const base = Date.parse(at)
  rows.forEach((r, i) => {
    // 列表按创建时间倒序：包里第一份（最新）时间最晚
    const t = new Date(base - i).toISOString()
    insertRecall(db, {
      courseId,
      origin: 'pack',
      kind: r.kind,
      examAt: null,
      month: r.month,
      term: r.term,
      status: 'done',
      predicted: r.predicted,
      marks: r.marks.map((m) => ({ ...m })),
      notes: '',
      items: [],
      added: r.added,
      extra: r.extra,
      score: null,
      createdAt: t,
      updatedAt: t,
    })
  })
}
