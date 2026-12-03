import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppContext } from '../context.ts'
import { tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { LOGIN_BASE_META } from '../login.ts'
import type { BudgetStatus } from '../budget.ts'
import { configureModelKey, modelKeySource, modelKeyService, modelKeyStore } from '../model-key.ts'
import { getMeta, setMeta, totalLlmCost } from '../repo.ts'
import { newToken } from '../security.ts'
import { checkDirectory, ROOTS } from './archive.ts'
import { makeBackup, replaceTables } from './database.ts'

export const LOGIN_EPOCH = 'backup_login_epoch'
export const RESTORE_ID = 'backup_restore_id'
const JOURNAL = '.inklamp-restore'
const REMOVE = { recursive: true, force: true }
const backupName = /^before-restore-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-[0-9a-f-]{36}\.inklamp-backup$/

export function newWork(dataDir: string) {
  const tmp = join(dataDir, 'tmp')
  if (!checkDirectory(tmp)) mkdirSync(tmp, { mode: 0o700 })
  return mkdtempSync(join(tmp, `inklamp-backup-${process.pid}-`))
}

export function removeWork(dir: string) {
  // 已提交的恢复不因临时文件暂被占用而报失败。下次启动还会回收所属进程留下的目录。
  try { rmSync(dir, { ...REMOVE, maxRetries: 2, retryDelay: 40 }) } catch { /* 留待下次清理 */ }
}

export function cleanInterruptedWork(dataDir: string) {
  const tmp = join(dataDir, 'tmp')
  let entries
  try {
    if (!checkDirectory(tmp)) return
    entries = readdirSync(tmp, { withFileTypes: true })
  } catch { return }
  for (const entry of entries) {
    const match = /^inklamp-backup-(\d+)-[a-zA-Z0-9]{6}$/.exec(entry.name)
    if (!entry.isDirectory() || !match) continue
    // 只回收本模块创建且所属进程已退出的临时目录。信号 0 只检查进程是否存在。
    try { process.kill(Number(match[1]), 0) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') removeWork(join(tmp, entry.name))
    }
  }
}

function retainFive(dir: string, latest: string) {
  const previous = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && backupName.test(entry.name) && entry.name !== latest)
    .map(entry => ({ name: entry.name, time: statSync(join(dir, entry.name)).mtimeMs }))
    .sort((a, b) => b.time - a.time || b.name.localeCompare(a.name))
  for (const entry of previous.slice(4)) rmSync(join(dir, entry.name))
}

function backUpCurrent(ctx: AppContext, work: string, preferences: Record<string, string>) {
  const dataDir = ctx.config.dataDir
  const dir = join(dataDir, 'backups')
  if (!checkDirectory(dir)) mkdirSync(dir, { mode: 0o700 })
  const createdAt = ctx.now().toISOString()
  const { path } = makeBackup(ctx.db, dataDir, work, createdAt, preferences)
  const name = `before-restore-${createdAt.replaceAll(':', '-')}-${randomUUID()}.inklamp-backup`
  renameSync(path, join(dir, name))
  retainFive(dir, name)
}

interface Intent { id: string; present: boolean[] }

/** 进程在目录改名和数据库提交之间退出时，用事务里的标记决定保留哪份原件。可重复执行。 */
function settleJournal(ctx: AppContext) {
  const dataDir = ctx.config.dataDir
  const journal = join(dataDir, JOURNAL)
  if (!checkDirectory(journal)) return
  const intent: Intent = JSON.parse(readFileSync(join(journal, 'intent'), 'utf8'))
  if (typeof intent.id !== 'string' || !Array.isArray(intent.present) || intent.present.length !== ROOTS.length ||
      !intent.present.every(value => typeof value === 'boolean')) throw new Error('未能读取上次恢复的记录')
  if (getMeta(ctx.db, RESTORE_ID) !== intent.id) {
    ROOTS.forEach((root, i) => {
      const saved = join(journal, String(i))
      const live = join(dataDir, root)
      if (existsSync(saved)) {
        rmSync(live, REMOVE)
        renameSync(saved, live)
      } else if (!intent.present[i]) rmSync(live, REMOVE)
    })
  }
  // 先整体移出。即使清旧文件时中断，下次启动也不会拿半份旧目录做回滚。
  const done = newWork(dataDir)
  renameSync(journal, join(done, 'settled'))
  removeWork(done)
}

