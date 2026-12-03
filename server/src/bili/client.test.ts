import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDb } from '../db.ts'
import { BiliClient, BiliError, parseDuration, safeSubtitleUrl } from './client.ts'
import { FakeBili, IMG_KEY, SUB_KEY } from './fake-bili.ts'
import { Limiter } from './limiter.ts'
import { mixinKey, signQuery } from './wbi.ts'
import { parseLoginCookie } from './cookie.ts'

const SECRET = 'SECRETsess%2C1767225600%2Cabcd%2A51CjBxyz'

function fixture() {
  const bili = new FakeBili()
  bili.add({
    bvid: 'BV1eY4y1W7Gd',
    title: '《线性代数》精讲课程',
    owner: { mid: 661141753, name: '某老师课堂' },
    view: 7000000,
    pages: [
      { cid: 101, part: '1.1-行列式的概念', duration: 2297 },
      { cid: 102, part: '1.2-行列式的性质', duration: 2105 },
    ],
    viewPoints: { 101: [{ from: 0, to: 300, content: '二阶行列式' }] },
    subtitles: { 102: { lan: 'ai-zh', ai: true, body: [{ from: 0, to: 3, content: '行列式的性质' }] } },
  })
  return bili
}

function client(bili: FakeBili, o: Partial<ConstructorParameters<typeof BiliClient>[0]> = {}) {
  return new BiliClient({ fetchImpl: bili.fetch, limiter: new Limiter(0), timeoutMs: 1000, ...o })
}

test('WBI 签名：和公开的测试向量一致', () => {
  const m = mixinKey(IMG_KEY, SUB_KEY)
  assert.equal(m, 'ea1db124af3c7062474693fa704f4ff8')
  assert.equal(signQuery({ foo: '114', bar: '514', zab: 1919810 }, m, 1702204169), 'bar=514&foo=114&wts=1702204169&zab=1919810&w_rid=8f6f2b5b3d485fe1886cec6a0be8c5d4')
  // 值里的 !'()* 去掉后再签；空格编码成 %20
  assert.ok(signQuery({ keyword: "a b!'()*" }, m, 1).startsWith('keyword=a%20b&wts=1&w_rid='))
})

test('搜索：先取访客 cookie 和签名 key，带 UA、Referer、Cookie；结果只留普通视频', async () => {
  const bili = fixture()
  const c = client(bili, { now: () => new Date(1702204169 * 1000) })
  const r = await c.searchVideos('线性代数 行列式')
  assert.equal(r.length, 1)
  assert.equal(r[0].bvid, 'BV1eY4y1W7Gd')
  assert.equal(r[0].title, '《线性代数》精讲课程')
  assert.equal(r[0].durationSec, 2297 + 2105)
  assert.equal(r[0].play, 7000000)
  const s = bili.requests.find((x) => x.path.endsWith('/search/type'))!
  assert.match(s.headers['user-agent'], /Mozilla\/5\.0/)
  assert.equal(s.headers.referer, 'https://www.bilibili.com/')
  assert.match(s.headers.cookie, /^buvid3=FAKE-BUVID3-1-infoc; buvid4=FAKE-BUVID4-1$/)
  // 签名：按同样的参数和时间重算一遍
  const u = new URL(s.url)
  const expect = signQuery({ search_type: 'video', keyword: '线性代数 行列式', page: 1 }, mixinKey(IMG_KEY, SUB_KEY), 1702204169)
  assert.equal(u.search.slice(1), expect)
  assert.equal(bili.spiCount, 1)
  assert.equal(bili.count(/\/nav$/), 1)
  // 第二次搜别的：cookie 和 key 都从内存拿
  await c.searchVideos('别的')
  assert.equal(bili.spiCount, 1)
  assert.equal(bili.count(/\/nav$/), 1)
})

