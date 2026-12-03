import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LlmClient, LlmJsonRequest } from '@exam/core'
import { setup } from '../test-helpers.ts'
import { run } from '../db.ts'
import { BiliClient } from './client.ts'
import { FakeBili } from './fake-bili.ts'
import { Limiter } from './limiter.ts'
import { clipSearchesIdle, lessonTarget, queueClipSearch, searchLessonClips, setBiliClient } from './search.ts'
import { clipMemories, clipViewEffects, exportPackClips, importPackClips, listLessonClips, upEffectsForCourse } from './store.ts'

const SECRET = 'SECRETsess%2C1767225600%2Cabcd%2A51CjBxyz'

/** 讲某个词的字幕：每行 4 秒，第 [a, b) 行每两行提一次 word */
function subs(n: number, a: number, b: number, word: string) {
  const body = []
  for (let i = 0; i < n; i++) {
    const content = i >= a && i < b && i % 2 === 0 ? `这里用${word}来算。` : i % 7 === 6 ? '好，我们继续。' : '大家看黑板上这一步'
    body.push({ from: i * 4.2, to: i * 4.2 + 4, content })
  }
  return body
}

function catalog(): FakeBili {
  const bili = new FakeBili()
  // 整套课：多 P，按分 P 匹配；1.4 有 CC 字幕
  bili.add({
    bvid: 'BV1AAAAAAAAA',
    title: '《线性代数》教学视频 全集',
    owner: { mid: 1001, name: '甲老师' },
    view: 9_000_000,
    pages: [
      { cid: 11, part: '1.1 二阶三阶行列式', duration: 1700 },
      { cid: 12, part: '1.2 n阶行列式', duration: 2500 },
      { cid: 13, part: '1.3 行列式的性质', duration: 2400 },
      { cid: 14, part: '1.4 行列式按行（列）展开', duration: 2600 },
      { cid: 15, part: '2.1 矩阵的概念', duration: 1200 },
      { cid: 16, part: '5.1 特征值与特征向量', duration: 3000 },
    ],
    subtitles: { 14: { lan: 'zh-CN', body: subs(400, 150, 230, '代数余子式') } },
  })
  // 单 P，有章节
  bili.add({
    bvid: 'BV1BBBBBBBBB',
    title: '行列式计算技巧合集',
    owner: { mid: 1002, name: '乙老师' },
    view: 300_000,
    pages: [{ cid: 21, part: '1650000000.mp4', duration: 1900 }],
    tag: '线性代数,范德蒙德行列式,爪形行列式',
    viewPoints: {
      21: [
        { from: 0, to: 90, content: '二阶行列式' },
        { from: 90, to: 999, content: '三角形法' },
        { from: 999, to: 1465, content: '范德蒙德行列式' },
        { from: 1465, to: 1900, content: '爪形行列式' },
      ],
    },
  })
  // 单 P，有 CC 字幕：按行展开
  bili.add({
    bvid: 'BV1CCCCCCCCC',
    title: '代数余子式与按行展开 一节课讲透',
    owner: { mid: 1003, name: '丙老师' },
    view: 50_000,
    pages: [{ cid: 31, part: '代数余子式与按行展开 一节课讲透', duration: 1500 }],
    subtitles: { 31: { lan: 'zh-CN', body: subs(300, 40, 120, '代数余子式') } },
  })
  // 充电专属：不该出现
  bili.add({
    bvid: 'BV1DDDDDDDDD',
    title: '范德蒙德行列式 充电专享',
    owner: { mid: 1004, name: '丁老师' },
    view: 1_000_000,
    pages: [{ cid: 41, part: 'x', duration: 900 }],
    restricted: true,
  })
  return bili
}

const PLAN = {
  version: 1,
  lessonId: 'L2',
  segments: [
    { key: 's1', title: '行列式的性质', goal: '会用性质化简', kind: 'concept', keywords: ['行列式的性质', '转置'], pointIds: ['kp_a'], family: null },
    { key: 's2', title: '按行展开', goal: '会按一行展开', kind: 'steps', keywords: ['代数余子式', '按行展开'], pointIds: ['kp_b'], family: null },
    { key: 's3', title: '范德蒙德行列式', goal: '记住公式', kind: 'memorize', keywords: ['范德蒙德'], pointIds: ['kp_a'], family: null },
  ],
}

