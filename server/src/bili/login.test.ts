import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { serve } from '@hono/node-server'
import { tutor } from '@exam/core'
import JSZip from 'jszip'
import { all, run } from '../db.ts'
import { savePlan, saveSyllabus } from '../lessons/store.ts'
import { setup } from '../test-helpers.ts'
import { BiliClient } from './client.ts'
import { getLoginSessdata } from './cookie.ts'
import { FAKE_LOGIN, FakeBili } from './fake-bili.ts'
import { Limiter } from './limiter.ts'
import { clipSearchesIdle, setBiliClient } from './search.ts'
import { getClip } from './store.ts'

const SETTINGS = '/api/settings/bili'
const QR = `${SETTINGS}/qr`
const POLL = `${QR}/poll`
const SIGNED_OUT = { configured: false, status: 'signed_out' }
const EXPIRED = { configured: false, status: 'expired' }

function noCredentials(text: string): void {
  for (const value of Object.values(FAKE_LOGIN)) assert.ok(!text.includes(value), '不应包含凭证或签名')
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

/** 用随机端口的环回服务返回真实 HTTP 响应，覆盖多个 Set-Cookie 与 302 回调。 */
async function localUpstream(t: TestContext, fake: FakeBili): Promise<typeof fetch> {
  const ready = deferred<number>()
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url)
      const host = req.headers.get('x-fixture-host') ?? 'fixture.invalid'
      return fake.fetch(`https://${host}${url.pathname}${url.search}`, req)
    },
  }, ({ port }) => ready.resolve(port))
  t.after(() => {
    server.close()
    if ('closeAllConnections' in server) server.closeAllConnections()
  })
  const port = await ready.promise
  return (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    headers.set('x-fixture-host', url.host)
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...init, headers })
  }
}

async function loginFixture(t: TestContext, fake = new FakeBili(), fetchImpl: typeof fetch = fake.fetch) {
  let time = Date.parse('2026-12-02T12:00:00Z')
  const s = await setup({ llm: null, now: () => new Date(time) })
  const { db, now } = s.handle.ctx
  setBiliClient(s.handle.ctx, new BiliClient({ db, now, fetchImpl, limiter: new Limiter(0), loginSessdata: () => getLoginSessdata(db) }))
  t.after(async () => {
    await clipSearchesIdle(db)
    await s.cleanup()
  })
  const advance = (ms = 2000) => { time += ms }
  const start = () => s.client.json<{ id: string; qrContent: string }>('POST', QR, 200)
  const poll = (id: string) => s.client.json('POST', POLL, 200, { json: { id } })
  const account = () => s.client.json('GET', SETTINGS, 200)
  return { ...s, db, fake, advance, start, poll, account }
}

test('扫码：真实 HTTP 假站逐次返回未扫码、已扫码、成功；票据回调只访问一次', async (t) => {
  const fake = new FakeBili()
  fake.qrCodes = [86101, 86090, 0]
  fake.qrReply = 'ticket'
  const s = await loginFixture(t, fake, await localUpstream(t, fake))
  assert.deepEqual(await s.account(), SIGNED_OUT)
  const qr = await s.start()
  assert.deepEqual(Object.keys(qr).sort(), ['id', 'qrContent'])
  assert.equal(new URL(qr.qrContent).hostname, 'account.bilibili.com')
  noCredentials(JSON.stringify(qr))
  assert.deepEqual(await s.poll(qr.id), { status: 'waiting' })
  assert.deepEqual(await s.poll(qr.id), { status: 'waiting' })
  assert.equal(fake.count(/qrcode\/poll$/), 1, '同一时刻只轮询一次')
  s.advance()
  assert.deepEqual(await s.poll(qr.id), { status: 'scanned' })
  assert.equal(getLoginSessdata(s.db), null)
  s.advance()
  const [success, duplicate] = await Promise.all([s.poll(qr.id), s.poll(qr.id)])
  assert.equal(success.status, 'success')
  assert.deepEqual(duplicate, success)
  assert.equal(success.account.nickname, '复习同学')
  noCredentials(JSON.stringify(success))
  assert.equal(fake.count(/qrcode\/poll$/), 3)
  assert.equal(fake.count(/crossDomain$/), 1)
  assert.equal(fake.count(/^\/$/), 0, '回调后的跳转没有访问')
  assert.equal(fake.count(/\/nav$/), 1)
  assert.ok(getLoginSessdata(s.db) === FAKE_LOGIN.sessdata)
  const stored = all<{ key: string; value: string }>(s.db, "SELECT key, value FROM meta WHERE key LIKE 'bili_%'")
  assert.equal(stored.length, 1)
  assert.equal(stored[0].key, 'bili_login_sessdata')
  await clipSearchesIdle(s.db)
  assert.deepEqual(await s.account(), { status: 'signed_in', configured: true, nickname: '复习同学', relocating: false })
  assert.deepEqual(await s.client.json('DELETE', SETTINGS, 200), SIGNED_OUT)
  assert.deepEqual(await s.poll(qr.id), { status: 'expired' })
  assert.equal(getLoginSessdata(s.db), null)
})