export function recoverRestore(ctx: AppContext) {
  if (existsSync(join(ctx.config.dataDir, JOURNAL))) tx(ctx.db, () => settleJournal(ctx))
}

/** 学习记录里的累计花费和上限可能变化。重建额度时沿用本机连接。 */
function refreshBudget(ctx: AppContext, spent: number, previous?: BudgetStatus) {
  if (!previous) return false
  const service = modelKeyService(ctx)
  const next = service.budget()
  if (spent === totalLlmCost(ctx.db) && next.budgetYuan === previous.budgetYuan && next.source === previous.source) return false
  const current = service.status()
  const local = modelKeyStore(ctx.config.dataDir, process.env).status()
  if (current.source !== local.source || ('masked' in current && (!('masked' in local) || current.masked !== local.masked))) return false
  configureModelKey(ctx)
  return true
}

export function restoreSnapshot(ctx: AppContext, incoming: string, preferences: Record<string, string>) {
  const { db, config: { dataDir } } = ctx
  recoverRestore(ctx)
  const work = newWork(dataDir)
  const journal = join(dataDir, JOURNAL)
  const budget = modelKeySource(ctx) === undefined ? undefined : modelKeyService(ctx).budget()
  const spent = totalLlmCost(db)
  let refreshed = false
  let attached = false
  try {
    checkDirectory(join(dataDir, 'cache'))
    db.prepare('ATTACH DATABASE ? AS incoming').run(join(incoming, 'app.db'))
    attached = true
    tx(db, () => {
      // 此处一直持有主库写锁，外部启动器发登录码也无法插在自动备份与提交之间。
      backUpCurrent(ctx, work, preferences)
      const id = randomUUID()
      const present = ROOTS.map(root => checkDirectory(join(dataDir, root)))
      const intent = join(work, 'journal')
      mkdirSync(intent, { mode: 0o700 })
      writeFileSync(join(intent, 'intent'), JSON.stringify({ id, present }), { mode: 0o600 })
      renameSync(intent, journal)
      ROOTS.forEach((root, i) => {
        if (present[i]) renameSync(join(dataDir, root), join(journal, String(i)))
        renameSync(join(incoming, root), join(dataDir, root))
      })
      const base = getMeta(db, LOGIN_BASE_META)
      replaceTables(db)
      // 启动器用本机密钥验证第二次双击「启动」。浏览器还须持有本次恢复后重新登录才签发的凭证。
      setMeta(db, 'session_token', ctx.token)
      if (base) setMeta(db, LOGIN_BASE_META, base)
      setMeta(db, LOGIN_EPOCH, newToken())
      setMeta(db, RESTORE_ID, id)
      ctx.jobs.recoverInterrupted()
      db.prepare("UPDATE clip_searches SET status='failed', error=? WHERE status='running'").run('恢复前的查找已中断，可以重新查找。')
      if (db.prepare('PRAGMA main.foreign_key_check').get()) throw new ApiError(400, '学习记录之间对不上，请选择另一份备份。')
      refreshed = refreshBudget(ctx, spent, budget)
    })
  } catch (error) {
    recoverRestore(ctx)
    if (refreshed) configureModelKey(ctx)
    throw error
  } finally {
    if (attached) db.exec('DETACH DATABASE incoming')
    removeWork(work)
  }
  // 数据已提交。暂时无法清理旧目录时，下次启动仍会完成清理。
  try { recoverRestore(ctx) } catch { /* 保留恢复记录 */ }
}
