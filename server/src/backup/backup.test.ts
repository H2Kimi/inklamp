import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import { PACKAGE_VERSION } from '../../../packaging/product.ts'
import { setLoginCookie, getLoginSessdata } from '../bili/cookie.ts'
import { MIGRATIONS, schemaVersion } from '../db.ts'
import { issueLoginCode } from '../login.ts'
import { configureModelKey } from '../model-key.ts'
import { getMeta, setMeta } from '../repo.ts'
import { type TestClient, analyzedCourse, setup } from '../test-helpers.ts'
import { type Header, MAX_BYTES, MAX_ENTRIES } from './archive.ts'
import { LOGIN_EPOCH, recoverRestore } from './restore.ts'

const magic = Buffer.from('Inklamp Backup\n')
const at = new Date('2026-12-02T03:04:05.000Z')
function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'inklamp-backup-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function app(t: TestContext) {
  const s = await setup({ now: () => at })
  t.after(s.cleanup)
  return s
}
function inspect(c: TestClient, bytes: Buffer, headers: Record<string, string> = {}) {
  return c.req('POST', '/api/backup/inspect', { body: new Uint8Array(bytes), headers: { 'content-type': 'application/octet-stream', ...headers } })
}
async function preview(c: TestClient, bytes: Buffer) {
  const r = await inspect(c, bytes)
  const result = await r.json()
  assert.equal(r.status, 200, result.error)
  return result
}
async function exportFile(c: TestClient, preferences = {}) {
  const r = await c.post('/api/backup/export', { preferences })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-disposition')!, /\.inklamp-backup"/)
  return Buffer.from(await r.arrayBuffer())
}
function confirm(c: TestClient, id: string) {
  return c.post('/api/backup/restore', { id, confirm: true })
}
async function login(c: TestClient) {
  const { db, now } = c.handle.ctx
  const { code } = issueLoginCode(db, now())
  const r = await c.get('/login?code=' + code, { noCookie: true })
  assert.equal(r.status, 302)
  c.cookie = r.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
}
function parts(bytes: Buffer) {
  const start = magic.length + 4
  const end = start + bytes.readUInt32BE(magic.length)
  return { header: JSON.parse(bytes.subarray(start, end).toString()) as Header, payload: bytes.subarray(end) }
}
function encode(header: Header, payload: Buffer = Buffer.alloc(0), sign = true) {
  const checksum = sign ? createHash('sha256').update(JSON.stringify({ ...header, checksum: '' })).update(payload).digest('hex') : header.checksum
  const json = Buffer.from(JSON.stringify({ ...header, checksum }))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(json.length)
  return Buffer.concat([magic, length, json, payload])
}
function older(t: TestContext, version = 1) {
  const path = join(temporary(t), 'old.db')
  const db = new DatabaseSync(path)
  try {
    for (const migration of MIGRATIONS.slice(0, Math.min(version, MIGRATIONS.length))) db.exec(migration)
    db.exec(`PRAGMA user_version=${version}`)
    db.prepare("INSERT INTO courses (id,name,base,created_at,updated_at) VALUES ('old','以前的课程','zero',?,?)").run(at.toISOString(), at.toISOString())
  } finally { db.close() }
  const bytes = readFileSync(path)
  const header: Header = { version: 1, appVersion: PACKAGE_VERSION, migration: version, courseCount: 1,
    createdAt: at.toISOString(), entries: [{ path: 'app.db', size: bytes.length }], checksum: '' }
  return encode(header, bytes)
}