test('412：换一个访客 cookie 再试一次就过', async () => {
  const bili = fixture()
  const c = client(bili)
  await c.videoInfo('BV1eY4y1W7Gd')
  assert.equal(bili.spiCount, 1)
  bili.blockBuvid = 'FAKE-BUVID3-1-infoc'
  const r = await c.searchVideos('行列式')
  assert.equal(r.length, 1)
  assert.equal(bili.spiCount, 2)
  // 第一次是取签名 key 的 nav 被拦（旧 cookie），换 cookie 后 nav 和搜索都过
  const navs = bili.requests.filter((x) => x.path.endsWith('/nav'))
  assert.equal(navs.length, 2)
  assert.match(navs[0].headers.cookie, /buvid3=FAKE-BUVID3-1-infoc/)
  const searches = bili.requests.filter((x) => x.path.endsWith('/search/type'))
  assert.equal(searches.length, 1)
  assert.match(searches[0].headers.cookie, /buvid3=FAKE-BUVID3-2-infoc/)
  assert.equal(c.stats.blocked, 1)
  // 搜索本身被拦（cookie 已过 nav）：同样换一次
  bili.blockBuvid = 'FAKE-BUVID3-2-infoc'
  assert.equal((await c.searchVideos('行列式 性质')).length, 1)
  assert.equal(bili.spiCount, 3)
  const last = bili.requests.filter((x) => x.path.endsWith('/search/type')).at(-1)!
  assert.match(last.headers.cookie, /buvid3=FAKE-BUVID3-3-infoc/)
})

test('code -412（JSON 里）同样换 cookie；一直被拦就报错', async () => {
  const bili = fixture()
  const c = client(bili)
  bili.failNext.push({ path: /\/view$/, kind: 'code-412', times: 1 })
  const v = await c.videoInfo('BV1eY4y1W7Gd')
  assert.equal(v.pageCount, 2)
  assert.equal(bili.spiCount, 2)

  bili.failNext.push({ path: /\/search\/type$/, kind: '412', times: 5 })
  await assert.rejects(c.searchVideos('新的关键词'), (e: unknown) => e instanceof BiliError && e.kind === 'blocked' && /换了访客身份仍然不行/.test(e.message))
  assert.equal(bili.count(/\/search\/type$/), 2, '只重试一次')
})

test('风控软拦截（code 0 但只有 v_voucher）：换 cookie 重试；空结果不缓存', async () => {
  const bili = fixture()
  const db = openDb(':memory:')
  const c = client(bili, { db })
  await c.videoInfo('BV1eY4y1W7Gd')
  bili.failNext.push({ path: /\/search\/type$/, kind: 'voucher', times: 1 })
  const r = await c.searchVideos('行列式')
  assert.equal(r.length, 1)
  assert.equal(bili.spiCount, 2)
  assert.equal(c.stats.blocked, 1)
  // 两次都被软拦截：报 blocked，不缓存
  bili.failNext.push({ path: /\/search\/type$/, kind: 'voucher', times: 2 })
  await assert.rejects(c.searchVideos('特征值'), (e: unknown) => e instanceof BiliError && e.kind === 'blocked')
  // 真的没结果：返回空数组，但不缓存（下次还会再搜）
  const none = await c.searchVideos('完全不相关的词')
  assert.deepEqual(none, [])
  const n = bili.count(/\/search\/type$/)
  await c.searchVideos('完全不相关的词')
  assert.equal(bili.count(/\/search\/type$/), n + 1)
  const rows = db.prepare("SELECT key FROM bili_cache WHERE key LIKE 'v1:search:%'").all() as { key: string }[]
  assert.deepEqual(rows.map((x) => x.key), ['v1:search:行列式:1'])
  db.close()
})

test('限速：同一时间只有一个请求，相邻请求间隔 ≥ intervalMs', async () => {
  const bili = fixture()
  let inflight = 0
  let maxInflight = 0
  const starts: number[] = []
  const ends: number[] = []
  const slow: typeof fetch = async (input, init) => {
    inflight++
    maxInflight = Math.max(maxInflight, inflight)
    starts.push(Date.now())
    await new Promise((r) => setTimeout(r, 15))
    try {
      return await bili.fetch(input, init)
    } finally {
      inflight--
      ends.push(Date.now())
    }
  }
  const c = new BiliClient({ fetchImpl: slow, limiter: new Limiter(60), timeoutMs: 2000 })
  await Promise.all([c.videoInfo('BV1eY4y1W7Gd'), c.playerInfo('BV1eY4y1W7Gd', 101), c.searchVideos('行列式')])
  assert.equal(maxInflight, 1)
  assert.ok(starts.length >= 4)
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - ends[i - 1] >= 55, `第 ${i} 个请求和上一个只隔了 ${starts[i] - ends[i - 1]} ms`)
})

