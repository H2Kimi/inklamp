import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { ingest } from '@exam/core'
import { PAPER_A, PAPER_B, setup } from './test-helpers.ts'
import { MIGRATIONS, openDb, schemaVersion } from './db.ts'
import { ROOT_DIR } from './config.ts'

const ROOT_FIXTURES = join(ROOT_DIR, 'fixtures', 'private')

test('建表迁移：所有表都在，重复打开不重复迁移', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ecw-db-'))
  try {
    const file = join(dir, 'app.db')
    const db = openDb(file)
    assert.equal(schemaVersion(db), MIGRATIONS.length)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of ['meta', 'courses', 'sources', 'pages', 'papers', 'questions', 'points', 'assignments', 'overrides', 'attempts', 'mastery', 'jobs', 'job_steps', 'llm_calls']) {
      assert.ok(tables.includes(t), `缺表 ${t}`)
    }
    db.close()
    const again = openDb(file)
    assert.equal(schemaVersion(again), MIGRATIONS.length)
    again.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('课程：新建、列表、详情、修改、校验、删除', async () => {
  const s = await setup()
  const c = s.client
  try {
    const created = (await c.json('POST', '/api/courses', 201, { json: { name: ' 线性代数 ', examAt: '2027-01-10', base: 'some' } })).course
    assert.equal(created.name, '线性代数')
    assert.equal(created.examAt, '2027-01-10')
    assert.equal(created.base, 'some')
    assert.equal(created.examInfo.form, '闭卷笔试')
    assert.equal(created.examInfo.totalScore, 100)
    assert.deepEqual(created.counts, { sources: 0, papers: 0, questions: 0, points: 0 })

    // 考试日期可以不填：排程按建课后两周
    const noDate = (await c.json('POST', '/api/courses', 201, { json: { name: '高数' } })).course
    assert.equal(noDate.examAt, null)
    assert.equal(noDate.base, 'zero')
    assert.match(noDate.examAtEffective, /^\d{4}-\d{2}-\d{2}$/)

    await c.json('POST', '/api/courses', 400, { json: { name: '' } })
    await c.json('POST', '/api/courses', 400, { json: { name: 'x', base: 'expert' } })
    const bad = await c.json('POST', '/api/courses', 400, { json: { name: 'x', examAt: '明天' } })
    assert.match(bad.error, /YYYY-MM-DD/)

    const list = (await c.json('GET', '/api/courses', 200)).courses
    assert.equal(list.length, 2)

    const patched = (await c.json('PATCH', `/api/courses/${created.id}`, 200, { json: { examAt: null, base: 'reviewed', name: '线代' } })).course
    assert.equal(patched.examAt, null)
    assert.equal(patched.base, 'reviewed')
    assert.equal(patched.name, '线代')
    await c.json('PATCH', `/api/courses/${created.id}`, 400, { json: { weight: 100 } })

    const detail = await c.json('GET', `/api/courses/${created.id}`, 200)
    assert.equal(detail.course.id, created.id)
    assert.equal(detail.latestJob, null)

    await c.json('GET', '/api/courses/nope', 404)
    await c.json('DELETE', `/api/courses/${noDate.id}`, 200)
    await c.json('GET', `/api/courses/${noDate.id}`, 404)
  } finally {
    await s.cleanup()
  }
})

test('上传资料：按 sha256 存原件、解析入库、猜角色、去重、文件名不拼路径', async () => {
  const s = await setup()
  const c = s.client
  try {
    const course = await c.createCourse()
    // 文件名带路径穿越：只当显示名，去掉路径部分
    const res = await c.upload(course.id, [
      { name: '../../2022-2023期末A卷.txt', data: PAPER_A },
      { name: '复习重点.md', data: '# 第一章 行列式\n- 必考：代数余子式\n' },
      { name: '笔记.txt', data: '一些笔记' },
    ])
    assert.equal(res.status, 201)
    const { sources, errors } = await res.json()
    assert.equal(errors.length, 0)
    assert.equal(sources.length, 3)
    const [paper, outline, notes] = sources
    assert.equal(paper.fileName, '2022-2023期末A卷.txt')
    assert.equal(paper.kind, 'txt')
    assert.equal(paper.role, 'past_paper')
    assert.equal(paper.header.term, '2022-2023学年第一学期')
    assert.equal(paper.duplicate, false)
    assert.equal(paper.id, ingest.sha256Hex(new TextEncoder().encode(PAPER_A)))
    assert.equal(outline.role, 'outline')
    assert.equal(outline.kind, 'md')
    assert.equal(outline.header, undefined)
    assert.equal(notes.role, 'notes')

    // 原件按 sha256 存，数据目录外没有多出文件
    const stored = join(s.dataDir, 'files', paper.id.slice(0, 2), paper.id)
    assert.equal(readFileSync(stored, 'utf8'), PAPER_A)
    assert.equal(existsSync(join(s.dataDir, '..', '2022-2023期末A卷.txt')), false)
    assert.deepEqual(readdirSync(join(s.dataDir, 'files')).every((d) => /^[0-9a-f]{2}$/.test(d)), true)

    // 同样内容再传一次：不重复入库
    const dup = await (await c.upload(course.id, [{ name: '另一个名字.txt', data: PAPER_A }])).json()
    assert.equal(dup.sources[0].duplicate, true)
    assert.equal(dup.sources[0].fileName, '2022-2023期末A卷.txt')
    assert.equal((await c.json('GET', `/api/courses/${course.id}/sources`, 200)).sources.length, 3)

    // 同一份文件的两个上传请求并发：只入库一次
    const both = await Promise.all([
      c.upload(course.id, [{ name: 'x1.txt', data: '一、并发\n1. 题' }]),
      c.upload(course.id, [{ name: 'x2.txt', data: '一、并发\n1. 题' }]),
    ])
    assert.deepEqual(both.map((r) => r.status), [201, 201])
    const flags = await Promise.all(both.map(async (r) => (await r.json()).sources[0].duplicate))
    assert.deepEqual(flags.sort(), [false, true])
    assert.equal((await c.json('GET', `/api/courses/${course.id}/sources`, 200)).sources.length, 4)

    // 指定角色
    const slides = await (await c.upload(course.id, [{ name: 'a.txt', data: '第一讲 行列式' }], 'slides')).json()
    assert.equal(slides.sources[0].role, 'slides')

    // 页面和块
    const detail = await c.json('GET', `/api/courses/${course.id}/sources/${paper.id}`, 200)
    assert.equal(detail.pages.length, 1)
    assert.match(detail.pages[0].text, /计算四阶行列式/)
    assert.ok(detail.pages[0].blocks.length > 0)
    assert.ok(detail.pages[0].blocks.every((b: { id: string }) => b.id.startsWith(`${paper.id}:1:`)))

    // 改角色、删资料
    const patched = await c.json('PATCH', `/api/courses/${course.id}/sources/${notes.id}`, 200, { json: { role: 'outline' } })
    assert.equal(patched.source.role, 'outline')
    await c.json('PATCH', `/api/courses/${course.id}/sources/${notes.id}`, 400, { json: { role: 'homework' } })
    await c.json('DELETE', `/api/courses/${course.id}/sources/${notes.id}`, 200)
    await c.json('GET', `/api/courses/${course.id}/sources/${notes.id}`, 404)
    assert.equal(existsSync(join(s.dataDir, 'files', notes.id.slice(0, 2), notes.id)), false)
  } finally {
    await s.cleanup()
  }
})

test('上传参数错误：没有文件、空文件、错误角色、不是 multipart', async () => {
  const s = await setup()
  const c = s.client
  try {
    const course = await c.createCourse()
    const empty = new FormData()
    empty.append('role', 'past_paper')
    assert.equal((await c.req('POST', `/api/courses/${course.id}/sources`, { form: empty })).status, 400)
    const zero = await c.upload(course.id, [{ name: 'a.txt', data: '' }])
    assert.equal(zero.status, 400)
    assert.match((await zero.json()).error, /空文件/)
    assert.equal((await c.upload(course.id, [{ name: 'a.txt', data: 'x' }], 'homework')).status, 400)
    assert.equal((await c.req('POST', `/api/courses/${course.id}/sources`, { json: { a: 1 } })).status, 400)
    assert.equal((await c.upload('nope', [{ name: 'a.txt', data: 'x' }])).status, 404)
    // 不支持的格式不报错，带 warning 入库
    const bin = await (await c.upload(course.id, [{ name: 'a.xyz', data: new Uint8Array([1, 2, 3, 4]) }])).json()
    assert.equal(bin.sources[0].kind, 'unsupported')
    assert.ok(bin.sources[0].warnings.length > 0)
  } finally {
    await s.cleanup()
  }
})

test('真实往年卷 docx：解析出卷头、角色判为往年卷（fixtures 不在时跳过）', async (t) => {
  const dir = join(ROOT_FIXTURES, 'linear-algebra', 'docx')
  if (!existsSync(dir)) return t.skip('没有本地真题 fixtures')
  const s = await setup()
  try {
    const course = await s.client.createCourse()
    const files = readdirSync(dir).filter((f) => f.endsWith('.docx')).map((name) => ({ name, data: new Uint8Array(readFileSync(join(dir, name))) }))
    const { sources } = await (await s.client.upload(course.id, files)).json()
    // 学校名从金标准读，不写进仓库
    const gold = JSON.parse(readFileSync(join(ROOT_FIXTURES, 'linear-algebra', 'papers.json'), 'utf8')) as { papers: { school: string }[] }
    const school = gold.papers[0].school.replace(/考试试卷$/, '')
    assert.equal(sources.length, files.length)
    for (const src of sources) {
      assert.equal(src.kind, 'docx')
      assert.equal(src.role, 'past_paper')
      assert.equal(src.header.school, school)
      assert.equal(src.header.totalScore, 100)
      assert.ok(src.charCount > 500)
    }
  } finally {
    await s.cleanup()
  }
})

test('老格式 .doc：有 LibreOffice 时自动转成 docx 再解析（没有 soffice 时跳过）', async (t) => {
  if (!ingest.findSoffice()) return t.skip('本机没有 LibreOffice')
  const work = mkdtempSync(join(tmpdir(), 'ecw-legacy-'))
  const s = await setup({ convertLegacy: true })
  try {
    // 先造一个最小 docx，再用 LibreOffice 反向转成 .doc
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>一、计算题</w:t></w:r></w:p><w:p><w:r><w:t>1. 计算行列式的值。</w:t></w:r></w:p></w:body></w:document>')
    const docx = join(work, 'paper.docx')
    writeFileSync(docx, await zip.generateAsync({ type: 'uint8array' }))
    const doc = await ingest.convertLegacyOffice(docx, join(work, 'out'), { target: 'doc', timeoutMs: 120_000 })
    if (!doc) return t.skip('LibreOffice 转换失败')
    const course = await s.client.createCourse()
    const { sources } = await (await s.client.upload(course.id, [{ name: '期末试卷.doc', data: new Uint8Array(readFileSync(doc)) }])).json()
    const src = sources[0]
    assert.equal(src.kind, 'docx')
    assert.equal(src.converted, true)
    assert.match(src.warnings[0], /老格式/)
    assert.equal(src.id, ingest.sha256Hex(new Uint8Array(readFileSync(doc))))
    const detail = await s.client.json('GET', `/api/courses/${course.id}/sources/${src.id}`, 200)
    assert.match(detail.pages.map((p: { text: string }) => p.text).join('\n'), /计算行列式/)
    assert.ok(detail.pages[0].blocks.every((b: { id: string }) => b.id.startsWith(`${src.id}:`)))
    // 临时目录清理干净
    assert.deepEqual(readdirSync(join(s.dataDir, 'tmp')), [])
  } finally {
    await s.cleanup()
    rmSync(work, { recursive: true, force: true })
  }
})

test('分析前的报价：只算还没读过的卷，读完以后不用再花钱', async () => {
  const s = await setup()
  const c = s.client
  try {
    const course = await c.createCourse()
    const empty = await c.json('GET', `/api/courses/${course.id}/analyze/quote`, 200)
    assert.deepEqual(empty, { basis: null, papers: 0, materials: 0, exercises: 0, expectedYuan: 0, seconds: 0, needsModel: false })
    await c.upload(course.id, [{ name: '2022-2023期末A卷.txt', data: PAPER_A }], 'past_paper')
    await c.upload(course.id, [{ name: '2023-2024期末A卷.txt', data: PAPER_B }], 'past_paper')
    // 读不了的旧版 .doc 不算一套
    await c.upload(course.id, [{ name: '旧卷.doc', data: Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]) }], 'past_paper')
    const q = await c.json('GET', `/api/courses/${course.id}/analyze/quote`, 200)
    assert.equal(q.papers, 2)
    assert.equal(q.needsModel, true)
    assert.ok(q.expectedYuan > 0 && q.expectedYuan < 1, `报价 ${q.expectedYuan}`)
    assert.ok(q.seconds > 0)
    const { job } = await c.json('POST', `/api/courses/${course.id}/analyze`, 202, { json: {} })
    assert.equal((await c.waitJob(job.id)).status, 'done')
    const after = await c.json('GET', `/api/courses/${course.id}/analyze/quote`, 200)
    assert.equal(after.papers, 0)
    assert.equal(after.needsModel, false)
    assert.equal(after.expectedYuan, 0)
    await c.json('GET', '/api/courses/nope/analyze/quote', 404)
  } finally {
    await s.cleanup()
  }
})
