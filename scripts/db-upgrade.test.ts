import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { DatabaseUpgradeError, MIGRATIONS, openDb, schemaVersion } from '../server/src/db.ts'
import { tmpDataDir } from '../server/src/test-helpers.ts'

function oldDb(file: string, version: number) {
  const db = new DatabaseSync(file)
  for (const migration of MIGRATIONS.slice(0, version)) db.exec(migration)
  db.exec(`PRAGMA user_version = ${version}`)
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('marker', '升级前数据')
  return db
}

test('升级前备份包含还在 WAL 里的数据，保留最新五份且重复打开当前版本不再备份', (t) => {
  const dir = tmpDataDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const data = join(dir, "中文 路径'备份")
  mkdirSync(data)
  const file = join(data, 'app.db')
  const backups = join(data, 'backups')
  mkdirSync(backups)
  for (let i = 0; i < 7; i++) {
    const path = join(backups, `app-v1-旧-${i}.db`)
    writeFileSync(path, '')
    utimesSync(path, i, i)
  }
  writeFileSync(join(backups, '保留.txt'), '')
  const old = oldDb(file, 1)
  try {
    old.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; UPDATE meta SET value = '已提交的 WAL 数据' WHERE key = 'marker'")
    assert.ok(statSync(`${file}-wal`).size > 0)
    const upgraded = openDb(file)
    assert.equal(schemaVersion(upgraded), MIGRATIONS.length)
    upgraded.close()
  } finally {
    old.close()
  }
  const names = readdirSync(backups)
  assert.equal(names.filter((name) => name.endsWith('.db')).length, 5)
  assert.ok(names.includes('保留.txt'))
  for (let i = 0; i < 7; i++) assert.equal(names.includes(`app-v1-旧-${i}.db`), i >= 3)
  const snapshot = join(backups, names.find((name) => /^app-v1-\d{4}/.test(name))!)
  const saved = new DatabaseSync(snapshot, { readOnly: true })
  try {
    assert.equal(schemaVersion(saved), 1)
    assert.equal(saved.prepare("SELECT value FROM meta WHERE key = 'marker'").get()?.value, '已提交的 WAL 数据')
    if (process.platform !== 'win32') assert.equal(statSync(snapshot).mode & 0o777, 0o600)
  } finally {
    saved.close()
  }
  openDb(file).close()
  assert.deepEqual(readdirSync(backups), names)
})

test('后续迁移失败时全部回滚，旧库未写入并显示备份位置', (t) => {
  const dir = tmpDataDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'app.db')
  const backups = join(dir, 'backups')
  const old = oldDb(file, 1)
  // 第二条能执行，第三条重复加列失败。
  old.exec('ALTER TABLE attempts ADD COLUMN input TEXT')
  old.close()
  const before = readFileSync(file)
  assert.throws(() => openDb(file), (error) => error instanceof DatabaseUpgradeError && error.message.includes(backups))
  assert.deepEqual(readFileSync(file), before)
  const after = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(schemaVersion(after), 1)
    assert.equal(after.prepare("SELECT name FROM sqlite_schema WHERE name = 'login_codes'").get(), undefined)
    assert.equal(after.prepare("SELECT value FROM meta WHERE key = 'marker'").get()?.value, '升级前数据')
  } finally {
    after.close()
  }
  assert.equal(readdirSync(backups).length, 1)
})

test('无法创建备份时中止升级', (t) => {
  const dir = tmpDataDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'app.db')
  oldDb(file, 1).close()
  writeFileSync(join(dir, 'backups'), '')
  const before = readFileSync(file)
  assert.throws(() => openDb(file), /升级前无法备份数据/)
  assert.deepEqual(readFileSync(file), before)
})

test('空库不备份，新版数据库拒绝打开且不写入', (t) => {
  const dir = tmpDataDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'app.db')
  const db = openDb(file)
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`)
  db.close()
  const before = readFileSync(file)
  assert.throws(() => openDb(file), /用新版 Inklamp 打开过/)
  assert.deepEqual(readFileSync(file), before)
  assert.equal(existsSync(join(dir, 'backups')), false)
})