const SYLLABUS = {
  version: 1,
  chapters: [
    {
      title: '行列式',
      lessons: [
        { id: 'L1', no: 1, title: '二阶和三阶行列式', kind: 'basic', pointIds: [], prereqs: [], goal: '', keywords: ['对角线法则'] },
        { id: 'L2', no: 2, title: '行列式的计算', kind: 'exam', pointIds: ['kp_a', 'kp_b'], prereqs: ['L1'], goal: '', keywords: ['行列式'] },
      ],
    },
  ],
}

async function prepared(o: { llm?: LlmClient | null } = {}) {
  const s = await setup({ llm: null, now: () => new Date('2026-12-01T10:00:00Z') })
  const course = await s.client.createCourse('线性代数')
  const db = s.handle.ctx.db
  const at = '2026-12-01T10:00:00Z'
  run(db, 'INSERT INTO syllabus (course_id, json, points_hash, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', course.id, JSON.stringify(SYLLABUS), 'h', 'model', at, at)
  run(db, 'INSERT INTO lesson_plans (course_id, lesson_id, json, origin, created_at) VALUES (?, ?, ?, ?, ?)', course.id, 'L2', JSON.stringify(PLAN), 'model', at)
  const bili = catalog()
  const client = new BiliClient({ db, fetchImpl: bili.fetch, limiter: new Limiter(0), now: s.handle.ctx.now, loginSessdata: () => null })
  setBiliClient(s.handle.ctx, client)
  if (o.llm !== undefined) s.handle.ctx.setLlm(o.llm)
  return { ...s, course, db, bili, bc: client }
}

test('读课程表和分段计划；没有计划时整节课当一段', async () => {
  const { db, course, cleanup } = await prepared()
  const t = lessonTarget(db, course.id, 'L2')!
  assert.equal(t.courseName, '线性代数')
  assert.equal(t.lesson.title, '行列式的计算')
  assert.deepEqual(t.segments.map((s) => s.key), ['s1', 's2', 's3'])
  assert.ok(t.fromPlan)
  const t1 = lessonTarget(db, course.id, 'L1')!
  assert.equal(t1.fromPlan, false)
  assert.deepEqual(t1.segments, [{ key: 'lesson', title: '二阶和三阶行列式', goal: '', kind: 'concept', keywords: ['对角线法则'], pointIds: [] }])
  assert.equal(lessonTarget(db, course.id, 'nope'), null)
  assert.equal(lessonTarget(db, 'no-course', 'L2'), null)
  await cleanup()
})