test('一致快照换到新目录，作答、错题、记忆、模拟卷、原件、两类照片及学习设置均能继续读取', async t => {
  const s = await app(t)
  const d = await app(t)
  const { db } = s.handle.ctx
  db.exec('PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)')
  const { course } = await analyzedCourse(s.client)
  const base = '/api/courses/' + course.id
  const points = (await s.client.json('GET', base + '/points', 200)).points
  const point = points.find((p: { name: string }) => p.name === '矩阵方程')
  const questionId = point.questions[0].id
  await s.client.json('POST', base + '/attempts', 201, { json: { questionId, correct: false, confidence: 'maybe', seconds: 63, input: '我的计算过程' } })
  await s.client.json('POST', base + '/memory', 201, { json: { kind: 'note', text: '换电脑后继续复习这一题' } })
  const { mock } = await s.client.json('POST', base + '/mocks', 201, { json: { length: 'quick' } })
  const jpeg = Uint8Array.from([255, 216, 255, 192, 0, 11, 8, 0, 32, 0, 16, 1, 1, 17, 7, 255, 217])
  const gradeForm = new FormData()
  gradeForm.set('image', new Blob([jpeg], { type: 'image/jpeg' }), '作答.jpg')
  gradeForm.set('questionId', questionId)
  gradeForm.set('pointId', point.id)
  const { grade } = await s.client.json('POST', base + '/photo-grades', 201, { form: gradeForm })
  const photos = new FormData()
  for (const field of ['file', 'image']) photos.set(field, new Blob([jpeg], { type: 'image/jpeg' }), '资料.jpg')
  const { sources } = await s.client.json('POST', base + '/sources/photos', 201, { form: photos })
  const image = base + '/sources/' + sources[0].id + '/vision/'
  const routes = [base + '/memory', base + '/mastery', '/api/mistakes', '/api/mocks/' + mock.id]
  const expected = await Promise.all(routes.map(path => s.client.json('GET', path, 200)))
  assert.equal(expected[2].items.length, 1)
  const cache = 'cache/llm/结果.json'
  mkdirSync(join(s.dataDir, 'cache/llm'), { recursive: true })
  writeFileSync(join(s.dataDir, cache), '已经生成的讲解')
  assert.ok(statSync(join(s.dataDir, 'app.db-wal')).size > 0)
  const bytes = await exportFile(s.client, { 'ecw.plan.budgetMin': '75', unrelated: '只在浏览器' })
  assert.equal(bytes.includes(Buffer.from('只在浏览器')), false)
  const p = await preview(d.client, bytes)
  assert.equal(p.courseCount, 1)
  assert.equal(p.createdAt, at.toISOString())
  assert.equal(p.migration, MIGRATIONS.length)
  assert.equal(p.appVersion, PACKAGE_VERSION)
  assert.match(p.checksum, /^[a-f0-9]{64}$/)
  assert.equal((await d.client.json('GET', '/api/courses', 200)).courses.length, 0)
  const restored = await confirm(d.client, p.id)
  assert.equal(restored.status, 200)
  assert.deepEqual((await restored.json()).preferences, { 'ecw.plan.budgetMin': '75' })
  await login(d.client)
  const courses = (await d.client.json('GET', '/api/courses', 200)).courses
  assert.equal(courses[0].id, course.id)
  assert.deepEqual(await Promise.all(routes.map(path => d.client.json('GET', path, 200))), expected)
  assert.equal(d.handle.ctx.db.prepare('SELECT input FROM attempts').get()!.input, '我的计算过程')
  for (const path of [base + '/photo-grades/' + grade.id + '/images/0', image + 'images/1', image + 'original?page=1']) {
    const r = await d.client.get(path)
    assert.equal(r.status, 200)
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), jpeg)
  }
  assert.equal(readFileSync(join(d.dataDir, cache), 'utf8'), '已经生成的讲解')
})

test('导出和恢复前留存都清除凭证，保留目标机密钥并作废两边的登录码、全部旧浏览器会话', async t => {
  const s = await app(t)
  const d = await app(t)
  const markers: string[] = []
  for (const x of [s, d]) {
    const { db, token } = x.handle.ctx
    const key = randomUUID()
    writeFileSync(join(x.dataDir, 'secrets.json'), JSON.stringify({ deepseekApiKey: key }))
    const bili = randomUUID()
    setLoginCookie(db, bili)
    const unknown = randomUUID()
    setMeta(db, 'future_account_password', unknown)
    const { code } = issueLoginCode(db, at)
    const hash = createHash('sha256').update(code).digest('hex')
    markers.push(key, bili, token, code, hash, unknown)
  }
  const localKey = readFileSync(join(d.dataDir, 'secrets.json'))
  const beforeStatus = configureModelKey(d.handle.ctx).status()
  const before = d.client.cookie
  const bytes = await exportFile(s.client)
  const { id } = await preview(d.client, bytes)
  assert.equal((await confirm(d.client, id)).status, 200)
  const auto = readdirSync(join(d.dataDir, 'backups')).find(n => n.endsWith('.inklamp-backup'))!
  const saved = readFileSync(join(d.dataDir, 'backups', auto))
  for (const file of [bytes, saved]) {
    for (const m of markers) assert.equal(file.includes(Buffer.from(m)), false, '文件中出现测试凭证')
  }
  assert.deepEqual(readFileSync(join(d.dataDir, 'secrets.json')), localKey)
  await login(d.client)
  assert.deepEqual(await d.client.json('GET', '/api/llm/key', 200), beforeStatus)
  d.client.cookie = before
  assert.equal(getLoginSessdata(d.handle.ctx.db), null)
  assert.equal(getMeta(d.handle.ctx.db, 'future_account_password'), undefined)
  assert.equal((await d.client.get('/api/courses')).status, 401)
  assert.equal((await d.client.get('/api/courses', { headers: { cookie: s.client.cookie } })).status, 401)
  for (const code of [markers[3], markers[9]]) assert.equal((await d.client.get('/login?code=' + code, { noCookie: true })).status, 401)
  await login(d.client)
  assert.equal((await d.client.get('/api/courses')).status, 200)
  const reopened = await setup({ dataDir: d.dataDir })
  t.after(reopened.cleanup)
  reopened.client.cookie = before
  assert.equal((await reopened.client.get('/api/health')).status, 401)
  await login(reopened.client)
  assert.equal((await reopened.client.get('/api/health')).status, 200)
})

