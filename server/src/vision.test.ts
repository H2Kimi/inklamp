import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ingest, llm, vision } from '@exam/core'
import type { LlmJsonRequest } from '@exam/core'
import JSZip from 'jszip'
import { MIGRATIONS, migrate, schemaVersion } from './db.ts'
import { getPages } from './repo.ts'
import { FakeLlm, setup } from './test-helpers.ts'
import type { Setup, TestClient } from './test-helpers.ts'
import { filePath } from './uploads.ts'

function jpeg(tag: number, width = 1050, height = 1500): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([255,216,255,192,0,11,8,height >> 8,height & 255,width >> 8,width & 255,1,1,17,tag,255,217])
}
const firstText = String.raw`## 一、计算题（每题5分，共5分）
1. 求行列式 $\begin{vmatrix}1&-2\\3&4\end{vmatrix}$ 的值。`
const secondText = '## 二、简答题（每题5分，共5分）\n1. 简述对矩阵方程的理解。'

class FakeVision extends FakeLlm {
  photoCalls: string[] = []
  rawFirst = firstText
  wait?: Promise<void>

  override async chatJson<T>(req: LlmJsonRequest<T>) {
    if (!req.step.startsWith('vision_page')) return super.chatJson(req)
    this.photoCalls.push(req.step)
    await this.wait
    assert.ok(Array.isArray(req.user))
    const part = req.user.find((p) => p.type === 'image')
    assert.ok(part)
    const tag = Buffer.from(part.base64, 'base64').at(-3)
    const text = tag === 1 ? (req.step.endsWith('#2') ? this.rawFirst.replace('-2', '2') : this.rawFirst) : secondText
    return {
      data: req.validate({ text, header: tag === 1 ? { totalScore: 10, form: '闭卷', paperCode: '1-A' } : {} }),
      usage: { promptTokens: 200, completionTokens: 100, model: 'fake' }, cached: false, costYuan: 0,
    }
  }
}

function photos(images: Uint8Array<ArrayBuffer>[], name = '合成样卷') {
  const form = new FormData()
  form.set('name', name)
  form.set('role', 'past_paper')
  images.forEach((img, i) => {
    form.append('file', new Blob([img], { type: 'image/jpeg' }), `原图${i}.jpg`)
    form.append('image', new Blob([img], { type: 'image/jpeg' }), `页面${i}.jpg`)
  })
  return form
}

async function grouped(c: TestClient, course: string, images = [jpeg(1), jpeg(2)]) {
  const { sources } = await c.json('POST', `/api/courses/${course}/sources/photos`, 201, { form: photos(images) })
  assert.equal(sources.length, 1)
  return { source: sources[0], path: `/api/courses/${course}/sources/${sources[0].id}` }
}

async function recognize(c: TestClient, path: string, double = true, again = false) {
  const quote = await c.json('GET', `${path}/vision/quote?double=${+double}&again=${+again}`, 200)
  const { job } = await c.json('POST', path + '/vision/start', 202, {
    json: { quote: quote.quote, double, again },
  })
  return c.waitJob(job.id)
}

function modelFor(s: Setup) {
  const fake = new FakeVision()
  s.handle.ctx.setLlm(fake)
  s.handle.ctx.llmInfo.budgetYuan = 1
  return fake
}