test('找片段：整套课按分 P 到集、章节到时间、CC 字幕到时间；充电视频不选', async () => {
  const { db, course, bc, cleanup } = await prepared()
  const t = lessonTarget(db, course.id, 'L2')!
  const stats = await searchLessonClips(db, bc, course.id, t)
  const clips = listLessonClips(db, course.id, 'L2')
  const by = (k: string) => clips.filter((c) => c.segmentKey === k)

  const s1 = by('s1')
  assert.equal(s1[0].bvid, 'BV1AAAAAAAAA')
  assert.equal(s1[0].page, 3)
  assert.equal(s1[0].precision, 'page')
  assert.equal(s1[0].startSec, null)
  assert.equal(s1[0].partTitle, '1.3 行列式的性质')
  assert.equal(s1[0].series, true)
  assert.match(s1[0].reason, /^分 P 标题『1\.3 行列式的性质』对应这一段/)
  assert.equal(s1[0].playerUrl, 'https://player.bilibili.com/player.html?bvid=BV1AAAAAAAAA&p=3&autoplay=0')
  assert.equal(s1[0].webUrl, 'https://www.bilibili.com/video/BV1AAAAAAAAA?p=3')

  const s2 = by('s2')
  assert.ok(s2.length >= 2)
  assert.ok(s2.every((c) => c.precision === 'subtitle'), JSON.stringify(s2.map((c) => [c.bvid, c.precision])))
  const series = s2.find((c) => c.bvid === 'BV1AAAAAAAAA')!
  assert.equal(series.page, 4)
  // 第 150–230 行讲代数余子式：约 630–966 秒
  assert.ok(series.startSec! >= 600 && series.endSec! <= 1000, `${series.startSec}-${series.endSec}`)
  assert.ok(series.hits.includes('代数余子式'))
  assert.ok(series.excerpt?.includes('代数余子式'))
  assert.match(series.reason, /^字幕里 \d+:\d\d–\d+:\d\d 集中讲到「代数余子式」/)
  assert.equal(series.playerUrl, `https://player.bilibili.com/player.html?bvid=BV1AAAAAAAAA&p=4&t=${series.startSec}&autoplay=0`)
  assert.equal(series.reasonBy, 'template')

  const s3 = by('s3')
  assert.equal(s3[0].bvid, 'BV1BBBBBBBBB')
  assert.equal(s3[0].precision, 'chapter')
  assert.equal(s3[0].startSec, 999)
  assert.equal(s3[0].endSec, 1465)
  assert.equal(s3[0].chapterTitle, '范德蒙德行列式')
  assert.equal(s3[0].partTitle, null, '单 P 的文件名不当分 P 标题')
  assert.ok(!clips.some((c) => c.bvid === 'BV1DDDDDDDDD'))
  for (const c of clips) assert.deepEqual(c.pointIds, PLAN.segments.find((s) => s.key === c.segmentKey)!.pointIds)

  // 每段最多 3 个、同一视频只一个
  for (const k of ['s1', 's2', 's3']) {
    const list = by(k)
    assert.ok(list.length <= 3)
    assert.equal(new Set(list.map((c) => c.bvid)).size, list.length)
    assert.deepEqual(list.map((c) => c.rank), list.map((_, i) => i + 1))
  }
  assert.equal(stats.segmentsWithClips, 3)
  assert.ok(stats.precision.subtitle >= 2 && stats.precision.chapter >= 1 && stats.precision.page >= 1)
  assert.deepEqual(stats.errors, [])
  await cleanup()
})