test('旧库在临时目录应用迁移，恢复可继续使用新版功能', async t => {
  const d = await app(t)
  const p = await preview(d.client, older(t))
  assert.equal(p.migration, 1)
  assert.equal((await confirm(d.client, p.id)).status, 200)
  assert.equal(schemaVersion(d.handle.ctx.db), MIGRATIONS.length)
  await login(d.client)
  assert.equal((await d.client.json('GET', '/api/courses', 200)).courses[0].id, 'old')
  await d.client.json('POST', '/api/courses/old/memory', 201, { json: { kind: 'note', text: '升级后补的笔记' } })
})

test('新格式、新迁移和伪报版本的数据库在预览时说明要更新', async t => {
  const d = await app(t)
  const { header, payload } = parts(older(t, MIGRATIONS.length + 1))
  for (const h of [header, { ...header, version: 2 }, { ...header, migration: MIGRATIONS.length }]) {
    const r = await inspect(d.client, encode(h, payload))
    assert.equal(r.status, 409)
    assert.match((await r.json()).error, /更新/)
  }
  assert.equal(existsSync(join(d.dataDir, 'backups')), false)
})

test('拒绝截断、尾随数据、损坏校验、改过的时间、课程数不符和不可读数据库', async t => {
  const d = await app(t)
  const bytes = older(t)
  const { header, payload } = parts(bytes)
  const broken = Buffer.from(bytes)
  broken[broken.length - 1] ^= 1
  for (const file of [bytes.subarray(0, 6), bytes.subarray(0, bytes.length - 1), Buffer.concat([bytes, Buffer.from('多余')]), broken,
    encode({ ...header, createdAt: '2025-01-01T00:00:00.000Z' }, payload, false), encode({ ...header, courseCount: 0 }, payload),
    encode(header, Buffer.alloc(payload.length))]) {
    assert.equal((await inspect(d.client, file)).status, 400)
  }
  assert.equal(d.handle.ctx.db.prepare('SELECT COUNT(*) AS n FROM courses').get()!.n, 0)
  assert.deepEqual(readdirSync(join(d.dataDir, 'tmp')), [])
})

test('拒绝跨目录、设备名、凭证路径和大小写重名文件', async t => {
  const d = await app(t)
  const { header, payload } = parts(older(t))
  for (const path of ['files/../secrets.json', '../app.db', '/app.db', 'C:/a', 'files/a\\b', 'files/aux.txt', 'files/b:stream', 'secrets.json', 'backups/x.db', 'files/./a', 'files/A']) {
    const entries = [...header.entries, { path: 'files/a', size: 0 }, { path, size: 0 }]
    assert.equal((await inspect(d.client, encode({ ...header, entries }, payload))).status, 400)
  }
  assert.deepEqual(readdirSync(join(d.dataDir, 'files')), [])
})