test('二维码支持上游过期、本机到时、换一个；生成与轮询受本机登录和来源校验', async (t) => {
  const s = await loginFixture(t)
  s.fake.qrCodes = [86038, 86101]
  assert.equal((await s.client.post(QR, undefined, { noCookie: true })).status, 401)
  assert.equal((await s.client.post(QR, undefined, { origin: null })).status, 403)
  const first = await s.start()
  assert.equal((await s.client.post(POLL, { id: first.id }, { origin: 'http://elsewhere.example' })).status, 403)
  assert.deepEqual(await s.poll(first.id), { status: 'expired' })
  const second = await s.start()
  assert.notEqual(first.id, second.id)
  assert.notEqual(first.qrContent, second.qrContent)
  assert.deepEqual(await s.poll(first.id), { status: 'expired' })
  assert.deepEqual(await s.poll(second.id), { status: 'waiting' })
  s.advance(180_000)
  assert.deepEqual(await s.poll(second.id), { status: 'expired' })
  assert.equal(s.fake.count(/qrcode\/poll$/), 2)
  assert.deepEqual(await s.account(), SIGNED_OUT)
})

test('扫码失败：未知状态、没有凭证和非白名单回调都给安全的失败状态', async (t) => {
  const s = await loginFixture(t)
  const logs = [t.mock.method(console, 'error', () => {}), t.mock.method(console, 'warn', () => {}), t.mock.method(console, 'log', () => {})]
  s.fake.qrCodes = [86000, 0, 0]
  for (const mode of ['headers', 'missing', 'foreign'] as const) {
    s.fake.qrReply = mode
    const { id } = await s.start()
    assert.deepEqual(await s.poll(id), { status: 'failed' })
  }
  assert.equal(s.fake.count(/crossDomain$/), 0)
  assert.equal(getLoginSessdata(s.db), null)
  s.fake.failNext.push({ path: /qrcode\/generate$/, kind: '500', times: 1 })
  const error = await s.client.json('POST', QR, 502)
  noCredentials(JSON.stringify(error))
  assert.equal(error.error, '二维码没能生成，请重试')
  assert.equal(logs.flatMap((log) => log.mock.calls).length, 0)
})

test('兼容旧扫码回调，只从回调地址读 SESSDATA', async (t) => {
  const s = await loginFixture(t)
  s.fake.qrCodes = [0]
  s.fake.qrReply = 'legacy'
  const { id } = await s.start()
  const result = await s.poll(id)
  assert.equal(result.status, 'success')
  assert.ok(getLoginSessdata(s.db) === FAKE_LOGIN.sessdata)
  assert.equal(s.fake.count(/crossDomain$/), 0)
  noCredentials(JSON.stringify(result))
})

test('扫码确认在途时退出，迟到的结果不能重新保存登录', async (t) => {
  const fake = new FakeBili()
  fake.qrCodes = [0]
  const polling = deferred<void>()
  const release = deferred<void>()
  const s = await loginFixture(t, fake, async (input, init) => {
    const result = await fake.fetch(input, init)
    if (new URL(String(input)).pathname.endsWith('/poll')) {
      polling.resolve()
      await release.promise
    }
    return result
  })
  const { id } = await s.start()
  const pending = s.poll(id)
  await polling.promise
  try {
    assert.deepEqual(await s.client.json('DELETE', SETTINGS, 200), SIGNED_OUT)
  } finally {
    release.resolve()
  }
  assert.deepEqual(await pending, { status: 'expired' })
  assert.equal(getLoginSessdata(s.db), null)
})