test('迁移 6 从已有数据库续迁，按旧提示补公式页并建立带级联的覆盖层', () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const sql of MIGRATIONS.slice(0, 5)) db.exec(sql)
    db.exec(`PRAGMA user_version = 5;
      INSERT INTO courses (id,name,base,created_at,updated_at) VALUES ('旧课','旧课','zero','时间','时间');
      INSERT INTO sources (course_id,id,file_name,kind,size,ord,header_json,warnings_json,created_at)
        VALUES ('旧课','旧卷','旧卷.pdf','pdf',1,0,'{"totalScore":100}','["第 2、12 页公式较多：PDF 文字层的公式结构可能不完整"]','时间');`)
    const page = db.prepare("INSERT INTO pages (course_id,source_id,page,text,char_count,garbled,needs_vision) VALUES ('旧课','旧卷',?,'文字',2,0,0)")
    for (const n of [1, 2, 3, 12]) page.run(n)
    // 后面还有别的迁移（M2-H 起），不写死总条数
    assert.equal(migrate(db), MIGRATIONS.length - 5)
    assert.equal(schemaVersion(db), MIGRATIONS.length)
    assert.equal(migrate(db), 0)
    assert.deepEqual(getPages(db, '旧课', '旧卷').filter((p) => p.mathHeavy).map((p) => p.page), [2, 12])
    assert.equal(db.prepare('SELECT text_header_json FROM sources').get()?.text_header_json, '{"totalScore":100}')
    db.exec("INSERT INTO vision_pages (course_id,source_id,page) VALUES ('旧课','旧卷',2); DELETE FROM pages WHERE page = 2;")
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM vision_pages').get()?.n, 0)
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'lesson_plans'").get()?.name, 'lesson_plans')
  } finally {
    db.close()
  }
})

test('合页、原件和 JPEG 接口按顺序保存并校验请求，删除保留其它课仍在用的原件', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const c = s.client
  const { id } = await c.createCourse()
  const { id: other } = await c.createCourse('另一门课')
  const a = jpeg(1)
  const b = jpeg(2)
  const { path, source } = await grouped(c, id, [b, a])
  assert.equal(source.pageCount, 2)
  assert.equal(source.visionPages, 2)
  const original = await c.get(path + '/vision/original?page=1')
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()), b)
  const prepared = await c.get(path + '/vision/images/2')
  assert.equal(prepared.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(new Uint8Array(await prepared.arrayBuffer()), a)
  assert.equal((await c.get(path + '/vision/images/2', { noCookie: true })).status, 401)
  await c.json('GET', path + '/vision/original?page=5', 404)
  await c.json('PATCH', path + '/vision/review/1', 409, { json: { revision: 0, confirmed: true } })
  assert.equal((await grouped(c, id, [b, a])).source.duplicate, true)
  assert.notEqual((await grouped(c, id, [a, b])).source.id, source.id)
  const next = await grouped(c, other, [a])
  const incomplete = photos([a])
  incomplete.delete('image')
  await c.json('POST', `/api/courses/${id}/sources/photos`, 400, { form: incomplete })
  const oversized = photos([a])
  oversized.set('image', new Blob([jpeg(1, 2200, 600)]), '大图.jpg')
  await c.json('POST', `/api/courses/${id}/sources/photos`, 400, { form: oversized })
  await c.json('DELETE', `/api/courses/${id}`, 200)
  const paths = [a, b].map((img) => filePath(s.dataDir, ingest.sha256Hex(img)))
  assert.deepEqual(paths.map((p) => existsSync(p)), [true, false])
  await c.json('DELETE', next.path, 200)
  assert.equal(existsSync(paths[0]), false)
})