test('文件上限、无长度上传、条目上限和压缩输入均在写入大文件之前被拦下', async t => {
  const d = await app(t)
  const { header } = parts(older(t))
  assert.equal((await inspect(d.client, Buffer.alloc(0), { 'content-length': String(MAX_BYTES + 1) })).status, 413)
  const large = encode({ ...header, entries: [{ path: 'app.db', size: MAX_BYTES }] })
  assert.equal((await inspect(d.client, large)).status, 413)
  const crowded = encode({ ...header, entries: Array.from({ length: MAX_ENTRIES + 1 }, () => ({ path: 'a', size: 0 })) })
  assert.equal((await inspect(d.client, crowded)).status, 413)
  const compressed = gzipSync(Buffer.alloc(64 * 1024))
  assert.equal((await inspect(d.client, compressed)).status, 400)
  assert.equal((await inspect(d.client, compressed, { 'content-encoding': 'gzip' })).status, 400)
  const prefix = Buffer.alloc(magic.length + 4)
  magic.copy(prefix)
  prefix.writeUInt32BE(0xffffffff, magic.length)
  assert.equal((await inspect(d.client, prefix)).status, 400)
})

test('预览可取消，确认绑定所选文件，接口沿用本机登录和来源校验', async t => {
  const d = await app(t)
  const bytes = older(t)
  assert.equal((await d.client.post('/api/backup/export', {}, { noCookie: true })).status, 401)
  assert.equal((await d.client.post('/api/backup/restore', {}, { origin: 'http://example.invalid' })).status, 403)
  const first = await preview(d.client, bytes)
  const second = await preview(d.client, bytes)
  assert.equal((await confirm(d.client, first.id)).status, 409)
  assert.equal((await d.client.post('/api/backup/restore', { id: second.id })).status, 400)
  assert.equal((await d.client.del('/api/backup/preview/' + second.id)).status, 200)
  assert.equal((await confirm(d.client, second.id)).status, 409)
  assert.deepEqual(readdirSync(join(d.dataDir, 'tmp')), [])
})

test('自动备份写不成功时保留原库和原件；换目录后写库失败也一起回滚', async t => {
  const d = await app(t)
  const { db } = d.handle.ctx
  const c = await d.client.createCourse()
  const bytes = older(t)
  const original = join(d.dataDir, 'files', '原件.txt')
  writeFileSync(original, '换目录前的原件')
  mkdirSync(join(d.dataDir, 'cache/llm'), { recursive: true })
  const cache = join(d.dataDir, 'cache/llm', '讲解.json')
  writeFileSync(cache, '换目录前的讲解')
  const backups = join(d.dataDir, 'backups')
  writeFileSync(backups, '占用自动备份位置')
  for (const late of [false, true]) {
    if (late) {
      rmSync(backups)
      db.exec("CREATE TEMP TRIGGER stop_restore BEFORE INSERT ON main.courses BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END")
    }
    const { id } = await preview(d.client, bytes)
    assert.ok((await confirm(d.client, id)).status >= 400)
    assert.equal((await d.client.json('GET', '/api/courses', 200)).courses[0].id, c.id)
    assert.equal(readFileSync(original, 'utf8'), '换目录前的原件')
    assert.equal(readFileSync(cache, 'utf8'), '换目录前的讲解')
    assert.equal(getMeta(db, LOGIN_EPOCH), undefined)
    assert.equal(existsSync(join(d.dataDir, '.inklamp-restore')), false)
  }
  assert.equal(readdirSync(backups).filter(n => n.endsWith('.inklamp-backup')).length, 1)
})

test('恢复前备份可还原被替换的数据，只轮换最近五份，升级备份独立保留', async t => {
  const d = await app(t)
  const previous = await d.client.createCourse()
  writeFileSync(join(d.dataDir, 'files', '学习笔记.txt'), '上次的记录')
  const bytes = older(t)
  const dir = join(d.dataDir, 'backups')
  mkdirSync(dir)
  writeFileSync(join(dir, 'app-v1-old.db'), '已有迁移备份')
  for (let i = 0; i < 7; i++) {
    const { id } = await preview(d.client, bytes)
    assert.equal((await confirm(d.client, id)).status, 200)
    await login(d.client)
    if (i === 0) {
      const file = readdirSync(dir).find(n => n.endsWith('.inklamp-backup'))!
      const pre = await preview(d.client, readFileSync(join(dir, file)))
      assert.equal((await confirm(d.client, pre.id)).status, 200)
      await login(d.client)
      assert.equal((await d.client.json('GET', '/api/courses', 200)).courses[0].id, previous.id)
      assert.equal(readFileSync(join(d.dataDir, 'files', '学习笔记.txt'), 'utf8'), '上次的记录')
    }
  }
  assert.equal(readdirSync(dir).filter(n => n.endsWith('.inklamp-backup')).length, 5)
  assert.ok(existsSync(join(dir, 'app-v1-old.db')))
})

