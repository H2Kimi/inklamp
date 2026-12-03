/**
 * 自测单、一页纸存在现有的 meta 表里（不加数据库迁移）：
 *   sheets:selftest:<courseId>  模型写的提问和要点（StoredSelfTest）
 *   sheets:onepage:<courseId>   模型写的一页纸要点（StoredOnePage）
 *   sheets:marks:<courseId>     自测单每组最近一次「会 / 不会」（{ 考点 id: StoredMark }）
 *   sheets:form:<courseId>      学生选的考试形式（closed / half / open；卷头读得出来时不用选）
 * 删除课程的路由不归这条线管：启动时（挂路由时）把已经没有课程的键一起删掉（pruneOrphanSheets）。
 */
import * as sheets from '@exam/core/sheets/index.ts'
import { all, run } from '../db.ts'
import type { Db } from '../db.ts'
import { getMeta, setMeta } from '../repo.ts'

export const SHEET_META_PREFIX = 'sheets:'

export type SheetKind = 'selftest' | 'onepage' | 'marks' | 'form'

export const sheetKey = (kind: SheetKind, courseId: string) => `${SHEET_META_PREFIX}${kind}:${courseId}`

interface StoredBase {
  v: 1
  /** 生成时生效考点的指纹（tutor.pointsHash）：变了就重做 */
  pointsHash: string
  promptVersion: string
  model: string
  costYuan: number
  createdAt: string
}

export interface StoredSelfTest extends StoredBase {
  groups: sheets.SelfTestGroupDraft[]
}

export interface StoredOnePage extends StoredBase {
  items: sheets.OnePageItemDraft[]
}

function readJson<T>(db: Db, key: string): T | null {
  const raw = getMeta(db, key)
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function readSelfTest(db: Db, courseId: string): StoredSelfTest | null {
  const s = readJson<StoredSelfTest>(db, sheetKey('selftest', courseId))
  return s && s.v === 1 && Array.isArray(s.groups) ? s : null
}

export function writeSelfTest(db: Db, courseId: string, s: StoredSelfTest): void {
  setMeta(db, sheetKey('selftest', courseId), JSON.stringify(s))
}

export function readOnePage(db: Db, courseId: string): StoredOnePage | null {
  const s = readJson<StoredOnePage>(db, sheetKey('onepage', courseId))
  return s && s.v === 1 && Array.isArray(s.items) ? s : null
}

export function writeOnePage(db: Db, courseId: string, s: StoredOnePage): void {
  setMeta(db, sheetKey('onepage', courseId), JSON.stringify(s))
}

export function readMarks(db: Db, courseId: string): Record<string, sheets.StoredMark> {
  const m = readJson<Record<string, sheets.StoredMark>>(db, sheetKey('marks', courseId))
  if (!m || typeof m !== 'object') return {}
  const out: Record<string, sheets.StoredMark> = {}
  for (const [k, v] of Object.entries(m)) if (v && sheets.isSelfMark(v.mark) && typeof v.at === 'string' && typeof v.day === 'string') out[k] = v
  return out
}

export function writeMarks(db: Db, courseId: string, m: Record<string, sheets.StoredMark>): void {
  setMeta(db, sheetKey('marks', courseId), JSON.stringify(m))
}

export function readForm(db: Db, courseId: string): sheets.ExamForm | null {
  const v = getMeta(db, sheetKey('form', courseId))
  return sheets.isExamForm(v) ? v : null
}

export function writeForm(db: Db, courseId: string, form: sheets.ExamForm): void {
  setMeta(db, sheetKey('form', courseId), form)
}

/** 删掉一门课的自测单、一页纸、自评记录和考试形式（按前缀比较，不用 LIKE） */
export function deleteCourseSheets(db: Db, courseId: string): void {
  for (const kind of ['selftest', 'onepage', 'marks', 'form'] as SheetKind[]) {
    const k = sheetKey(kind, courseId)
    run(db, 'DELETE FROM meta WHERE key = ?', k)
  }
}

/** 课程已经删掉、但 meta 里还留着的自测单和一页纸（删除课程的路由不知道它们）：删掉，返回删了几条 */
export function pruneOrphanSheets(db: Db): number {
  const rows = all<{ key: string }>(db, 'SELECT key FROM meta WHERE substr(key, 1, ?) = ?', SHEET_META_PREFIX.length, SHEET_META_PREFIX)
  if (!rows.length) return 0
  const live = new Set(all<{ id: string }>(db, 'SELECT id FROM courses').map((r) => r.id))
  let n = 0
  for (const { key } of rows) {
    const rest = key.slice(SHEET_META_PREFIX.length)
    const i = rest.indexOf(':')
    const courseId = i >= 0 ? rest.slice(i + 1) : ''
    if (courseId && live.has(courseId)) continue
    run(db, 'DELETE FROM meta WHERE key = ?', key)
    n++
  }
  return n
}