test('限速器：用假时钟算等待时间', async () => {
  let now = 1000
  const sleeps: number[] = []
  const lim = new Limiter(1000, {
    clock: () => now,
    sleep: async (ms) => {
      sleeps.push(ms)
      now += ms
    },
  })
  await lim.run(async () => {
    now += 200
  })
  await lim.run(async () => {
    now += 100
  })
  now += 300
  await lim.run(async () => undefined)
  assert.deepEqual(sleeps, [1000, 700])
  // 前一个失败也不影响后面排队
  await assert.rejects(lim.run(async () => Promise.reject(new Error('x'))))
  await lim.run(async () => undefined)
})

test('缓存：结果存 bili_cache，7 天内不再请求，过期重新取', async () => {
  const bili = fixture()
  const db = openDb(':memory:')
  let now = new Date('2026-12-01T00:00:00Z')
  const c = client(bili, { db, now: () => now })
  const a = await c.videoInfo('BV1eY4y1W7Gd')
  const n1 = bili.count(/\/view$/)
  const b = await c.videoInfo('BV1eY4y1W7Gd')
  assert.deepEqual(a, b)
  assert.equal(bili.count(/\/view$/), n1)
  assert.equal(c.stats.cacheHits, 1)
  // 另一个客户端（重启后）也能命中
  const c2 = client(bili, { db, now: () => now })
  await c2.videoInfo('BV1eY4y1W7Gd')
  assert.equal(bili.count(/\/view$/), n1)
  now = new Date('2026-12-08T00:00:01Z')
  await c.videoInfo('BV1eY4y1W7Gd')
  assert.equal(bili.count(/\/view$/), n1 + 1)
  // 缓存里只有挑出来的字段
  const row = db.prepare("SELECT json FROM bili_cache WHERE key LIKE 'v1:view:%'").get() as { json: string }
  assert.deepEqual(Object.keys(JSON.parse(row.json)).sort(), ['bvid', 'durationSec', 'owner', 'pageCount', 'pages', 'playCount', 'restricted', 'season', 'title'])
  db.close()
})

test('超时：fetch 不响应时按超时报错，队列不会卡住', async () => {
  const bili = fixture()
  const c = client(bili, { timeoutMs: 50 })
  await c.videoInfo('BV1eY4y1W7Gd')
  bili.failNext.push({ path: /\/player\/wbi\/v2$/, kind: 'hang', times: 1 })
  const t0 = Date.now()
  await assert.rejects(c.playerInfo('BV1eY4y1W7Gd', 101), (e: unknown) => e instanceof BiliError && e.kind === 'timeout')
  assert.ok(Date.now() - t0 < 1000)
  // 不理会 abort 的 fetch 也会超时
  const never: typeof fetch = () => new Promise(() => undefined)
  const c2 = new BiliClient({ fetchImpl: never, limiter: new Limiter(0), timeoutMs: 30 })
  await assert.rejects(c2.videoInfo('BV1eY4y1W7Gd'), (e: unknown) => e instanceof BiliError && e.kind === 'timeout')
  // 之后的请求照常
  const p = await c.playerInfo('BV1eY4y1W7Gd', 101)
  assert.equal(p.viewPoints.length, 1)
})