test('旧单图可补 JPEG，只有图已准备好且预算足够并确认有效报价才进入识别', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const c = s.client
  const fake = modelFor(s)
  const { id } = await c.createCourse()
  const buf = jpeg(1)
  const uploaded = await c.upload(id, [{ name: '旧样卷.jpg', data: buf }], 'past_paper')
  assert.equal(uploaded.status, 201)
  const path = `/api/courses/${id}/sources/${(await uploaded.json()).sources[0].id}/vision`
  assert.match((await c.json('GET', path + '/quote', 409)).error, /没有页面图/)
  const imageForm = (value: Uint8Array<ArrayBuffer>) => {
    const form = new FormData()
    form.append('image', new Blob([value]), '页面.jpg')
    return form
  }
  await c.json('POST', path + '/images/1', 400, { form: imageForm(Uint8Array.of(0)) })
  await c.json('POST', path + '/images/1', 201, { form: imageForm(buf) })
  await c.json('POST', path + '/images/1', 201, { form: imageForm(buf) })
  await c.json('POST', path + '/images/1', 409, { form: imageForm(jpeg(2)) })
  const single = await c.json('GET', path + '/quote', 200)
  const dual = await c.json('GET', path + '/quote?double=1', 200)
  assert.deepEqual(single.pages, [1])
  assert.equal(dual.estimatedCalls, 2)
  assert.equal(dual.cachedCalls, 0)
  assert.ok(dual.expectedYuan > single.expectedYuan && single.expectedYuan > 0)
  assert.equal(fake.photoCalls.length, 0)
  await c.json('POST', path + '/start', 400, { json: {} })
  await c.json('POST', path + '/start', 409, { json: { quote: dual.quote, double: false, again: false } })
  s.handle.ctx.llmInfo.budgetYuan = 0
  const over = await c.json('POST', path + '/start', 400, { json: { quote: dual.quote, double: true, again: false } })
  assert.match(over.error, /^这次要用的额度不够（已花 ¥0 \/ 上限 ¥0）$/)
  assert.equal(over.budget, true)
  assert.equal(fake.photoCalls.length, 0)
})

test('双识别只调用公式页的第二遍，任务分页面推送 SSE 并可取消续跑', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const c = s.client
  const fake = modelFor(s)
  const { id } = await c.createCourse()
  const { path } = await grouped(c, id)
  const quote = await c.json('GET', path + '/vision/quote?double=1', 200)
  let release!: () => void
  fake.wait = new Promise<void>((done) => { release = done })
  let jobId = ''
  try {
    const { job } = await c.json('POST', path + '/vision/start', 202, { json: { quote: quote.quote, double: true, again: false } })
    jobId = job.id
    assert.equal(job.kind, 'vision')
    await c.json('POST', path + '/vision/start', 409, { json: { quote: quote.quote, double: true, again: false } })
    await c.json('POST', `/api/courses/${id}/analyze`, 409)
    await c.json('POST', `/api/jobs/${jobId}/cancel`, 200)
  } finally {
    release()
  }
  const canceled = await c.waitJob(jobId)
  assert.equal(canceled.status, 'canceled')
  assert.deepEqual(canceled.steps.map((p: { status: string }) => p.status), ['done', 'pending'])
  const resumed = await c.json('POST', `/api/jobs/${jobId}/resume`, 202)
  assert.equal(resumed.job.id, jobId)
  const feed = await c.get(`/api/jobs/${jobId}/events`)
  const done = await c.waitJob(jobId)
  assert.equal(done.status, 'done')
  assert.equal(feed.status, 200)
  assert.match(await feed.text(), /event: snapshot[\s\S]*"status":"done"/)
  assert.deepEqual(fake.photoCalls, ['vision_page', 'vision_page#2', 'vision_page'])
  const { source, pages } = await c.json('GET', path, 200)
  assert.equal(source.visionPages, 0)
  assert.equal(source.visionRecognized, 2)
  assert.equal(source.header.totalScore, 10)
  assert.equal(source.header.paperCode, '1-A')
  assert.equal(pages[0].vision.compared, true)
  assert.equal(pages[0].vision.differences[0].cells[0].second, '2')
  assert.equal(pages[0].blocks.find((b: { kind: string }) => b.kind === 'heading').confidence, 0.98)
  assert.equal(pages[1].vision.compared, false)
  assert.equal(pages[1].blocks[0].confidence, 0.82)
})