test('进程在数据库提交前后中断，下次打开按提交标记恢复对应的原件', async t => {
  for (const committed of [false, true]) {
    const d = await app(t)
    const root = join(d.dataDir, 'files')
    const journal = join(d.dataDir, '.inklamp-restore')
    mkdirSync(journal)
    const id = randomUUID()
    writeFileSync(join(journal, 'intent'), JSON.stringify({ id, present: [true, false] }))
    writeFileSync(join(root, '笔记'), '旧')
    renameSync(root, join(journal, '0'))
    mkdirSync(root)
    writeFileSync(join(root, '笔记'), '新')
    if (committed) setMeta(d.handle.ctx.db, 'backup_restore_id', id)
    recoverRestore(d.handle.ctx)
    recoverRestore(d.handle.ctx)
    assert.equal(readFileSync(join(root, '笔记'), 'utf8'), committed ? '新' : '旧')
    assert.equal(existsSync(journal), false)
  }
})

test('文件已经切换时子进程异常退出，重开服务找回原库、旧文件和原会话', async t => {
  const dir = temporary(t)
  const dest = await setup({ dataDir: dir })
  const course = await dest.client.createCourse()
  const cookie = dest.client.cookie
  writeFileSync(join(dir, 'files', '原件'), '需要保留')
  const file = join(temporary(t), '输入.inklamp-backup')
  writeFileSync(file, older(t))
  await dest.cleanup()

  const helpers = new URL('../test-helpers.ts', import.meta.url).href
  const program = `
    import { readFileSync } from 'node:fs'
    import { setup } from ${JSON.stringify(helpers)}
    const s = await setup({ dataDir: process.argv[1] })
    const db = s.handle.ctx.db
    db.function('interrupt_restore', () => process.exit(75))
    db.exec('CREATE TEMP TRIGGER interrupted BEFORE INSERT ON main.courses BEGIN SELECT interrupt_restore(); END')
    const response = await s.client.req('POST', '/api/backup/inspect', {
      body: readFileSync(process.argv[2]), headers: { 'content-type': 'application/octet-stream' },
    })
    const { id } = await response.json()
    await s.client.post('/api/backup/restore', { id, confirm: true })
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', program, dir, file], { timeout: 20_000 })
  assert.equal(child.status, 75)
  assert.ok(existsSync(join(dir, '.inklamp-restore')))
  const reopened = await setup({ dataDir: dir })
  t.after(reopened.cleanup)
  reopened.client.cookie = cookie
  assert.equal((await reopened.client.json('GET', '/api/courses', 200)).courses[0].id, course.id)
  assert.equal(readFileSync(join(dir, 'files', '原件'), 'utf8'), '需要保留')
  assert.deepEqual(readdirSync(join(dir, 'tmp')), [])
})

test('后台作业结算期间保护确认中的恢复，旧请求和重复确认不能写进新库', async t => {
  const d = await app(t)
  const p = await preview(d.client, older(t))
  let entered!: () => void
  let resume!: () => void
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const done = new Promise<void>(resolve => { resume = resolve })
  const idle = d.handle.ctx.jobs.idle.bind(d.handle.ctx.jobs)
  d.handle.ctx.jobs.idle = async () => { entered(); await done; await idle() }
  const restoring = confirm(d.client, p.id)
  await waiting
  try {
    assert.equal((await d.client.post('/api/courses', { name: '迟到的写入', base: 'zero' })).status, 409)
    assert.equal((await confirm(d.client, p.id)).status, 409)
  } finally { resume(); d.handle.ctx.jobs.idle = idle }
  assert.equal((await restoring).status, 200)
  await login(d.client)
  assert.equal((await d.client.json('GET', '/api/courses', 200)).courses.length, 1)
})

test('来自启动设置的模型连接留在目标机，恢复后旧的扫码流程过期', async t => {
  const s = await app(t)
  const target = await app(t)
  const service = configureModelKey(target.handle.ctx, { DEEPSEEK_API_KEY: randomUUID() })
  const before = service.status()
  setMeta(s.handle.ctx.db, 'llm_budget_yuan', '8')
  const p = await preview(target.client, await exportFile(s.client))
  assert.equal((await confirm(target.client, p.id)).status, 200)
  await login(target.client)
  assert.deepEqual(await target.client.json('GET', '/api/llm/key', 200), before)
  assert.deepEqual(await target.client.json('POST', '/api/settings/bili/qr/poll', 200, { json: { id: randomUUID() } }), { status: 'expired' })
})