test('手机已确认但还在查昵称时换码，已保存的登录继续给片段补时间', async (t) => {
  const fake = new FakeBili()
  fake.qrCodes = [0]
  const checking = deferred<void>()
  const release = deferred<void>()
  const s = await loginFixture(t, fake, async (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/nav')) {
      checking.resolve()
      await release.promise
    }
    return fake.fetch(input, init)
  })
  const course = await s.client.createCourse('线性代数')
  const at = s.handle.ctx.now().toISOString()
  saveSyllabus(s.db, course.id, {
    version: 1,
    chapters: [{ title: '矩阵', lessons: [{ id: 'L1', no: 1, kind: 'basic', title: '伴随矩阵', goal: '', keywords: [], pointIds: [], prereqs: [] }] }],
  }, tutor.pointsHash([]), 'model', at)
  run(s.db, `INSERT INTO clips (id, course_id, lesson_id, segment_key, segment_title, rank, bvid, page, cid, precision, data_json, origin, hidden, created_at)
    VALUES ('clip', ?, 'L1', 'lesson', '伴随矩阵', 1, 'BV1AAAAAAAA1', 1, 101, 'page', '{}', 'search', 0, ?)`, course.id, at)
  const first = await s.start()
  const pending = s.poll(first.id)
  await checking.promise
  try {
    assert.notEqual((await s.start()).id, first.id)
  } finally {
    release.resolve()
  }
  assert.deepEqual(await pending, { status: 'expired' })
  await clipSearchesIdle(s.db)
  assert.equal((await s.account()).status, 'signed_in')
  assert.equal(fake.count(/\/player\/wbi\/v2$/), 1)
})

test('登录检查：暂时断网保留账号，B 站明确未登录时清除并提示重新扫码', async (t) => {
  const s = await loginFixture(t)
  s.fake.qrCodes = [0, 0]
  assert.equal((await s.poll((await s.start()).id)).status, 'success')
  await clipSearchesIdle(s.db)
  const errorLog = t.mock.method(console, 'error', () => {})
  s.advance(60_000)
  s.fake.failNext.push({ path: /\/nav$/, kind: 'throw', times: 1 })
  const offline = await s.account()
  assert.equal(offline.status, 'signed_in')
  assert.equal(offline.nickname, '复习同学')
  noCredentials(JSON.stringify(offline))
  assert.equal(errorLog.mock.calls.length, 0)
  assert.ok(getLoginSessdata(s.db) === FAKE_LOGIN.sessdata)
  s.advance(10_000)
  s.fake.validLogin = false
  assert.deepEqual(await s.account(), EXPIRED)
  assert.deepEqual(await s.account(), EXPIRED)
  assert.equal(getLoginSessdata(s.db), null)
  const restarted = await setup({ dataDir: s.dataDir, llm: null })
  try {
    assert.deepEqual(await restarted.client.json('GET', SETTINGS, 200), EXPIRED)
  } finally {
    await restarted.cleanup()
  }
  s.fake.validLogin = true
  assert.equal((await s.poll((await s.start()).id)).status, 'success')
  assert.equal((await s.account()).status, 'signed_in')
})

