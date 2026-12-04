import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { type Db, MIGRATIONS, migrate, schemaVersion, tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { SIGNING_KEY } from '../offline/seal.ts'
import { getMeta, setMeta } from '../repo.ts'
import { PlanQuery } from '../schemas.ts'
import { type Header, invalid, newer, writeArchive } from './archive.ts'
import { studyPreferences } from './preferences.ts'

const PREFS = 'backup_study_preferences'

export function restoredPreferences(db: Db) {
  const raw = getMeta(db, PREFS)
  if (raw && Buffer.byteLength(raw) > 1024 * 1024) throw invalid()
  return studyPreferences(raw ? JSON.parse(raw) : {})
}
// 离线成绩随课程验签，课堂也沿用学生上次排计划的时间和取舍。
const allowedMeta = `key IN ('llm_budget_yuan', '${SIGNING_KEY}', 'lessonPlanTime') OR key GLOB 'lessonPlanDrops:*'
  OR key GLOB 'analysis:*' OR key GLOB 'syllabus-sources:*' OR key GLOB 'source-type-pending:*'
  OR key GLOB 'solution:*' OR key GLOB 'sheets:*' OR key GLOB 'sample_replay:*'`

function removeLocalSettings(db: Db) {
  db.exec(`DELETE FROM meta WHERE NOT (${allowedMeta}); DELETE FROM login_codes; DELETE FROM bili_cache`)
}

function courseCount(db: Db) {
  return Number(db.prepare('SELECT count(*) AS n FROM courses').get()!.n)
}

/** 用独立读连接取一致快照，包括 WAL 中已提交的作答。凭证和删除过的数据页都不进成品。 */
export function makeBackup(db: Db, dataDir: string, work: string, createdAt: string, preferences: Record<string, string>) {
  const snapshot = join(work, 'snapshot.db')
  const reader = new DatabaseSync(db.location()!, { readOnly: true, timeout: 5000 })
  try { reader.prepare('VACUUM INTO ?').run(snapshot) }
  finally { reader.close() }
  const copy = new DatabaseSync(snapshot)
  let info
  try {
    copy.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON')
    tx(copy, () => {
      removeLocalSettings(copy)
      setMeta(copy, PREFS, JSON.stringify(studyPreferences(preferences)))
    })
    copy.exec('VACUUM')
    info = { createdAt, courseCount: courseCount(copy), migration: schemaVersion(copy) }
  } finally { copy.close() }
  const path = join(work, 'copy.inklamp-backup')
  const header = writeArchive(path, snapshot, dataDir, info)
  return { path, header }
}

function schema(db: Db) {
  const from = "FROM sqlite_schema WHERE name NOT IN ('sqlite_stat1','sqlite_stat4')"
  // 先在库内计算长度，不把陌生库里任意数量的建表语句一次读进内存。
  const size = db.prepare(`SELECT count(*) AS n, sum(length(CAST(sql AS BLOB)) + length(name) + length(tbl_name)) AS bytes ${from}`).get()!
  if (Number(size.n) > 1024 || Number(size.bytes) > 1024 * 1024) throw invalid()
  return JSON.stringify(db.prepare(`SELECT type, name, tbl_name, sql ${from} ORDER BY type, name`).all())
}
const schemas = new Map<number, string>()
function expectedSchema(version: number) {
  if (!schemas.has(version)) {
    const reference = new DatabaseSync(':memory:')
    try {
      for (const migration of MIGRATIONS.slice(0, version)) reference.exec(migration)
      schemas.set(version, schema(reference))
    } finally { reference.close() }
  }
  return schemas.get(version)
}

/** 在运行任何迁移或读业务表之前，先按发行版的迁移清单核对表、索引及其定义。 */
export function prepareSnapshot(dir: string, header: Header) {
  const db = new DatabaseSync(join(dir, 'app.db'), { allowExtension: false })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON')
    const version = schemaVersion(db)
    if (version > MIGRATIONS.length) throw newer()
    if (version !== header.migration || schema(db) !== expectedSchema(version)) throw invalid()
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get() || courseCount(db) !== header.courseCount) throw invalid()
    migrate(db)
    const preferences = restoredPreferences(db)
    // 也清理导入方的快照，不能相信文件自称已经去掉了设备设置。
    removeLocalSettings(db)
    setMeta(db, PREFS, JSON.stringify(preferences))
    // 0.1.0 仅把浏览器里的时间偏好写入备份。恢复后直接进课堂也应沿用当时的作息。
    if (!getMeta(db, 'lessonPlanTime')) {
      const times = { budgetMin: preferences['ecw.plan.budgetMin'], startTime: preferences['ecw.plan.startTime'], bedtime: preferences['ecw.plan.bedtime'] }
      if (Object.values(times).some(value => value !== undefined)) {
        const plan = PlanQuery.safeParse(times)
        if (plan.success) setMeta(db, 'lessonPlanTime', JSON.stringify(plan.data))
      }
    }
    if (schema(db) !== expectedSchema(MIGRATIONS.length)) throw invalid()
    return preferences
  } catch (error) {
    if (error instanceof ApiError) throw error
    if ((Number((error as { errcode?: number }).errcode) & 255) === 13) throw error
    throw invalid()
  } finally { db.close() }
}

/** 复用正在服务的数据库连接。在主库的一笔事务内复制全部表，包括照片及自增序号。 */
export function replaceTables(db: Db) {
  const rows = db.prepare("SELECT name FROM incoming.sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY rowid").all()
  const tables = rows.map(row => {
    if (typeof row.name !== 'string' || !/^[a-z_][a-z_0-9]*$/i.test(row.name)) throw invalid()
    return '"' + row.name + '"'
  })
  db.exec('PRAGMA defer_foreign_keys=ON')
  for (const table of tables.toReversed()) db.exec(`DELETE FROM main.${table}`)
  for (const table of tables) db.exec(`INSERT INTO main.${table} SELECT * FROM incoming.${table}`)
  db.exec('DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM incoming.sqlite_sequence')
}
