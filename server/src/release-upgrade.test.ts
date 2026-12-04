// 每个发行目录各走一遍学生的三种升级入口。期望的行数和学习内容直接读发布版的成品。
import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import JSZip from 'jszip'
import { MIGRATIONS, migrate, openDb, schemaVersion } from './db.ts'
import { unpackArchive } from './backup/archive.ts'
import { issueLoginCode } from './login.ts'
import { getPlan } from './lessons/store.ts'
import { getCourse, getMeta } from './repo.ts'
import { makePack } from './offline/pack.ts'
import { reportParts, selectedProof } from './offline/format.ts'
import { setup, tmpDataDir, type TestClient } from './test-helpers.ts'

const releases = join(import.meta.dirname, '../test-fixtures/releases')
const versions = readdirSync(releases, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
assert.ok(versions.length, '缺少已发布版本的样本')

function temporary(t: TestContext) {
  const dir = tmpDataDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function rowCounts(db: DatabaseSync) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  return Object.fromEntries(tables.map(({ name }) => {
    const identifier = '"' + String(name).replaceAll('"', '""') + '"'
    return [String(name), Number(db.prepare('SELECT count(*) AS n FROM ' + identifier).get()!.n)]
  }))
}

function checkRows(expected: Record<string, number>, db: DatabaseSync) {
  const after = rowCounts(db)
  for (const [table, count] of Object.entries(expected)) {
    assert.ok(after[table] >= count, `旧表 ${table} 原有 ${count} 行，现在 ${after[table]} 行`)
  }
  assert.equal(schemaVersion(db), MIGRATIONS.length)
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
}

function backups(data: string) {
  const dir = join(data, 'backups')
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

function checkSnapshot(old: DatabaseSync, data: string, name: string) {
  const before = new DatabaseSync(join(data, 'backups', name), { readOnly: true })
  try {
    assert.equal(schemaVersion(before), schemaVersion(old))
    assert.deepEqual(rowCounts(before), rowCounts(old))
    assert.equal(before.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
    // 顺序和主键也保留，快照可以取回具体哪一次作答。
    assert.deepEqual(before.prepare('SELECT * FROM attempts ORDER BY id').all(), old.prepare('SELECT * FROM attempts ORDER BY id').all())
  } finally { before.close() }
}

function checkFiles(before: string, after: string) {
  for (const f of readdirSync(before, { withFileTypes: true })) {
    const src = join(before, f.name), dest = join(after, f.name)
    if (f.isDirectory()) checkFiles(src, dest)
    else assert.deepEqual(readFileSync(dest), readFileSync(src), '恢复文件内容：' + f.name)
  }
}

async function studyRecords(old: DatabaseSync, client: TestClient) {
  const get = (path: string) => client.json('GET', path, 200)
  const { courses } = await get('/api/courses')
  const originals = old.prepare('SELECT * FROM courses').all()
  assert.equal(courses.length, originals.length)
  assert.ok(originals.some(c => JSON.parse(String(c.pack_json)).sample))
  assert.ok(originals.some(c => JSON.parse(String(c.pack_json)).publicCourse))
  for (const c of originals) {
    const path = '/api/courses/' + c.id
    const { course } = await get(path)
    assert.ok(courses.some((v: { id: string; name: string }) => v.id === c.id && v.name === c.name))
    assert.deepEqual([course.name, course.examAt, course.base, course.passOnly, course.weight], [c.name, c.exam_at, c.base, !!c.pass_only, c.weight])
    const { points } = await get(path + '/points')
    const { recall } = await get(path + '/afterexam')
    const record = old.prepare("SELECT * FROM exam_recalls WHERE course_id=? AND origin='local' AND status='done'").get(c.id)!
    assert.deepEqual([recall.id, recall.score, recall.notes, recall.status], [record.id, record.score, record.notes, record.status])
    for (const mark of JSON.parse(String(record.marks_json))) {
      assert.equal(recall.marks[mark.pointId], mark.mark)
      const point = points.find((p: { id: string }) => p.id === mark.pointId)
      assert.deepEqual([point.name, point.tier], [mark.name, mark.tier])
    }
    const { attempts } = await get(path + '/attempts?limit=1000')
    for (const a of old.prepare('SELECT * FROM attempts WHERE course_id=?').all(c.id)) {
      const row = attempts.find((v: { id: string }) => v.id === a.id)
      assert.ok(row, '作答历史缺少旧记录')
      assert.deepEqual([row.questionId, row.pointId, row.at, row.correct, row.input ?? null], [a.question_id, a.point_id, a.at, !!a.correct, a.input])
    }
  }

  const { items: mistakes } = await get('/api/mistakes?status=all')
  assert.ok(mistakes.some((m: { status: string }) => m.status === 'fixed'), '缺少做错后复测答对的题')
  assert.ok(mistakes.some((m: { status: string }) => m.status !== 'fixed'), '缺少仍要复测的题')
  for (const a of old.prepare('SELECT * FROM attempts WHERE correct=0').all()) {
    const item = mistakes.find((m: { courseId: string; questionId: string }) => m.courseId === a.course_id && m.questionId === a.question_id)
    assert.ok(item?.attempts.some((v: { at: string; correct: boolean; input?: string }) => v.at === a.at && !v.correct && (v.input ?? null) === a.input))
  }

  const s = old.prepare("SELECT * FROM lesson_sessions WHERE status='finished'").get()!
  const state = JSON.parse(String(s.state_json))
  const { session, turns } = await get('/api/lessons/sessions/' + s.id)
  assert.deepEqual([session.lessonId, session.segment, session.status], [s.lesson_id, s.segment, s.status])
  const passed = Object.values(state.gates).filter(g => (g as { status: string }).status === 'passed').length
  assert.ok(passed > 0 && passed < state.plan.segments.length, '样本应含一节尚未全部过关的课')
  assert.deepEqual([session.progress.answered, session.progress.total], [passed, state.plan.segments.length])
  for (const turn of old.prepare('SELECT seq,role,text FROM lesson_turns WHERE session_id=?').all(s.id)) {
    const read = turns.find((v: { seq: number }) => v.seq === turn.seq)
    assert.deepEqual([read.role, read.text], [turn.role, turn.text])
  }
  const log = old.prepare('SELECT * FROM lesson_log WHERE session_id=?').get(s.id)!
  const { lessonLogs } = await get('/api/courses/' + s.course_id + '/memory')
  assert.equal(lessonLogs.find((v: { id: string }) => v.id === log.id).summary.join('\n'), log.summary)

  const { items: flags } = await get('/api/explanation-flags/export?format=json')
  const f = old.prepare('SELECT * FROM explanation_flags').get()!
  const flag = flags.find((v: { conversationId: string; seq: number }) => v.conversationId === f.conversation_id && v.seq === f.seq)
  assert.deepEqual([flag.courseId, flag.reply, flag.note, flag.promptVersion], [f.course_id, f.reply, f.note, f.prompt_version])
  const mock = old.prepare("SELECT * FROM mock_papers WHERE status='submitted'").get()!
  const exam = await get('/api/mocks/' + mock.id)
  const report = JSON.parse(String(mock.report_json))
  assert.ok(report.score > 0)
  assert.deepEqual([exam.mock.status, exam.report.score, exam.report.total], [mock.status, report.score, report.total])
  for (const it of old.prepare('SELECT * FROM mock_items WHERE mock_id=?').all(mock.id)) {
    const item = exam.items.find((i: { ord: number }) => i.ord === it.ord)
    assert.deepEqual(item.answer, JSON.parse(String(it.answer_json)))
    assert.equal(item.grade.score, JSON.parse(String(it.grade_json)).score)
  }
  const source = old.prepare('SELECT * FROM pages LIMIT 1').get()!
  const material = await get(`/api/courses/${source.course_id}/sources/${source.source_id}`)
  assert.equal(material.pages.find((p: { page: number }) => p.page === source.page).text, source.text)
  const photo = old.prepare('SELECT g.course_id, g.id, g.question_id, g.status, i.ord, i.jpeg FROM photo_grades g JOIN photo_grade_images i ON i.grade_id=g.id').get()!
  const draft = `/api/courses/${photo.course_id}/photo-grades/${photo.id}`
  const { grade } = await get(draft)
  assert.deepEqual([grade.questionId, grade.status], [photo.question_id, photo.status])
  const image = await client.get(draft + '/images/' + photo.ord)
  assert.equal(image.status, 200)
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), photo.jpeg)

  const wanted = old.prepare('SELECT course_id, lesson_id FROM route_wanted').get()!
  const times = JSON.parse(getMeta(old, 'lessonPlanTime')!)
  // 看下一天的安排，深夜生成样本也有完整的学习时段。
  const nextDay = new Date(client.handle.ctx.now().getTime() + 86400000)
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(nextDay)
  const query = new URLSearchParams({ ...times, date })
  const { plan } = await get('/api/plan?' + query)
  assert.deepEqual([plan.date, plan.budgetMin], [date, times.budgetMin])
  const mine = plan.items.filter((i: { courseId: string }) => i.courseId === wanted.course_id)
  const plannedCourse = originals.find(c => c.id === wanted.course_id)!
  assert.ok(mine.some((i: { minutes: number; courseName: string }) => i.minutes > 0 && i.courseName === plannedCourse.name))
  const { syllabus } = await get('/api/courses/' + wanted.course_id + '/syllabus')
  assert.ok(syllabus.chapters.flatMap((ch: { lessons: { id: string }[] }) => ch.lessons).some((l: { id: string }) => l.id === wanted.lesson_id))
  const { route } = await get('/api/courses/' + wanted.course_id + '/route?' + query)
  assert.equal(route.lessons.find((l: { id: string }) => l.id === wanted.lesson_id)?.wanted, true)
}

async function restore(client: TestClient, bytes: Uint8Array<ArrayBuffer>) {
  const preview = await client.json('POST', '/api/backup/inspect', 200, { body: bytes, headers: { 'content-type': 'application/octet-stream' } })
  const result = await client.json('POST', '/api/backup/restore', 200, { json: { id: preview.id, confirm: true } })
  assert.equal(result.ok, true)
  assert.equal((await client.get('/api/courses')).status, 401)
  const { code } = issueLoginCode(client.handle.ctx.db, client.handle.ctx.now())
  const login = await client.get('/login?code=' + code, { noCookie: true })
  assert.equal(login.status, 302)
  client.cookie = login.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  return { preview, result }
}

for (const version of versions) {
  const release = join(releases, version)
  test(`发行版 ${version} 的学习记录`, async t => {
    // 只在副本上开 SQLite 连接；即便将来样本是 WAL 模式，仓库里也不会出现旁文件。
    const baseline = temporary(t)
    cpSync(join(release, 'data'), baseline, { recursive: true })
    const old = new DatabaseSync(join(baseline, 'app.db'), { readOnly: true })
    try {
      const at = old.prepare('SELECT max(at) AS at FROM attempts').get()!.at
      const now = () => new Date(String(at))
      const oldVersion = schemaVersion(old)
      const expected = rowCounts(old)
      assert.ok(oldVersion > 0 && oldVersion <= MIGRATIONS.length)

      await t.test('直接打开旧资料，逐表、逐项核对，重开不再升级', async t => {
        const dataDir = temporary(t)
        cpSync(join(release, 'data'), dataDir, { recursive: true })
        const app = await setup({ dataDir, now, llm: null })
        try {
          checkRows(expected, app.handle.ctx.db)
          await studyRecords(old, app.client)
          checkFiles(join(baseline, 'files'), join(dataDir, 'files'))
        } finally { await app.cleanup() }
        const names = backups(dataDir)
        assert.equal(names.length, Number(oldVersion < MIGRATIONS.length))
        if (names.length) checkSnapshot(old, dataDir, names[0])
        const again = openDb(join(dataDir, 'app.db'))
        try {
          assert.equal(migrate(again), 0)
          checkRows(expected, again)
          assert.deepEqual(backups(dataDir), names)
        } finally { again.close() }
      })

      if (oldVersion === MIGRATIONS.length) await t.test('与当前同版的真实库遇到下一条迁移，先留旧快照且只执行一次', t => {
        const dataDir = temporary(t)
        cpSync(join(release, 'data'), dataDir, { recursive: true })
        // 仅本测试进程加一条非幂等迁移；保留发行库的原始版本号和所有已发布迁移。
        MIGRATIONS.push('CREATE TABLE release_upgrade_probe (value INTEGER)')
        try {
          const file = join(dataDir, 'app.db')
          const db = openDb(file)
          try {
            checkRows(expected, db)
            db.exec('INSERT INTO release_upgrade_probe VALUES (1)')
          } finally { db.close() }
          const names = backups(dataDir)
          assert.equal(names.length, 1)
          checkSnapshot(old, dataDir, names[0])
          const second = openDb(file)
          try {
            assert.equal(second.prepare('SELECT value FROM release_upgrade_probe').get()!.value, 1)
            assert.equal(migrate(second), 0)
            assert.deepEqual(backups(dataDir), names)
          } finally { second.close() }
        } finally { MIGRATIONS.pop() }
      })

      await t.test('预览并恢复旧完整备份，重新登录读回原件、偏好和学习记录', async t => {
        const bytes = readFileSync(join(release, 'full.inklamp-backup'))
        const unpacked = temporary(t)
        const header = await unpackArchive(new Response(bytes).body!, unpacked)
        const originalBackup = new DatabaseSync(join(unpacked, 'app.db'), { readOnly: true })
        const backupRows = rowCounts(originalBackup)
        const app = await setup({ now, llm: null })
        try {
          await app.client.createCourse('恢复前的课程')
          const { preview, result } = await restore(app.client, bytes)
          assert.deepEqual([preview.appVersion, preview.migration, preview.courseCount, preview.checksum],
            [version, oldVersion, expected.courses, header.checksum])
          assert.equal(backups(app.dataDir).filter(n => n.endsWith('.inklamp-backup')).length, 1)
          checkRows(backupRows, app.handle.ctx.db)
          const prefs = JSON.parse(getMeta(originalBackup, 'backup_study_preferences')!)
          assert.ok(prefs['ecw.plan.budgetMin'])
          assert.deepEqual(result.preferences, prefs)
          assert.deepEqual(JSON.parse(getMeta(app.handle.ctx.db, 'lessonPlanTime')!), JSON.parse(getMeta(old, 'lessonPlanTime')!))
          assert.deepEqual((await app.client.json('GET', '/api/backup/preferences', 200)).preferences, prefs)
          // 学习内容以独立保存的原目录为准，能检出旧备份在导出时漏掉某张学习表。
          await studyRecords(old, app.client)
          checkFiles(join(baseline, 'files'), join(app.dataDir, 'files'))
          checkFiles(join(unpacked, 'cache/llm'), join(app.dataDir, 'cache/llm'))
        } finally { originalBackup.close(); await app.cleanup() }
      })

      await t.test('预览并导入旧课程包，题目、考点、分段课表和公开回忆能读，个人进度从零开始', async t => {
        const bytes = readFileSync(join(release, 'course.cpack'))
        const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
        const json = async (name: string) => JSON.parse(await zip.file(name)!.async('string'))
        const rows = async (name: string) => (await zip.file(name)!.async('string')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
        const manifest = await json('manifest.json')
        const points = await rows('points.jsonl'), questions = await rows('questions.jsonl')
        const form = new FormData()
        form.set('file', new Blob([bytes]), '课程.cpack')
        const app = await setup({ now, llm: null })
        try {
          const preview = await app.client.json('POST', '/api/packs/inspect', 200, { form })
          assert.equal(preview.manifest.course.name, manifest.course.name)
          assert.equal(rowCounts(app.handle.ctx.db).courses, 0)
          const { course, counts } = await app.client.json('POST', '/api/packs/import', 201, { form })
          assert.deepEqual(counts, preview.counts)
          assert.deepEqual([course.name, counts.points, counts.questions], [manifest.course.name, points.length, questions.length])
          assert.ok(counts.overrides > 0 && counts.lessons > 0 && counts.plans > 0 && counts.recalls > 0)
          const get = (suffix: string) => app.client.json('GET', '/api/courses/' + course.id + suffix, 200)
          const read = (await get('/questions')).questions
          assert.deepEqual(read.map((q: { id: string; stem: string }) => [q.id, q.stem]).sort(), questions.map(q => [q.id, q.stem]).sort())
          const importedPoints = (await get('/points')).points
          assert.deepEqual(importedPoints.map((p: { id: string; name: string }) => [p.id, p.name]).sort(), points.map(p => [p.id, p.name]).sort())
          for (const op of await rows('overrides.jsonl')) {
            if (op.op === 'set_tier') assert.equal(importedPoints.find((p: { id: string }) => p.id === op.pointId)?.tier, op.tier)
          }
          const syllabus = (await get('/syllabus')).syllabus
          const lessons = (await json('syllabus.json')).chapters.flatMap((c: { lessons: unknown[] }) => c.lessons)
          const lessonContent = (l: { id: string; title: string; pointIds: string[] }) => [l.id, l.title, l.pointIds]
          assert.deepEqual(syllabus.chapters.flatMap((c: { lessons: typeof lessons }) => c.lessons.map(lessonContent)), lessons.map(lessonContent))
          for (const plan of await rows('lesson_plans.jsonl')) {
            assert.deepEqual(getPlan(app.handle.ctx.db, course.id, plan.lessonId)?.segments, plan.segments)
          }
          const marks = (await get('/afterexam')).history
          assert.equal(marks.length, (await rows('recalls.jsonl')).length)
          assert.ok(marks.every((r: { origin: string }) => r.origin === 'pack'))
          assert.deepEqual((await get('/attempts')).attempts, [])
          assert.equal(rowCounts(app.handle.ctx.db).explanation_flags, 0)
        } finally { await app.cleanup() }
      })

      await t.test('从原目录用新版备份再换机，原来签发的离线成绩可回导且保留课堂排程', async t => {
        const dataDir = temporary(t)
        cpSync(join(release, 'data'), dataDir, { recursive: true })
        const source = await setup({ dataDir, now, llm: null })
        const target = await setup({ now, llm: null })
        try {
          const db = source.handle.ctx.db
          const id = String(old.prepare('SELECT course_id FROM attempts WHERE id LIKE \'offline:%\'').get()!.course_id)
          const pack = makePack(source.handle.ctx, getCourse(db, id)!, 'mistakes', new Set())
          const item = pack.items.find(i => i.proofs && !i.spec)!
          const [code] = reportParts(pack, [{ questionId: item.questionId, pointId: item.pointId, at: now().getTime(), seconds: 25,
            correct: true, confidence: 'sure', input: '', seal: selectedProof(item, true, 'sure') }])
          const file = await source.client.post('/api/backup/export', {})
          assert.equal(file.status, 200)
          await restore(target.client, new Uint8Array(await file.arrayBuffer()))
          const time = getMeta(old, 'lessonPlanTime')
          assert.ok(time)
          assert.equal(getMeta(target.handle.ctx.db, 'lessonPlanTime'), time)
          for (const r of old.prepare("SELECT key,value FROM meta WHERE key GLOB 'lessonPlanDrops:*'").all()) {
            assert.equal(getMeta(target.handle.ctx.db, String(r.key)), r.value)
          }
          const submit = () => target.client.json('POST', '/api/courses/' + id + '/offline/import', 200, { json: { code } })
          assert.deepEqual(await submit(), { added: 1, duplicates: 0 })
          assert.deepEqual(await submit(), { added: 0, duplicates: 1 })
        } finally { await source.cleanup(); await target.cleanup() }
      })
    } finally { old.close() }
  })
}
