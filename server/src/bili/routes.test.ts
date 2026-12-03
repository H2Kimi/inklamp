import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from '../test-helpers.ts'
import { run } from '../db.ts'
import { BiliClient } from './client.ts'
import { FakeBili } from './fake-bili.ts'
import { Limiter } from './limiter.ts'
import { clipSearchesIdle, setBiliClient } from './search.ts'
import { getLoginSessdata } from './cookie.ts'

const SECRET = 'SECRETsess%2C1767225600%2Cabcd%2A51CjBxyz'

function catalog(): FakeBili {
  const bili = new FakeBili()
  bili.add({
    bvid: 'BV1AAAAAAAAA',
    title: '《线性代数》教学视频',
    owner: { mid: 1001, name: '甲老师' },
    view: 9_000_000,
    pages: [
      { cid: 11, part: '1.1 二阶三阶行列式', duration: 1700 },
      { cid: 12, part: '1.2 n阶行列式', duration: 2500 },
      { cid: 13, part: '1.3 行列式的性质', duration: 2400 },
      { cid: 14, part: '1.4 行列式按行（列）展开', duration: 2600 },
    ],
    viewPoints: { 14: [{ from: 0, to: 600, content: '余子式' }, { from: 600, to: 1500, content: '按行展开定理' }] },
  })
  bili.add({
    bvid: 'BV1CCCCCCCCC',
    title: '行列式的性质 十分钟讲清',
    owner: { mid: 1003, name: '丙老师' },
    view: 50_000,
    pages: [{ cid: 31, part: '行列式的性质 十分钟讲清', duration: 600 }],
  })
  bili.add({
    bvid: 'BV1EEEEEEEEE',
    title: '行列式性质例题',
    owner: { mid: 1005, name: '戊老师' },
    view: 20_000,
    pages: [{ cid: 51, part: '行列式性质例题', duration: 900 }],
  })
  return bili
}

const PLAN = {
  version: 1,
  lessonId: 'L2',
  segments: [
    { key: 's1', title: '行列式的性质', goal: '', kind: 'concept', keywords: ['行列式的性质'], pointIds: ['kp_a'], family: null },
    { key: 's2', title: '按行展开', goal: '', kind: 'steps', keywords: ['按行展开', '余子式'], pointIds: ['kp_b'], family: null },
  ],
}
const SYLLABUS = {
  version: 1,
  chapters: [
    {
      title: '行列式',
      lessons: [
        { id: 'L1', no: 1, title: '二阶和三阶行列式', kind: 'basic', pointIds: [], prereqs: [], goal: '', keywords: [] },
        { id: 'L2', no: 2, title: '行列式的计算', kind: 'exam', pointIds: ['kp_a', 'kp_b'], prereqs: ['L1'], goal: '', keywords: [] },
      ],
    },
  ],
}

async function prepared() {
  const s = await setup({ llm: null })
  const course = await s.client.createCourse('线性代数')
  const db = s.handle.ctx.db
  const at = new Date().toISOString()
  run(db, 'INSERT INTO syllabus (course_id, json, points_hash, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', course.id, JSON.stringify(SYLLABUS), 'h', 'model', at, at)
  run(db, 'INSERT INTO lesson_plans (course_id, lesson_id, json, origin, created_at) VALUES (?, ?, ?, ?, ?)', course.id, 'L2', JSON.stringify(PLAN), 'model', at)
  const bili = catalog()
  setBiliClient(s.handle.ctx, new BiliClient({ db, fetchImpl: bili.fetch, limiter: new Limiter(0), loginSessdata: () => getLoginSessdata(db) }))
  return { ...s, course, db, bili }
}