test('排队：后台跑、状态落库；找过不重跑，force 才重跑；隐藏的不再出现', async () => {
  const { db, course, bili, handle, cleanup } = await prepared()
  const ctx = handle.ctx
  const q1 = queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2' })
  assert.equal(q1.status, 'running')
  assert.equal(q1.started, true)
  const q2 = queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2' })
  assert.equal(q2.started, false, '同一节课同时只跑一个')
  await clipSearchesIdle(db)
  const row = db.prepare('SELECT status, plan_hash, stats_json FROM clip_searches WHERE lesson_id = ?').get('L2') as { status: string; plan_hash: string; stats_json: string }
  assert.equal(row.status, 'done')
  assert.ok(JSON.parse(row.stats_json).saved > 0)
  const n = bili.requests.length
  const q3 = queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2' })
  assert.deepEqual(q3, { status: 'done', started: false })
  assert.equal(bili.requests.length, n)

  // 隐藏 s3 的第一个，force 重跑后它不回来，其余片段 id 沿用
  const before = listLessonClips(db, course.id, 'L2')
  const hide = before.find((c) => c.segmentKey === 's3')!
  run(db, 'UPDATE clips SET hidden = 1 WHERE id = ?', hide.id)
  const q4 = queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2', force: true })
  assert.equal(q4.started, true)
  await clipSearchesIdle(db)
  const after = listLessonClips(db, course.id, 'L2')
  assert.ok(!after.some((c) => c.segmentKey === 's3' && c.bvid === hide.bvid))
  const s1Before = before.find((c) => c.segmentKey === 's1')!
  assert.equal(after.find((c) => c.segmentKey === 's1' && c.bvid === s1Before.bvid)?.id, s1Before.id)
  assert.equal(listLessonClips(db, course.id, 'L2', { includeHidden: true }).filter((c) => c.hidden).length, 1)

  // 计划变了：不 force 也重跑
  const plan2 = { ...PLAN, segments: PLAN.segments.slice(0, 2) }
  run(db, 'UPDATE lesson_plans SET json = ? WHERE lesson_id = ?', JSON.stringify(plan2), 'L2')
  assert.equal(queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2' }).started, true)
  await clipSearchesIdle(db)
  await cleanup()
})

test('B 站连不上：状态 failed、不抛到外面，原来的片段保留；10 分钟内不自动重试', async () => {
  const { db, course, bili, handle, cleanup } = await prepared()
  const ctx = handle.ctx
  queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2' })
  await clipSearchesIdle(db)
  const kept = listLessonClips(db, course.id, 'L2').length
  assert.ok(kept > 0)
  bili.failNext.push({ path: /./, kind: '500', times: 1000 })
  // 缓存会让搜索直接命中，换一个新客户端、清掉缓存模拟「全都要重新请求」
  run(db, 'DELETE FROM bili_cache')
  queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2', force: true })
  await clipSearchesIdle(db)
  const row = db.prepare('SELECT status, error FROM clip_searches WHERE lesson_id = ?').get('L2') as { status: string; error: string }
  assert.equal(row.status, 'failed')
  assert.match(row.error, /B 站|连不上/)
  assert.equal(listLessonClips(db, course.id, 'L2').length, kept, '失败时不清掉原来的片段')
  assert.deepEqual(queueClipSearch(ctx, { courseId: course.id, lessonId: 'L2' }), { status: 'failed', started: false })
  await cleanup()
})

test('有字幕的候选够两个时用模型重排并写理由；模型失败退回模板', async () => {
  const calls: LlmJsonRequest<unknown>[] = []
  const llm: LlmClient = {
    async chatJson<T>(req: LlmJsonRequest<T>) {
      calls.push(req as LlmJsonRequest<unknown>)
      const ids = [...req.user.toString().matchAll(/^(c\d+)　/gm)].map((m) => m[1]).reverse()
      return {
        data: req.validate({ ranked: ids.map((id) => ({ id, reason: `${id} 的字幕讲了代数余子式的定义和按行展开` })) }),
        usage: { promptTokens: 300, completionTokens: 60, model: 'fake' },
        cached: false,
        costYuan: 0.0004,
      }
    },
  }
  const { db, course, handle, cleanup } = await prepared({ llm })
  queueClipSearch(handle.ctx, { courseId: course.id, lessonId: 'L2' })
  await clipSearchesIdle(db)
  assert.equal(calls.length, 1, '只有 s2 有两个带字幕的候选')
  assert.equal(calls[0].step, 'clip_rank')
  assert.equal(calls[0].promptVersion, 'clip-rank-v2')
  const s2 = listLessonClips(db, course.id, 'L2').filter((c) => c.segmentKey === 's2')
  assert.ok(s2.every((c) => c.reasonBy === 'model'))
  assert.match(s2[0].reason, /字幕讲了代数余子式/)
  const logged = db.prepare("SELECT COUNT(*) AS n, SUM(cost_yuan) AS cost FROM llm_calls WHERE step = 'clip_rank'").get() as { n: number; cost: number }
  assert.equal(logged.n, 1)
  assert.equal(logged.cost, 0.0004)
  await cleanup()

  const bad: LlmClient = {
    async chatJson() {
      throw new Error('花费超过上限')
    },
  }
  const p2 = await prepared({ llm: bad })
  queueClipSearch(p2.handle.ctx, { courseId: p2.course.id, lessonId: 'L2' })
  await clipSearchesIdle(p2.db)
  const list = listLessonClips(p2.db, p2.course.id, 'L2')
  assert.ok(list.length > 0)
  assert.ok(list.every((c) => c.reasonBy === 'template'))
  await p2.cleanup()
})

test('登录 cookie 设置后，AI 字幕也能定位时间', async () => {
  const { db, course, bili, handle, cleanup } = await prepared()
  // 把整套课 1.3 换成只有 AI 字幕
  bili.videos.get('BV1AAAAAAAAA')!.subtitles![13] = { lan: 'ai-zh', ai: true, body: subs(400, 40, 120, '行列式的性质') }
  const bc = new BiliClient({ db, fetchImpl: bili.fetch, limiter: new Limiter(0), loginSessdata: () => SECRET })
  setBiliClient(handle.ctx, bc)
  run(db, "INSERT INTO meta (key, value) VALUES ('bili_login_sessdata', ?)", SECRET)
  queueClipSearch(handle.ctx, { courseId: course.id, lessonId: 'L2' })
  await clipSearchesIdle(db)
  const s1 = listLessonClips(db, course.id, 'L2').find((c) => c.segmentKey === 's1' && c.bvid === 'BV1AAAAAAAAA')!
  assert.equal(s1.precision, 'subtitle')
  assert.ok(s1.startSec! >= 150)
  for (const r of bili.requests) if (r.path !== '/x/player/wbi/v2') assert.ok(!(r.headers.cookie ?? '').includes(SECRET), r.path)
  await cleanup()
})

test('效果：看过之后 2 小时内的作答算到片段上，写成记忆；UP 主效果分进排序', async () => {
  const { db, course, handle, cleanup } = await prepared()
  queueClipSearch(handle.ctx, { courseId: course.id, lessonId: 'L2' })
  await clipSearchesIdle(db)
  const clip = listLessonClips(db, course.id, 'L2').find((c) => c.segmentKey === 's2')!
  run(
    db,
    `INSERT INTO clip_views (clip_id, course_id, lesson_id, segment_key, bvid, page, up_mid, up_name, label, point_ids, at, seconds)
     VALUES (?, ?, 'L2', 's2', ?, ?, ?, ?, ?, ?, '2026-12-01T10:00:00.000Z', 300)`,
    clip.id, course.id, clip.bvid, clip.page, clip.upMid, clip.upName, '1.4 行列式按行（列）展开', JSON.stringify(['kp_b']),
  )
  const att = (id: string, pid: string, at: string, ok: boolean) =>
    run(db, 'INSERT INTO attempts (id, course_id, point_id, question_id, at, correct, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)', id, course.id, pid, 'q1', at, ok ? 1 : 0, '{}')
  att('a1', 'kp_b', '2026-12-01T10:20:00.000Z', true)
  att('a2', 'kp_b', '2026-12-01T11:00:00.000Z', true)
  att('a3', 'kp_b', '2026-12-01T13:00:00.000Z', false) // 超过 2 小时
  att('a4', 'kp_a', '2026-12-01T10:30:00.000Z', false) // 别的考点
  att('a5', 'kp_b', '2026-12-01T09:00:00.000Z', false) // 看之前
  const eff = clipViewEffects(db, course.id)
  assert.equal(eff.length, 1)
  assert.equal(eff[0].correct, 2)
  assert.equal(eff[0].wrong, 0)
  const mem = clipMemories(db, course.id, { pointIds: ['kp_b'] })
  assert.equal(mem.length, 1)
  assert.equal(mem[0].text, `看了 ${clip.upName} 讲的『1.4 行列式按行（列）展开』后，复测做对 2 次`)
  assert.deepEqual(clipMemories(db, course.id, { pointIds: ['kp_x'] }), [])
  assert.equal(upEffectsForCourse(db, course.id).get(clip.upMid!), 0.667)
  await cleanup()
})

test('课程包：导出公开层、导入时逐条校验', async () => {
  const { db, course, handle, cleanup } = await prepared()
  queueClipSearch(handle.ctx, { courseId: course.id, lessonId: 'L2' })
  await clipSearchesIdle(db)
  const out = exportPackClips(db, course.id)
  assert.ok(out.length > 0)
  assert.ok(out.every((c) => !('excerpt' in c) && !('hidden' in c)))
  const course2 = await handle.ctx.db.prepare('SELECT id FROM courses').get()
  assert.ok(course2)
  const n = importPackClips(db, course.id, [...out, { bvid: 'javascript:alert(1)', page: 1, lessonId: 'L2', segmentKey: 's1' }, { bvid: 'BV1AAAAAAAAA', page: 0, lessonId: 'L2', segmentKey: 's1' }], '2026-12-02T00:00:00Z')
  assert.equal(n, out.length)
  const list = listLessonClips(db, course.id, 'L2')
  assert.ok(list.some((c) => c.origin === 'pack'))
  // 同一段里课程包的排在搜索的前面
  const s1 = list.filter((c) => c.segmentKey === 's1')
  assert.equal(s1[0].origin, 'pack')
  await cleanup()
})