test('登录 cookie：只发给播放器信息接口，错误信息里不带', async () => {
  const bili = fixture()
  const c = client(bili, { loginSessdata: () => SECRET })
  await c.searchVideos('行列式')
  await c.videoInfo('BV1eY4y1W7Gd')
  const guest = await c.playerInfo('BV1eY4y1W7Gd', 102)
  assert.equal(guest.subtitles.length, 0, '不要求登录时不带 SESSDATA，也就没有 AI 字幕')
  const p = await c.playerInfo('BV1eY4y1W7Gd', 102, { login: true })
  assert.equal(p.withLogin, true)
  assert.equal(p.subtitles.length, 1)
  assert.equal(p.subtitles[0].ai, true)
  assert.equal(new URL(p.subtitles[0].url).pathname, '/bfs/ai_subtitle/prod/BV1eY4y1W7Gd-102')
  assert.ok(new URL(p.subtitles[0].url).searchParams.has('auth_key'))
  const lines = await c.subtitleLines('BV1eY4y1W7Gd', 102, p.subtitles[0])
  assert.deepEqual(lines, [{ from: 0, to: 3, content: '行列式的性质' }])
  for (const r of bili.requests) {
    const has = (r.headers.cookie ?? '').includes(SECRET)
    if (r.path === '/x/player/wbi/v2' && r.url.includes('cid=102') && r === bili.requests.filter((x) => x.path === '/x/player/wbi/v2').at(-1)) assert.ok(has, '播放器信息（登录）要带')
    else assert.ok(!has, `${r.path} 不该带登录 cookie`)
  }
  const sub = bili.requests.find((r) => r.path.startsWith('/bfs/ai_subtitle/'))!
  assert.equal(sub.headers.cookie, undefined, '字幕 CDN 不带任何 cookie')
  // 返回的结构里没有账号信息
  assert.ok(!JSON.stringify(p).includes('某个用户'))

  // 出错：网络错误的原始信息里有 cookie，也不能带出来
  bili.failNext.push({ path: /\/player\/wbi\/v2$/, kind: 'throw', times: 1 })
  await assert.rejects(c.playerInfo('BV1eY4y1W7Gd', 101, { login: true }), (e: unknown) => {
    assert.ok(e instanceof BiliError)
    assert.equal(e.kind, 'network')
    assert.ok(!e.message.includes(SECRET) && !e.message.includes('SESSDATA') && !e.message.includes('buvid'))
    assert.ok(!String(e.stack).includes(SECRET))
    return true
  })
  bili.failNext.push({ path: /\/player\/wbi\/v2$/, kind: '500', times: 1 })
  await assert.rejects(c.playerInfo('BV1eY4y1W7Gd', 999, { login: true }), (e: unknown) => e instanceof BiliError && e.kind === 'http' && !e.message.includes(SECRET))
})

test('接口出错：code 不是 0 时报中文错误；bvid 不合法直接拒绝', async () => {
  const bili = fixture()
  const c = client(bili)
  await assert.rejects(c.videoInfo('BV1xx411c7mD'), (e: unknown) => e instanceof BiliError && e.kind === 'api' && /视频详情，-404/.test(e.message))
  await assert.rejects(c.videoInfo('BV1"><x'), (e: unknown) => e instanceof BiliError && e.kind === 'parse')
  await assert.rejects(c.playerInfo('BV1eY4y1W7Gd', -1), BiliError)
})

test('字幕地址白名单、时长解析、登录 cookie 解析', () => {
  assert.equal(safeSubtitleUrl('//aisubtitle.hdslb.com/bfs/ai_subtitle/x.json?auth_key=1'), 'https://aisubtitle.hdslb.com/bfs/ai_subtitle/x.json?auth_key=1')
  assert.equal(safeSubtitleUrl('http://i0.hdslb.com/bfs/subtitle/a.json'), 'https://i0.hdslb.com/bfs/subtitle/a.json')
  assert.equal(safeSubtitleUrl('https://evil.com/a.json'), null)
  assert.equal(safeSubtitleUrl('https://hdslb.com.evil.com/a.json'), null)
  assert.equal(safeSubtitleUrl('https://u:p@i0.hdslb.com/a.json'), null)
  assert.equal(safeSubtitleUrl('javascript:alert(1)'), null)
  assert.equal(safeSubtitleUrl('file:///etc/passwd'), null)
  assert.equal(parseDuration('857:59'), 857 * 60 + 59)
  assert.equal(parseDuration('1:02:03'), 3723)
  assert.equal(parseDuration(42), 42)
  assert.equal(parseDuration('abc'), null)
  assert.equal(parseLoginCookie(`buvid3=x; SESSDATA=${SECRET}; bili_jct=abc`), SECRET)
  assert.equal(parseLoginCookie(`Cookie: SESSDATA="${SECRET}"`), SECRET)
  assert.equal(parseLoginCookie(SECRET), SECRET)
  assert.equal(parseLoginCookie('buvid3=x; bili_jct=abc'), null)
  assert.equal(parseLoginCookie('SESSDATA=abc\r\nX-Evil: 1'), null)
  assert.equal(parseLoginCookie('short'), null)
  assert.equal(parseLoginCookie(123), null)
})