test('找片段 → 列表：后台跑完后按段返回，带播放器和 B 站链接、兜底搜索链接', async () => {
  const { client, course, db, cleanup } = await prepared()
  const none = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)
  assert.equal(none.status, 'none')
  assert.deepEqual(none.segments, { s1: [], s2: [] })
  assert.equal(none.searchUrl, `https://search.bilibili.com/all?keyword=${encodeURIComponent('线性代数 行列式的计算')}`)
  assert.equal(none.searchUrls.s2, `https://search.bilibili.com/all?keyword=${encodeURIComponent('线性代数 按行展开')}`)

  const r = await client.json('POST', `/api/courses/${course.id}/clips/search`, 202, { json: { lessonId: 'L2' } })
  assert.deepEqual(r, { status: 'running' })
  await clipSearchesIdle(db)
  const v = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)
  assert.equal(v.status, 'done')
  assert.equal(v.error, null)
  assert.ok(v.segments.s1.length >= 2)
  const top = v.segments.s1[0]
  for (const k of ['id', 'lessonId', 'segmentKey', 'segmentTitle', 'rank', 'bvid', 'page', 'cid', 'startSec', 'endSec', 'precision', 'title', 'upName', 'upMid', 'partTitle', 'pageCount', 'durationSec', 'playCount', 'series', 'seasonTitle', 'chapterTitle', 'hits', 'reason', 'reasonBy', 'excerpt', 'pointIds', 'origin', 'hidden', 'views', 'lastViewedAt', 'playerUrl', 'webUrl', 'createdAt']) {
    assert.ok(k in top, `片段缺少字段 ${k}`)
  }
  assert.match(top.playerUrl, /^https:\/\/player\.bilibili\.com\/player\.html\?bvid=BV1\w{9}&p=\d+(&t=\d+)?&autoplay=0$/)
  assert.match(top.webUrl, /^https:\/\/www\.bilibili\.com\/video\/BV1\w{9}\?p=\d+(&t=\d+)?$/)
  const s2 = v.segments.s2[0]
  assert.equal(s2.bvid, 'BV1AAAAAAAAA')
  assert.equal(s2.page, 4)
  assert.equal(s2.precision, 'chapter')
  assert.equal(s2.startSec, 600)
  assert.equal(s2.playerUrl, 'https://player.bilibili.com/player.html?bvid=BV1AAAAAAAAA&p=4&t=600&autoplay=0')
  assert.equal(s2.webUrl, 'https://www.bilibili.com/video/BV1AAAAAAAAA?p=4&t=600')

  // 再点一次不重跑；force 重跑
  assert.deepEqual(await client.json('POST', `/api/courses/${course.id}/clips/search`, 200, { json: { lessonId: 'L2' } }), { status: 'done' })
  assert.deepEqual(await client.json('POST', `/api/courses/${course.id}/clips/search`, 202, { json: { lessonId: 'L2', force: true } }), { status: 'running' })
  await clipSearchesIdle(db)

  // 没有分段计划的课也能找（整节课一段）
  await client.json('POST', `/api/courses/${course.id}/clips/search`, 202, { json: { lessonId: 'L1' } })
  await clipSearchesIdle(db)
  const l1 = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L1`, 200)
  assert.deepEqual(Object.keys(l1.segments), ['lesson'])
  await cleanup()
})

test('参数和不存在的东西：400 / 404', async () => {
  const { client, course, cleanup } = await prepared()
  await client.json('POST', `/api/courses/${course.id}/clips/search`, 404, { json: { lessonId: 'nope' } })
  await client.json('POST', `/api/courses/nope/clips/search`, 404, { json: { lessonId: 'L2' } })
  await client.json('POST', `/api/courses/${course.id}/clips/search`, 400, { json: {} })
  await client.json('GET', `/api/courses/${course.id}/clips`, 400)
  await client.json('GET', `/api/courses/nope/clips?lessonId=L2`, 404)
  await client.json('POST', `/api/clips/clip_nope/hide`, 404, { json: {} })
  await client.json('POST', `/api/clips/clip_nope/view`, 404, { json: {} })
  await cleanup()
})

test('换一个（隐藏）、记观看', async () => {
  const { client, course, db, cleanup } = await prepared()
  await client.json('POST', `/api/courses/${course.id}/clips/search`, 202, { json: { lessonId: 'L2' } })
  await clipSearchesIdle(db)
  const v1 = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)
  const [first, second] = v1.segments.s1
  assert.deepEqual(await client.json('POST', `/api/clips/${first.id}/hide`, 200, { json: {} }), { ok: true, hidden: true })
  const v2 = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)
  assert.equal(v2.segments.s1[0].id, second.id)
  assert.ok(!v2.segments.s1.some((c: { id: string }) => c.id === first.id))
  await client.json('POST', `/api/clips/${first.id}/hide`, 200, { json: { hidden: false } })
  assert.equal((await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)).segments.s1[0].id, first.id)

  const view = await client.json('POST', `/api/clips/${second.id}/view`, 200, { json: { seconds: 125 } })
  assert.equal(view.ok, true)
  assert.ok(view.viewId > 0)
  await client.json('POST', `/api/clips/${second.id}/view`, 200, { json: {} })
  await client.json('POST', `/api/clips/${second.id}/view`, 400, { json: { seconds: -1 } })
  const v3 = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)
  const seen = v3.segments.s1.find((c: { id: string }) => c.id === second.id)
  assert.equal(seen.views, 2)
  assert.ok(seen.lastViewedAt)
  const row = db.prepare('SELECT * FROM clip_views WHERE id = ?').get(view.viewId) as Record<string, unknown>
  assert.equal(row.seconds, 125)
  assert.equal(row.bvid, second.bvid)
  assert.equal(row.point_ids, '["kp_a"]')
  await cleanup()
})

test('库里的 bvid 不合法时不返回、不拼链接', async () => {
  const { client, course, db, cleanup } = await prepared()
  run(
    db,
    `INSERT INTO clips (id, course_id, lesson_id, segment_key, segment_title, rank, bvid, page, precision, data_json, origin, created_at)
     VALUES ('clip_bad', ?, 'L2', 's1', 'x', 1, 'BV1"><script>', 1, 'page', '{}', 'pack', '2026-12-01')`,
    course.id,
  )
  const v = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)
  assert.deepEqual(v.segments.s1, [])
  await client.json('POST', `/api/clips/clip_bad/view`, 404, { json: {} })
  await cleanup()
})

test('状态：重启后遗留的 running 显示失败；计划变了显示 stale', async () => {
  const { client, course, db, cleanup } = await prepared()
  run(db, `INSERT INTO clip_searches (course_id, lesson_id, status, updated_at) VALUES (?, 'L2', 'running', '2026-12-01')`, course.id)
  const v = await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)
  assert.equal(v.status, 'failed')
  assert.match(v.error, /没找完/)
  await client.json('POST', `/api/courses/${course.id}/clips/search`, 202, { json: { lessonId: 'L2' } })
  await clipSearchesIdle(db)
  run(db, 'UPDATE lesson_plans SET json = ? WHERE lesson_id = ?', JSON.stringify({ ...PLAN, segments: [PLAN.segments[0]] }), 'L2')
  assert.equal((await client.json('GET', `/api/courses/${course.id}/clips?lessonId=L2`, 200)).status, 'stale')
  await cleanup()
})

test('B 站开发用登录接口：继续接收旧输入，查询只返回登录状态和昵称', async () => {
  const { client, db, cleanup } = await prepared()
  assert.deepEqual(await client.json('GET', '/api/settings/bili', 200), { configured: false, status: 'signed_out' })
  const bad = await client.req('PUT', '/api/settings/bili', { json: { cookie: 'buvid3=abc; bili_jct=SECRET_JCT_VALUE' } })
  assert.equal(bad.status, 400)
  const badText = await bad.text()
  assert.ok(!badText.includes('SECRET_JCT_VALUE') && !badText.includes('buvid3'), badText)
  const res = await client.req('PUT', '/api/settings/bili', { json: { cookie: `buvid3=x; SESSDATA=${SECRET}; bili_jct=y` } })
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.equal(text, '{"configured":true}')
  assert.equal(getLoginSessdata(db), SECRET)
  const got = await client.req('GET', '/api/settings/bili')
  const gotText = await got.text()
  assert.deepEqual(JSON.parse(gotText), { configured: true, status: 'signed_in', nickname: '复习同学', relocating: false })
  assert.ok(!gotText.includes(SECRET))
  assert.deepEqual(await client.json('DELETE', '/api/settings/bili', 200), { configured: false, status: 'signed_out' })
  assert.equal(getLoginSessdata(db), null)
  // 写请求要带 Origin（全局安全中间件）
  const noOrigin = await client.req('PUT', '/api/settings/bili', { json: { cookie: SECRET }, origin: null })
  assert.equal(noOrigin.status, 403)
  await cleanup()
})