test('登录后在原片段上定位真实格式的 AI 字幕，只跑可见整集片段，凭证不进响应、缓存或课程包', async (t) => {
  const s = await loginFixture(t)
  const course = await s.client.createCourse('线性代数')
  const at = s.handle.ctx.now().toISOString()
  const lessonId = 'L1'
  const titles = ['伴随矩阵', '矩阵方程', '二阶行列式', '同解方程组', '初等变换', '秩的计算']
  const segments: tutor.LessonPlan['segments'] = titles.map((title, i) => ({
    key: `s${i + 1}`, title, goal: '', kind: 'concept', keywords: [title], pointIds: [], family: null,
  }))
  saveSyllabus(s.db, course.id, {
    version: 1,
    chapters: [{ title: '矩阵', lessons: [{ id: lessonId, no: 1, kind: 'basic', title: '矩阵', goal: '', keywords: [], pointIds: [], prereqs: [] }] }],
  }, tutor.pointsHash([]), 'model', at)
  savePlan(s.db, course.id, lessonId, { version: 1, lessonId, segments }, 'model', at)
  const precisions = ['page', 'chapter', 'subtitle', 'page', 'page', 'page'] as const
  for (const [i, seg] of segments.entries()) {
    const bvid = `BV1AAAAAAAA${i + 1}`
    const cid = 101 + i
    const precision = precisions[i]
    const hasTime = precision !== 'page'
    s.fake.add({
      bvid, aid: 200 + i, title: seg.title, owner: { mid: 9, name: '测试老师' }, view: 1000,
      pages: [{ cid, part: seg.title, duration: 600 }],
      subtitles: { [cid]: {
        lan: 'ai-zh', ai: true, webOnly: i === 5,
        body: Array.from({ length: 60 }, (_, j) => ({
          from: j * 10 + 0.25, to: j * 10 + 8.75,
          content: j >= 22 && j <= 26 && i !== 4 ? `下面继续讲${seg.title}。` : '我们现在看这里。',
        })),
      } },
    })
    run(s.db, `INSERT INTO clips (id, course_id, lesson_id, segment_key, segment_title, rank, bvid, page, cid,
      start_sec, end_sec, precision, data_json, origin, hidden, created_at) VALUES (?, ?, ?, ?, ?, 2, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      seg.key, course.id, lessonId, seg.key, seg.title, bvid, i === 5 ? null : cid, hasTime ? 12 : null, hasTime ? 90 : null, precision,
      JSON.stringify({ title: seg.title, upMid: 9, durationSec: 600, reason: '原理由', rankScore: 0.76 }),
      i === 5 ? 'pack' : 'search', i === 3 ? 1 : 0, at,
    )
  }
  await s.client.json('POST', '/api/clips/s1/view', 200)
  const protectedRows = ['s2', 's3', 's4'].map((id) => getClip(s.db, id))
  s.fake.qrCodes = [0]
  const result = await s.poll((await s.start()).id)
  assert.equal(result.status, 'success')
  assert.ok(result.account.relocating)
  await clipSearchesIdle(s.db)
  for (const id of ['s1', 's6']) {
    const clip = getClip(s.db, id)!
    assert.equal(clip.precision, 'subtitle')
    assert.ok(clip.startSec !== null && clip.startSec > 0)
    assert.ok(clip.endSec! > clip.startSec)
    assert.match(clip.playerUrl, new RegExp(`[?&]t=${clip.startSec}&`))
    assert.equal(clip.rank, 2)
    assert.equal(clip.rankScore, 0.76)
    assert.equal(clip.createdAt, at)
  }
  assert.equal(getClip(s.db, 's6')?.cid, 106)
  assert.equal(getClip(s.db, 's6')?.origin, 'pack')
  assert.equal(getClip(s.db, 's1')?.views, 1)
  assert.equal(getClip(s.db, 's5')?.precision, 'page')
  assert.deepEqual(['s2', 's3', 's4'].map((id) => getClip(s.db, id)), protectedRows)
  const cids = s.fake.requests.filter((req) => req.path === '/x/player/wbi/v2').map((req) => new URL(req.url).searchParams.get('cid'))
  assert.deepEqual(cids, ['101', '105', '106'])
  assert.equal(s.fake.count(/\/x\/v2\/subtitle\/web\/view$/), 1)
  assert.equal(s.fake.count(/\/x\/web-interface\/view$/), 1)
  assert.equal(s.fake.count(/\/search\/type$/), 0)
  assert.equal(all(s.db, 'SELECT * FROM llm_calls').length, 0)
  const authorized = s.fake.requests.filter((req) => req.headers.cookie?.includes(FAKE_LOGIN.sessdata))
  assert.deepEqual(new Set(authorized.map((req) => req.path)), new Set(['/x/web-interface/nav', '/x/player/wbi/v2', '/x/v2/subtitle/web/view']))
  noCredentials(JSON.stringify(await s.client.json('GET', `/api/courses/${course.id}/clips?lessonId=${lessonId}`, 200)))
  noCredentials(JSON.stringify(all(s.db, 'SELECT * FROM bili_cache')))
  const pack = await s.client.get(`/api/courses/${course.id}/pack`)
  assert.equal(pack.status, 200)
  const zip = await JSZip.loadAsync(await pack.arrayBuffer())
  assert.match(await zip.file('clips.jsonl')!.async('text'), /"precision":"subtitle"/)
  for (const entry of Object.values(zip.files)) if (!entry.dir) noCredentials(await entry.async('text'))
})