test('分析使用生效改稿，确认状态即时影响考点和练习，重新识别保留覆盖层', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const c = s.client
  const fake = modelFor(s)
  const { id } = await c.createCourse()
  const base = `/api/courses/${id}`
  const { path } = await grouped(c, id)
  assert.equal((await recognize(c, path)).status, 'done')
  const analyze = async () => {
    const { job } = await c.json('POST', base + '/analyze', 202)
    assert.equal((await c.waitJob(job.id)).status, 'done')
  }
  await analyze()
  const initial = await c.json('GET', base + '/points', 200)
  assert.equal(initial.questionsTotal, 2)
  const point = initial.points.find((p: { name: string }) => p.name.includes('行列式'))
  const practice = base + `/points/${point.id}/practice`
  assert.equal((await c.json('GET', practice, 200)).questions[0].unreviewed, true)
  const p = (await c.json('GET', path, 200)).pages[0]
  const edit = p.text.replace('的值。', '的值，并写出过程。')
  await c.json('PATCH', path + '/vision/review/1', 400, { json: { revision: p.vision.revision, text: '损坏 $x', confirmed: true } })
  await c.json('PATCH', path + '/vision/review/1', 200, { json: { revision: p.vision.revision, text: edit, confirmed: true } })
  await c.json('PATCH', path + '/vision/review/1', 409, { json: { revision: p.vision.revision, text: '旧改稿', confirmed: true } })
  assert.equal((await c.json('GET', practice, 200)).questions[0].unreviewed, undefined)
  assert.equal((await c.json('GET', path, 200)).source.visionDirty, true)
  fake.rawFirst = firstText.replace('的值。', '的数值。')
  assert.equal((await recognize(c, path, true, true)).status, 'done')
  const reviewed = (await c.json('GET', path, 200)).pages[0]
  assert.equal(reviewed.text, edit)
  assert.equal(reviewed.vision.baseText, fake.rawFirst)
  assert.equal(reviewed.vision.confirmed, true)
  await analyze()
  assert.ok(fake.calls.some((call) => call.step.startsWith('extract_paper') && call.user.includes('并写出过程')))
  const current = await c.json('GET', base + '/points', 200)
  assert.equal(current.points.flatMap((x: any) => x.questions).filter((x: any) => x.unreviewed).length, 1)
  assert.equal((await c.json('GET', path, 200)).source.visionDirty, undefined)

  const zipResponse = await c.get(base + '/pack')
  assert.equal(zipResponse.status, 200)
  const packed = await zipResponse.arrayBuffer()
  const zip = await JSZip.loadAsync(packed)
  assert.ok(Object.keys(zip.files).every((name) => /\.(?:json|jsonl)$/.test(name)))
  const jsonl = await zip.file('vision-pages.jsonl')!.async('string')
  assert.match(jsonl, /并写出过程/)
  assert.doesNotMatch(jsonl, /的数值/)
  const form = new FormData()
  form.append('file', new Blob([packed]), '识别包.cpack')
  const imported = await c.json('POST', '/api/packs/import', 201, { form })
  const importedBase = `/api/courses/${imported.course.id}`
  const restored = await c.json('GET', importedBase + path.slice(base.length), 200)
  assert.equal(restored.source.visionTextOnly, true)
  assert.equal(restored.pages[0].text, edit)
  assert.equal(restored.pages[0].vision.hasImage, false)
  assert.equal(restored.pages[0].vision.confirmed, true)
  assert.equal((await c.json('GET', importedBase + '/points', 200)).questionsTotal, 2)

  // 只有往年卷的识别文字进包：同一份资料改成笔记后导出，包里没有识别页
  s.handle.ctx.db.prepare('UPDATE sources SET role = ? WHERE course_id = ?').run('notes', id)
  const notesZip = await JSZip.loadAsync(await (await c.get(base + '/pack')).arrayBuffer())
  assert.equal(notesZip.file('vision-pages.jsonl'), null)
})

test('报价与客户端读取同一缓存，重复识别在预算耗尽时仍是零费用', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const c = s.client
  const { id } = await c.createCourse()
  const image = jpeg(1)
  const { path } = await grouped(c, id, [image])
  let requests = 0
  const client = llm.createLlmClient({
    apiKey: '假的', baseUrl: 'https://example.invalid',
    cacheDir: join(s.dataDir, 'cache', 'llm'), budgetYuan: 1,
    fetchImpl: async (_url, init) => {
      requests++
      const body = JSON.parse(init!.body as string)
      assert.equal(body.model, 'deepseek-flash')
      assert.equal(body.thinking.type, 'disabled')
      assert.match(body.messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,/)
      return Response.json({ model: body.model, choices: [{ message: { content: JSON.stringify({ text: firstText }) } }] })
    },
  })
  s.handle.ctx.setLlm(client)
  s.handle.ctx.llmInfo.budgetYuan = 1
  const before = await c.json('GET', path + '/vision/quote', 200)
  assert.equal(before.cachedCalls, 0)
  assert.equal(requests, 0)
  assert.equal((await recognize(c, path, false)).status, 'done')
  assert.equal(requests, 1)
  const cache = new llm.FileCache(join(s.dataDir, 'cache', 'llm'))
  assert.ok(await cache.get(vision.visionCacheKey(vision.visionRequest(image, 1))))
  const priced = await c.json('GET', path + '/vision/quote?double=1&again=1', 200)
  assert.equal(priced.cachedCalls, 1)
  assert.equal(priced.estimatedCalls, 2)
  assert.ok(priced.expectedYuan > 0)
  s.handle.ctx.llmInfo.budgetYuan = 0
  const free = await c.json('GET', path + '/vision/quote?again=1', 200)
  assert.equal(free.expectedYuan, 0)
  assert.equal(free.cachedCalls, 1)
  assert.equal((await recognize(c, path, false, true)).status, 'done')
  assert.equal(requests, 1)
})

test('估价随页面像素变化，同一 JPEG 在一份资料中只计一次付费识别', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const c = s.client
  modelFor(s)
  const { id } = await c.createCourse()
  const large = jpeg(1)
  const small = jpeg(1, 400, 400)
  const first = await grouped(c, id, [large])
  const repeated = await grouped(c, id, [large, large])
  const second = await grouped(c, id, [small])
  const quote = (path: string) => c.json('GET', path + '/vision/quote', 200)
  const justOne = await quote(first.path)
  const duplicated = await quote(repeated.path)
  const smaller = await quote(second.path)
  assert.ok(justOne.expectedYuan > smaller.expectedYuan)
  assert.equal(duplicated.expectedYuan, justOne.expectedYuan)
  assert.equal(duplicated.cachedCalls, 1)
  assert.equal(duplicated.estimatedCalls, 2)
})

test('只重新识别一页（核对里「这页重新识别」）：报价和任务都只含这一页，报价和页码对不上时 409', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const c = s.client
  const fake = modelFor(s)
  const { id } = await c.createCourse()
  const { path } = await grouped(c, id)
  assert.equal((await recognize(c, path, false)).status, 'done')
  const all = await c.json('GET', `${path}/vision/quote?double=1&again=1`, 200)
  assert.deepEqual(all.pages, [1, 2])
  const one = await c.json('GET', `${path}/vision/quote?double=1&again=1&pages=2`, 200)
  assert.deepEqual(one.pages, [2])
  assert.notEqual(one.quote, all.quote)
  // 写错的页码当作没传
  assert.deepEqual((await c.json('GET', `${path}/vision/quote?double=1&again=1&pages=x`, 200)).pages, [1, 2])
  // 拿全部页的报价去开一页的任务：对不上
  await c.json('POST', path + '/vision/start', 409, { json: { quote: all.quote, double: true, again: true, pages: [2] } })
  const before = fake.photoCalls.length
  const { job } = await c.json('POST', path + '/vision/start', 202, { json: { quote: one.quote, double: true, again: true, pages: [2] } })
  assert.deepEqual(job.steps.map((x: { key: string }) => x.key), ['vision:2'])
  assert.equal((await c.waitJob(job.id)).status, 'done')
  assert.ok(fake.photoCalls.length > before)
})
