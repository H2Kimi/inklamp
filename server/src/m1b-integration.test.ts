/**
 * M1-B 后端整合：课堂 × B 站片段 × 记忆 × 课程包 × 计划。全部用假模型和假 B 站，不花钱、不联网。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { llm as llmMod, math } from '@exam/core'
import type { LlmJsonRequest } from '@exam/core'
import { FakeLlm, PAPER_A, PAPER_B, PAPER_C, analyzedCourse, setup } from './test-helpers.ts'
import type { TestClient } from './test-helpers.ts'
import { BiliClient } from './bili/client.ts'
import { FakeBili } from './bili/fake-bili.ts'
import { Limiter } from './bili/limiter.ts'
import { setBiliClient } from './bili/search.ts'
import { orderSegmentClips } from './bili/index.ts'
import { backgroundIdle } from './lessons/prefetch.ts'

process.env.TZ = 'Asia/Shanghai'

/* ============================== 假模型 ============================== */

class Fake extends FakeLlm {
  /** 分段计划调用前等一下（测预取和开课同时要计划） */
  planGate: Promise<void> | null = null

  override async chatJson<T>(req: LlmJsonRequest<T>) {
    const user = typeof req.user === 'string' ? req.user : ''
    let raw: unknown
    if (req.step === 'syllabus') {
      const refs = [...user.matchAll(/^(P\d+) (.+?)(?:（又称[^）]*）)?｜/gm)].map((m) => ({ ref: m[1], name: m[2] }))
      const lessons: object[] = [{ ref: 'L1', title: '矩阵的初等变换', kind: 'basic', points: [], prereqs: [], goal: '会做初等行变换', keywords: ['初等行变换'] }]
      refs.forEach((p, i) =>
        lessons.push({ ref: `L${i + 2}`, title: p.name, kind: 'exam', points: [p.ref], prereqs: [`L${i + 1}`], goal: `会做${p.name}`, keywords: [p.name] }),
      )
      raw = { chapters: [{ title: '第一章', lessons: lessons.slice(0, 2) }, { title: '第二章', lessons: lessons.slice(2) }] }
    } else if (req.step === 'lesson_plan') {
      if (this.planGate) await this.planGate
      const pts = [...user.matchAll(/^(P\d+) (\S+)/gm)].map((m) => ({ ref: m[1], name: m[2] }))
      raw = {
        segments: [
          { title: '从一个具体例子开始', goal: '看懂例子', kind: 'concept', keywords: ['例子'], points: [] },
          { title: pts[0] ? `${pts[0].name}的解法` : '基本做法', goal: '会算', kind: 'steps', keywords: ['解法'], points: pts.map((p) => p.ref) },
          { title: '常见错误', goal: '避开常见错误', kind: 'memorize', keywords: ['错误'], points: [] },
        ],
      }
    } else if (req.step === 'lesson_finish') {
      raw = { summary: ['先移项再求逆', '先判断可逆'], performance: '还行', facts: [], questions: [], answered: [] }
    } else return super.chatJson(req)
    this.calls.push({ step: req.step, user })
    return { data: req.validate(raw), usage: { promptTokens: 100, completionTokens: 50, model: 'fake' }, cached: false, costYuan: 0.002 }
  }

  streams: llmMod.ChatStreamMessage[][] = []

  async chatStream(req: llmMod.ChatStreamRequest): Promise<llmMod.ChatStreamResult> {
    this.streams.push(req.messages.map((m) => ({ ...m })))
    const full = '先看矩阵的形状。\n@@META {"quiz":{"stem":"一个三行两列的矩阵有几行？","answers":["3"]}}'
    req.onDelta?.(full)
    return { text: full, usage: { promptTokens: 100, completionTokens: 20, model: 'fake' }, cached: false, costYuan: 0.001, finishReason: 'stop', firstTokenMs: 1, ms: 2 }
  }
}

/* ============================== 假 B 站 ============================== */

const PARTS = ['矩阵的初等变换', '行列式的计算', '矩阵方程的解法', '向量组的极大无关组', '特征值与特征向量', '从一个具体例子开始']

function catalog(): FakeBili {
  const bili = new FakeBili()
  bili.add({
    bvid: 'BV1AAAAAAAAA',
    title: '《线性代数》全集 甲老师',
    owner: { mid: 1001, name: '甲老师' },
    view: 9_000_000,
    pages: PARTS.map((part, i) => ({ cid: 100 + i, part, duration: 1500 })),
  })
  bili.add({
    bvid: 'BV1BBBBBBBBB',
    title: '线性代数 期末速成 乙老师',
    owner: { mid: 1002, name: '乙老师' },
    view: 3_000_000,
    pages: PARTS.map((part, i) => ({ cid: 200 + i, part: `第${i + 1}讲 ${part}`, duration: 1400 })),
  })
  return bili
}

async function boot(o: { prefetch?: boolean } = {}) {
  const fake = new Fake()
  const clk = { t: new Date('2027-01-03T10:00:00+08:00').getTime() }
  const s = await setup({ llm: fake, now: () => new Date(clk.t), clipPrefetch: o.prefetch ?? true })
  const bili = catalog()
  const db = s.handle.ctx.db
  setBiliClient(s.handle.ctx, new BiliClient({ db, fetchImpl: bili.fetch, limiter: new Limiter(0), now: () => new Date(clk.t) }))
  const { course } = await analyzedCourse(s.client, [
    ['2022-2023期末A卷.txt', PAPER_A],
    ['2023-2024期末A卷.txt', PAPER_B],
    ['2024-2025期末B卷.txt', PAPER_C],
  ])
  const C = `/api/courses/${course.id}`
  const idle = () => backgroundIdle(s.handle.ctx)
  return {
    ...s,
    fake,
    bili,
    course,
    C,
    idle,
    advance: (min: number) => (clk.t += min * 60_000),
    cleanup: async () => {
      await idle()
      await s.cleanup()
    },
  }
}

type Boot = Awaited<ReturnType<typeof boot>>

async function syllabus(b: Boot): Promise<any[]> {
  const g = await b.client.json('POST', `${b.C}/syllabus`, 201, { json: {} })
  return g.syllabus.chapters.flatMap((ch: any) => ch.lessons)
}

const byTitle = (lessons: any[], t: string) => lessons.find((l) => l.title === t)
const open = (c: TestClient, C: string, lid: string, status = 201, json: object = {}) => c.json('POST', `${C}/lessons/${lid}/sessions`, status, { json })

/** 读 SSE：[{ event, data }] */
async function sse(res: Response): Promise<{ event: string; data: any }[]> {
  assert.equal(res.status, 200)
  return (await res.text())
    .split(/\n\n/)
    .filter((x) => x.trim())
    .map((x) => ({ event: /^event: (.*)$/m.exec(x)?.[1] ?? '', data: JSON.parse(x.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n')) }))
}

/* ============================== 开课 / 下课的后台预取 ============================== */

test('开课后后台按分段计划找片段；接着上不重找；B 站出错不影响开课；关掉预取时不找', async () => {
  const b = await boot()
  try {
    const lessons = await syllabus(b)
    // B 站一直出错：开课照常 201，片段状态记 failed
    const det = byTitle(lessons, '行列式的计算')
    b.bili.failNext.push({ path: /./, kind: 'throw', times: 1000 })
    const p2 = await open(b.client, b.C, det.id)
    assert.equal(p2.session.status, 'open')
    await b.idle()
    const v2 = await b.client.json('GET', `${b.C}/clips?lessonId=${det.id}`, 200)
    assert.equal(v2.status, 'failed')
    assert.ok(v2.searchUrl.startsWith('https://search.bilibili.com/'))
    b.bili.failNext.length = 0

    const eq = byTitle(lessons, '矩阵方程')
    const p = await open(b.client, b.C, eq.id)
    assert.equal(p.session.status, 'open')
    await b.idle()
    const v = await b.client.json('GET', `${b.C}/clips?lessonId=${eq.id}`, 200)
    assert.equal(v.status, 'done')
    assert.deepEqual(Object.keys(v.segments), p.plan.segments.map((s: any) => s.key))
    const s2 = v.segments[p.plan.segments[1].key]
    assert.ok(s2.length >= 1, '「矩阵方程的解法」这段要找到片段')
    assert.match(s2[0].partTitle, /矩阵方程的解法/)
    assert.equal(s2[0].precision, 'page')

    // 接着上：找过且计划没变，不再请求 B 站
    const before = b.bili.requests.length
    await open(b.client, b.C, eq.id, 200)
    await b.idle()
    assert.equal(b.bili.requests.length, before)
  } finally {
    await b.cleanup()
  }

  // 关掉预取（CLIP_PREFETCH=0）：开课不找片段
  const off = await boot({ prefetch: false })
  try {
    const lessons = await syllabus(off)
    await open(off.client, off.C, lessons[1].id)
    await off.idle()
    assert.equal((await off.client.json('GET', `${off.C}/clips?lessonId=${lessons[1].id}`, 200)).status, 'none')
    assert.equal(off.bili.requests.length, 0)
  } finally {
    await off.cleanup()
  }
})

test('下课后预取下一节：生成分段计划并找片段；学生马上开下一节时不重复生成；没 Key 时不预取也不报错', async () => {
  const b = await boot()
  try {
    const lessons = await syllabus(b)
    const [l1, l2, l3] = lessons
    const p = await open(b.client, b.C, l1.id)
    await sse(await b.client.post(`/api/lessons/sessions/${p.session.id}/turns`, { action: 'start' }))
    const plans0 = b.fake.stepsCalled('lesson_plan')
    const fin = await b.client.json('POST', `/api/lessons/sessions/${p.session.id}/finish`, 200)
    assert.equal(fin.session.status, 'finished')
    await b.idle()
    assert.equal(b.fake.stepsCalled('lesson_plan'), plans0 + 1, '下一节的分段计划预取了一次')
    const syl = await b.client.json('GET', `${b.C}/syllabus`, 200)
    const flat = syl.syllabus.chapters.flatMap((c: any) => c.lessons)
    assert.equal(flat.find((l: any) => l.id === l2.id).hasPlan, true)
    assert.equal(syl.current.id, l1.id, '只上了一轮就下课：第 1 节没上完，还是该上它')
    assert.equal(flat.find((l: any) => l.id === l1.id).status, 'doing')
    assert.equal((await b.client.json('GET', `${b.C}/clips?lessonId=${l2.id}`, 200)).status, 'done')
    // 打开预取过的那节：不再调模型生成计划
    await open(b.client, b.C, l2.id)
    assert.equal(b.fake.stepsCalled('lesson_plan'), plans0 + 1)

    // 预取和开课同时要第 3 节的计划：只生成一次
    let release!: () => void
    b.fake.planGate = new Promise((r) => (release = r))
    const s2 = (await open(b.client, b.C, l2.id, 200)).session.id
    await sse(await b.client.post(`/api/lessons/sessions/${s2}/turns`, { action: 'start' }))
    await b.client.json('POST', `/api/lessons/sessions/${s2}/finish`, 200)
    const opening = open(b.client, b.C, l3.id)
    await new Promise((r) => setTimeout(r, 20))
    release()
    const p3 = await opening
    b.fake.planGate = null
    await b.idle()
    assert.equal(b.fake.stepsCalled('lesson_plan'), plans0 + 2)
    assert.equal(p3.plan.segments.length, 3)

    // 一轮都没上就下课：不预取下一节（开了课马上下课不算上过）
    const s3 = (await open(b.client, b.C, l3.id, 200)).session.id
    const plans1 = b.fake.stepsCalled('lesson_plan')
    await b.client.json('POST', `/api/lessons/sessions/${s3}/finish`, 200)
    await b.idle()
    assert.equal(b.fake.stepsCalled('lesson_plan'), plans1)
    // 没 Key：上过的课下课要写回（503 needKey）；预取不生成计划、不报错
    const s3b = (await open(b.client, b.C, l3.id, 201)).session.id
    await sse(await b.client.post(`/api/lessons/sessions/${s3b}/turns`, { action: 'start' }))
    b.handle.ctx.setLlm(null)
    assert.equal((await b.client.req('POST', `/api/lessons/sessions/${s3b}/finish`)).status, 503)
    await b.idle()
    assert.equal(b.fake.stepsCalled('lesson_plan'), plans1)
    const l4 = lessons[3]
    const syl2 = await b.client.json('GET', `${b.C}/syllabus`, 200)
    assert.equal(syl2.syllabus.chapters.flatMap((c: any) => c.lessons).find((l: any) => l.id === l4.id).hasPlan, false)
    assert.equal((await b.client.json('GET', `${b.C}/clips?lessonId=${l4.id}`, 200)).status, 'none')
  } finally {
    await b.cleanup()
  }
})

/* ============================== 记忆 / 开场回顾 ============================== */

test('看过片段后的复测进记忆：下节课取到「看了 X 讲的…后，复测做对」；记忆页有 clipViews；只读；考点合并后照样算', async () => {
  const b = await boot()
  try {
    const lessons = await syllabus(b)
    const i = lessons.findIndex((l) => l.title === '矩阵方程')
    const eq = lessons[i]
    const next = lessons.find((l) => l.prereqs.includes(eq.id))
    assert.ok(next, '课程表里要有以「矩阵方程」为前置的课')
    const p = await open(b.client, b.C, eq.id)
    await b.idle()
    const seg = p.plan.segments[1]
    const v = await b.client.json('GET', `${b.C}/clips?lessonId=${eq.id}`, 200)
    const clip = v.segments[seg.key][0]
    await b.client.json('POST', `/api/clips/${clip.id}/view`, 200, { json: { seconds: 300 } })
    b.advance(30)
    const pid = eq.pointIds[0]
    await b.client.json('POST', `${b.C}/attempts`, 201, {
      json: { questionId: 'variant:matrix_equation:7', pointId: pid, correct: true, confidence: 'sure', seconds: 120 },
    })

    // 记忆页：看过的片段效果（只读）
    const mem = await b.client.json('GET', `${b.C}/memory`, 200)
    assert.equal(mem.clipViews.length, 1)
    const cv = mem.clipViews[0]
    assert.match(cv.id, /^clip_view:\d+$/)
    assert.equal(cv.clipId, clip.id)
    assert.equal(cv.lessonId, eq.id)
    assert.equal(cv.lessonNo, eq.no)
    assert.equal(cv.correct, 1)
    assert.match(cv.text, new RegExp(`^看了 ${clip.upName} 讲的『.+』后，复测做对 1 次$`))
    assert.equal((await b.client.req('PATCH', `${b.C}/memory/${cv.id}`, { json: { text: 'x' } })).status, 400)
    assert.equal((await b.client.req('DELETE', `${b.C}/memory/${cv.id}`)).status, 400)

    // 下一节（前置是矩阵方程）开课：记忆里有这一条，提示词里标「看过的片段」
    const pn = await open(b.client, b.C, next.id)
    const m = pn.memories.find((x: any) => x.kind === 'clip_view')
    assert.ok(m, '记忆里要有看过的片段')
    assert.equal(m.id, cv.id)
    assert.equal(m.lessonId, eq.id)
    assert.equal(m.lessonNo, eq.no)
    await sse(await b.client.post(`/api/lessons/sessions/${pn.session.id}/turns`, { action: 'start' }))
    const first = String(b.fake.streams.at(-1)![0].content)
    assert.match(first, new RegExp(`${m.ref}［第 ${eq.no} 课 · 看过的片段］看了 ${clip.upName}`))

    // 把这个考点合并进别的考点：之后在新考点上的作答照样算到这次观看上
    const pts = (await b.client.json('GET', `${b.C}/points`, 200)).points
    const other = pts.find((x: any) => x.id !== pid)
    await b.client.json('POST', `${b.C}/overrides`, 201, { json: { op: 'merge', from: [pid], into: other.id } })
    b.advance(10)
    await b.client.json('POST', `${b.C}/attempts`, 201, {
      json: { questionId: 'variant:matrix_equation:8', pointId: other.id, correct: false, confidence: 'maybe', seconds: 100 },
    })
    const mem2 = await b.client.json('GET', `${b.C}/memory`, 200)
    assert.equal(mem2.clipViews.length, 1)
    assert.equal(mem2.clipViews[0].correct, 1)
    assert.equal(mem2.clipViews[0].wrong, 1)
    assert.deepEqual(mem2.clipViews[0].pointIds, [other.id])
  } finally {
    await b.cleanup()
  }
})

test('开场回顾：有问题的前置课带那节课的首选片段 id（优先出问题的考点那段）；GET /api/clips/:id 取详情', async () => {
  const b = await boot()
  try {
    const lessons = await syllabus(b)
    const eq = byTitle(lessons, '矩阵方程')
    const next = lessons.find((l) => l.prereqs.includes(eq.id))
    const p = await open(b.client, b.C, eq.id)
    await b.idle()
    await b.client.json('PATCH', `${b.C}/lessons/${eq.id}`, 200, { json: { status: 'done' } })
    // 这节课记下了一个易错点（考点是这节课的考点）→ 回顾里「有问题」
    await b.client.json('POST', `${b.C}/memory`, 201, {
      json: { kind: 'misconception', text: '移项时漏了单位矩阵 E', lessonId: eq.id, pointIds: eq.pointIds },
    })
    const pn = await open(b.client, b.C, next.id)
    const item = pn.recap.items.find((x: any) => x.lessonId === eq.id)
    assert.equal(item.state, 'problem')
    const v = await b.client.json('GET', `${b.C}/clips?lessonId=${eq.id}`, 200)
    const want = v.segments[p.plan.segments[1].key][0]
    assert.equal(item.clipId, want.id, '优先讲到出问题的考点的那一段')
    const got = await b.client.json('GET', `/api/clips/${item.clipId}`, 200)
    assert.equal(got.clip.id, want.id)
    assert.ok(got.clip.playerUrl.startsWith('https://player.bilibili.com/player.html?bvid='))
    assert.equal((await b.client.req('GET', '/api/clips/clip_nope')).status, 404)

    // 学生「换一个」后，回顾跟着换到下一个（读会话时现算）
    await b.client.json('POST', `/api/clips/${want.id}/hide`, 200, { json: {} })
    const again = await b.client.json('GET', `/api/lessons/sessions/${pn.session.id}`, 200)
    const item2 = again.recap.items.find((x: any) => x.lessonId === eq.id)
    assert.ok(item2.clipId && item2.clipId !== want.id)
    // 没问题的前置课不带
    assert.ok(pn.recap.items.filter((x: any) => x.state !== 'problem').every((x: any) => x.clipId === undefined))

    // 有问题的前置课以前没找过片段（直接标了上完）：开课后先找这节课的，再在后台给它找，读会话时就有「回看片段」
    const basic = lessons[0]
    const after = lessons[1]
    assert.deepEqual(after.prereqs, [basic.id])
    await b.client.json('PATCH', `${b.C}/lessons/${basic.id}`, 200, { json: { status: 'done' } })
    await b.client.json('POST', `${b.C}/memory`, 201, { json: { kind: 'misconception', text: '初等行变换时把倍加做成了倍乘', lessonId: basic.id } })
    assert.equal((await b.client.json('GET', `${b.C}/clips?lessonId=${basic.id}`, 200)).status, 'none')
    const pa = await open(b.client, b.C, after.id, 201, { restart: true })
    const it0 = pa.recap.items.find((x: any) => x.lessonId === basic.id)
    assert.equal(it0.state, 'problem')
    assert.equal(it0.clipId, undefined, '开课时还没找')
    await b.idle()
    assert.equal((await b.client.json('GET', `${b.C}/clips?lessonId=${basic.id}`, 200)).status, 'done')
    const pa2 = await b.client.json('GET', `/api/lessons/sessions/${pa.session.id}`, 200)
    assert.ok(pa2.recap.items.find((x: any) => x.lessonId === basic.id).clipId)
  } finally {
    await b.cleanup()
  }
})

/* ============================== 排序 ============================== */

test('片段列表：看完还错的 UP 主排到最后、带 upEffect；重新找片段时也降分', async () => {
  const b = await boot()
  try {
    const lessons = await syllabus(b)
    const eq = byTitle(lessons, '矩阵方程')
    const p = await open(b.client, b.C, eq.id)
    await b.idle()
    const key = p.plan.segments[1].key
    const v0 = await b.client.json('GET', `${b.C}/clips?lessonId=${eq.id}`, 200)
    const list0 = v0.segments[key]
    assert.ok(list0.length >= 2, '这一段要有两位老师的片段')
    assert.ok(list0.every((c: any) => c.upEffect === undefined))
    const first = list0[0]
    // 看了排第一的，之后两次都做错
    await b.client.json('POST', `/api/clips/${first.id}/view`, 200, { json: {} })
    for (const seed of [11, 12]) {
      b.advance(5)
      await b.client.json('POST', `${b.C}/attempts`, 201, {
        json: { questionId: `variant:matrix_equation:${seed}`, pointId: eq.pointIds[0], correct: false, confidence: 'maybe', seconds: 60 },
      })
    }
    const v1 = await b.client.json('GET', `${b.C}/clips?lessonId=${eq.id}`, 200)
    const list1 = v1.segments[key]
    assert.notEqual(list1[0].upMid, first.upMid, '看完还错的老师不再排第一')
    const moved = list1.find((c: any) => c.id === first.id)
    assert.ok(moved.upEffect < 0)
    assert.equal(list1.at(-1).upMid, first.upMid)

    // 重新找：排序时也用上这个效果分（同一位老师的片段名次往后）
    b.advance(20)
    await b.client.json('POST', `${b.C}/clips/search`, 202, { json: { lessonId: eq.id, force: true } })
    await b.idle()
    const v2 = await b.client.json('GET', `${b.C}/clips?lessonId=${eq.id}`, 200)
    const re = v2.segments[key]
    assert.notEqual(re[0].upMid, first.upMid)
    const again = re.find((c: any) => c.upMid === first.upMid)
    if (again) assert.ok(again.rank > 1)
  } finally {
    await b.cleanup()
  }
})

test('orderSegmentClips：看完还错的最后；课程包的在前；搜来的按综合分（UP 主效果换成现在的）排', () => {
  const mk = (id: string, o: Partial<any>) => ({ id, upMid: null, origin: 'search', rank: 1, rankScore: 0.5, upEffectAtRank: 0, ...o }) as any
  const clips = [
    mk('a', { upMid: 1, rank: 1, rankScore: 0.62 }),
    mk('b', { upMid: 2, rank: 2, rankScore: 0.6 }),
    mk('c', { upMid: 3, rank: 3, rankScore: 0.55 }),
    mk('p', { upMid: 4, origin: 'pack', rank: 1, rankScore: undefined, upEffectAtRank: undefined }),
  ]
  assert.deepEqual(orderSegmentClips(clips, new Map()).map((c) => c.id), ['p', 'a', 'b', 'c'])
  // 2 号老师看完复测做对多（+0.5 × 0.12 = +0.06，超过 a），1 号看完还错（排最后，带 upEffect）
  const out = orderSegmentClips(clips, new Map([[1, -0.3], [2, 0.5]]))
  assert.deepEqual(out.map((c) => c.id), ['p', 'b', 'c', 'a'])
  assert.equal(out.find((c) => c.id === 'a')!.upEffect, -0.3)
  assert.equal(out.find((c) => c.id === 'c')!.upEffect, undefined)
  // 找片段时已经算进去的效果分不重复加：b 找的时候就是 0.5，现在还是 0.5 → 不变
  const again = orderSegmentClips([clips[0], { ...clips[1], upEffectAtRank: 0.5 }], new Map([[2, 0.5]]))
  assert.deepEqual(again.map((c) => c.id), ['a', 'b'])
  // 课程包的老师看完还错也排到最后
  assert.equal(orderSegmentClips(clips, new Map([[4, -0.5]])).at(-1)!.id, 'p')
})

/* ============================== 课程包 ============================== */

async function download(c: TestClient, courseId: string): Promise<Uint8Array> {
  const res = await c.get(`/api/courses/${courseId}/pack`)
  assert.equal(res.status, 200)
  return new Uint8Array(await res.arrayBuffer())
}

function packForm(bytes: Uint8Array): FormData {
  const form = new FormData()
  form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), 'course.cpack')
  return form
}

async function rezip(bytes: Uint8Array, edit: (files: Map<string, string>) => void): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes)
  const files = new Map<string, string>()
  for (const name of Object.keys(zip.files)) files.set(name, await zip.file(name)!.async('string'))
  edit(files)
  const out = new JSZip()
  for (const [k, v] of files) out.file(k, v)
  return out.generateAsync({ type: 'uint8array' })
}

const lines = (s: string) => s.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
const unlines = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

test('课程包：导出带课程表、分段计划、片段位置（不带隐藏、观看、摘录、记忆、会话）；导入后直接用；旧包照常；坏数据 400；考点对不上跳过', async () => {
  const b = await boot()
  try {
    const lessons = await syllabus(b)
    const eq = byTitle(lessons, '矩阵方程')
    const p = await open(b.client, b.C, eq.id)
    await b.idle()
    await sse(await b.client.post(`/api/lessons/sessions/${p.session.id}/turns`, { action: 'start' }))
    const v = await b.client.json('GET', `${b.C}/clips?lessonId=${eq.id}`, 200)
    const allClips = Object.values(v.segments).flat() as any[]
    const hiddenOne = allClips.at(-1)
    await b.client.json('POST', `/api/clips/${hiddenOne.id}/hide`, 200, { json: {} })
    await b.client.json('POST', `/api/clips/${allClips[0].id}/view`, 200, { json: { seconds: 60 } })
    await b.client.json('POST', `${b.C}/memory`, 201, { json: { kind: 'note', text: '私人笔记不该进包' } })

    const bytes = await download(b.client, b.course.id)
    const zip = await JSZip.loadAsync(bytes)
    assert.deepEqual(Object.keys(zip.files).sort(), [
      'clips.jsonl', 'lesson_plans.jsonl', 'manifest.json', 'overrides.jsonl', 'papers.jsonl', 'points.jsonl', 'questions.jsonl', 'sources.jsonl', 'syllabus.json',
    ])
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
    for (const step of ['syllabus', 'lesson_plan', 'lesson_turn', 'lesson_finish', 'tutor_turn', 'clip_rank']) assert.ok(manifest.promptVersions[step], `promptVersions 要有 ${step}`)
    const syl = JSON.parse(await zip.file('syllabus.json')!.async('string'))
    assert.equal(syl.chapters.flatMap((c: any) => c.lessons).length, lessons.length)
    assert.match(syl.pointsHash, /^[0-9a-f]+$/)
    const plans = lines(await zip.file('lesson_plans.jsonl')!.async('string'))
    assert.deepEqual(plans.map((x) => x.lessonId), [eq.id])
    const clips = lines(await zip.file('clips.jsonl')!.async('string'))
    assert.equal(clips.length, allClips.length - 1, '隐藏的片段不导出')
    assert.ok(!clips.some((c) => c.bvid === hiddenOne.bvid && c.page === hiddenOne.page && c.segmentKey === hiddenOne.segmentKey))
    for (const c of clips) {
      for (const k of ['hidden', 'views', 'lastViewedAt', 'excerpt', 'id', 'courseId', 'playerUrl']) assert.ok(!(k in c), `片段不该带 ${k}`)
      assert.equal(c.lessonId, eq.id)
    }
    const all = (await Promise.all(Object.keys(zip.files).map((n) => zip.file(n)!.async('string')))).join('\n')
    assert.ok(!all.includes('私人笔记'), '记忆不进包')
    assert.ok(!all.includes('先看一个例子'), '课堂对话不进包')

    // 预览：计数里有课数和片段数
    const ins = await b.client.json('POST', '/api/packs/inspect', 200, { form: packForm(bytes) })
    assert.equal(ins.counts.lessons, lessons.length)
    assert.equal(ins.counts.plans, 1)
    assert.equal(ins.counts.clips, clips.length)

    // 导入：课程表和分段计划 origin pack、不过期，片段 origin pack；首页「继续上课」是第 1 课
    const imp = await b.client.json('POST', '/api/packs/import', 201, { form: packForm(bytes) })
    assert.equal(imp.counts.lessons, lessons.length)
    assert.equal(imp.counts.clips, clips.length)
    assert.deepEqual(imp.course.currentLesson, { id: lessons[0].id, no: 1, title: lessons[0].title })
    const NC = `/api/courses/${imp.course.id}`
    const s2 = await b.client.json('GET', `${NC}/syllabus`, 200)
    assert.equal(s2.syllabus.origin, 'pack')
    assert.equal(s2.stale, false)
    const flat2 = s2.syllabus.chapters.flatMap((c: any) => c.lessons)
    assert.deepEqual(flat2.map((l: any) => l.id), lessons.map((l) => l.id))
    assert.equal(flat2.find((l: any) => l.id === eq.id).hasPlan, true)
    assert.ok(flat2.every((l: any) => l.status === 'todo'))
    const c2 = await b.client.json('GET', `${NC}/clips?lessonId=${eq.id}`, 200)
    const got = Object.values(c2.segments).flat() as any[]
    assert.equal(got.length, clips.length)
    assert.ok(got.every((c) => c.origin === 'pack' && c.views === 0 && c.excerpt === null))
    // 导入的课程没有记忆、会话
    const mem = await b.client.json('GET', `${NC}/memory`, 200)
    assert.equal(mem.facts.length + mem.lessonLogs.length + mem.clipViews.length, 0)
    // 包里的片段不带考点：导入时按包里的分段计划回填，看过之后的复测才算得出效果
    const segPts = new Map(plans[0].segments.map((sg: any) => [sg.key, sg.pointIds]))
    assert.ok(got.every((c) => JSON.stringify(c.pointIds) === JSON.stringify(segPts.get(c.segmentKey))))
    const packClip = got.find((c) => c.pointIds.length > 0)
    assert.ok(packClip, '有考点的段要有课程包片段')
    await b.client.json('POST', `/api/clips/${packClip.id}/view`, 200, { json: { seconds: 300 } })
    b.advance(20)
    await b.client.json('POST', `${NC}/attempts`, 201, {
      json: { questionId: 'variant:matrix_equation:11', pointId: packClip.pointIds[0], correct: true, confidence: 'sure', seconds: 120 },
    })
    const memAfter = await b.client.json('GET', `${NC}/memory`, 200)
    assert.equal(memAfter.clipViews.length, 1)
    assert.equal(memAfter.clipViews[0].clipId, packClip.id)
    assert.equal(memAfter.clipViews[0].correct, 1)
    // 以前导入、没回填考点的片段：记观看时按分段计划现补
    b.handle.ctx.db.prepare("UPDATE clips SET data_json = json_set(data_json, '$.pointIds', json('[]')) WHERE course_id = ?").run(imp.course.id)
    await b.client.json('POST', `/api/clips/${packClip.id}/view`, 200, { json: { seconds: 30 } })
    const pv = b.handle.ctx.db.prepare('SELECT point_ids FROM clip_views WHERE course_id = ? ORDER BY id DESC LIMIT 1').get(imp.course.id) as { point_ids: string }
    assert.deepEqual(JSON.parse(pv.point_ids), packClip.pointIds)
    // 开导入的课：用包里的分段计划，不调模型
    const plans0 = b.fake.stepsCalled('lesson_plan')
    const po = await open(b.client, NC, eq.id)
    assert.equal(b.fake.stepsCalled('lesson_plan'), plans0)
    assert.deepEqual(po.plan.segments.map((x: any) => x.key), plans[0].segments.map((x: any) => x.key))

    // 包里的母题不信，导入时由代码重新判断
    const evil = await rezip(bytes, (f) => {
      const ps = lines(f.get('lesson_plans.jsonl')!)
      for (const sg of ps[0].segments) sg.family = 'rm_rf'
      f.set('lesson_plans.jsonl', unlines(ps))
    })
    const imp2 = await b.client.json('POST', '/api/packs/import', 201, { form: packForm(evil) })
    const po2 = await open(b.client, `/api/courses/${imp2.course.id}`, eq.id)
    const fams = math.VARIANT_FAMILIES.map((f) => f.family)
    assert.ok(po2.plan.segments.every((sg: any) => sg.family === null || fams.includes(sg.family)))

    // 旧包（没有这三个文件）照常导入，没有课程表
    const old = await rezip(bytes, (f) => {
      f.delete('syllabus.json')
      f.delete('lesson_plans.jsonl')
      f.delete('clips.jsonl')
    })
    const imp3 = await b.client.json('POST', '/api/packs/import', 201, { form: packForm(old) })
    assert.equal(imp3.counts.lessons, 0)
    assert.equal(imp3.counts.clips, 0)
    assert.equal(imp3.course.currentLesson, null)
    assert.equal((await b.client.json('GET', `/api/courses/${imp3.course.id}/syllabus`, 200)).syllabus, null)

    // 考点对不上（指纹不一致）：课程表、计划、片段都跳过，其余照常导入
    const mismatch = await rezip(bytes, (f) => {
      const s = JSON.parse(f.get('syllabus.json')!)
      s.pointsHash = 'f'.repeat(32)
      f.set('syllabus.json', JSON.stringify(s))
    })
    const ins4 = await b.client.json('POST', '/api/packs/inspect', 200, { form: packForm(mismatch) })
    assert.equal(ins4.counts.lessons, 0)
    const imp4 = await b.client.json('POST', '/api/packs/import', 201, { form: packForm(mismatch) })
    assert.equal((await b.client.json('GET', `/api/courses/${imp4.course.id}/syllabus`, 200)).syllabus, null)
    assert.equal((await b.client.json('GET', `/api/courses/${imp4.course.id}/clips?lessonId=${eq.id}`, 200)).status, 'none')

    // 坏数据整包 400
    const bad = async (edit: (f: Map<string, string>) => void, re: RegExp) => {
      const r = await b.client.req('POST', '/api/packs/inspect', { form: packForm(await rezip(bytes, edit)) })
      const body = await r.json()
      assert.equal(r.status, 400, JSON.stringify(body))
      assert.match(body.error, re)
    }
    const editClip = (fn: (c: any) => void) => (f: Map<string, string>) => {
      const cs = lines(f.get('clips.jsonl')!)
      fn(cs[0])
      f.set('clips.jsonl', unlines(cs))
    }
    await bad(editClip((c) => (c.bvid = 'BV1<script>x')), /clips\.jsonl/)
    await bad(editClip((c) => (c.bvid = 'javascript:alert(1)')), /clips\.jsonl/)
    await bad(editClip((c) => (c.title = '长'.repeat(201))), /clips\.jsonl/)
    await bad(editClip((c) => (c.reason = '长'.repeat(201))), /clips\.jsonl/)
    await bad(editClip((c) => (c.page = 0)), /clips\.jsonl/)
    await bad(editClip((c) => Object.assign(c, { precision: 'chapter', startSec: 90000, endSec: 90010 })), /clips\.jsonl/)
    await bad(editClip((c) => Object.assign(c, { precision: 'chapter', startSec: 600, endSec: 300 })), /clips\.jsonl/)
    await bad(editClip((c) => (c.lessonId = 'les_nope')), /课程表不对/)
    await bad(editClip((c) => (c.segmentKey = 's9')), /课程表不对/)
    await bad((f) => {
      const ps = lines(f.get('lesson_plans.jsonl')!)
      ps[0].lessonId = '../../etc'
      f.set('lesson_plans.jsonl', unlines(ps))
    }, /lesson_plans\.jsonl/)
    await bad((f) => {
      const s = JSON.parse(f.get('syllabus.json')!)
      s.chapters[0].lessons[0].prereqs = [s.chapters[1].lessons[0].id]
      f.set('syllabus.json', JSON.stringify(s))
    }, /前置/)
    await bad((f) => {
      const s = JSON.parse(f.get('syllabus.json')!)
      s.chapters[1].lessons[0].pointIds = ['kp_not_in_pack']
      f.set('syllabus.json', JSON.stringify(s))
    }, /不存在的考点/)
    await bad((f) => {
      const s = JSON.parse(f.get('syllabus.json')!)
      s.chapters[0].lessons[0].title = 'x'.repeat(61)
      f.set('syllabus.json', JSON.stringify(s))
    }, /syllabus\.json/)
    await bad((f) => f.set('syllabus.json', '{ nope'), /syllabus\.json/)
  } finally {
    await b.cleanup()
  }
})

/* ============================== 计划 / 课程列表 ============================== */

test('计划：teach 项带讲这个考点的考点课（没有课程表不带）；练习数据带 lesson；课程列表每门课带 currentLesson', async () => {
  const b = await boot({ prefetch: false })
  try {
    const plan0 = (await b.client.json('GET', `/api/plan?courseId=${b.course.id}&budgetMin=600`, 200)).plan
    const teach0 = plan0.items.filter((x: any) => x.action === 'teach')
    assert.ok(teach0.length > 0, '0 基础的课应该有 teach')
    assert.ok(teach0.every((x: any) => x.lessonId === undefined))
    const list0 = await b.client.json('GET', '/api/courses', 200)
    assert.equal(list0.courses[0].currentLesson, null)
    const pt = teach0[0].pointId
    assert.equal((await b.client.json('GET', `${b.C}/points/${pt}/practice`, 200)).lesson, null)

    const lessons = await syllabus(b)
    const plan1 = (await b.client.json('GET', `/api/plan?courseId=${b.course.id}&budgetMin=600`, 200)).plan
    const teach1 = plan1.items.filter((x: any) => x.action === 'teach')
    assert.ok(teach1.length > 0)
    // 0 基础按课程表走（M2-B 8-1）：一节课一项，按课号顺序；基础课没有考点（pointId 空串，名字是课名），考点课的 pointId 是它的第一个考点
    const nos = teach1.map((it: any) => it.lessonNo)
    assert.deepEqual(nos, [...nos].sort((a: number, b: number) => a - b), '按课程表顺序')
    assert.equal(nos[0], 1, '从第 1 课开始')
    for (const it of teach1) {
      const l = lessons.find((x) => x.id === it.lessonId)
      assert.ok(l, `${it.pointName} 要带课`)
      assert.equal(it.lessonNo, l.no)
      assert.equal(it.lessonTitle, l.title)
      if (l.kind === 'basic') {
        assert.equal(it.pointId, '')
        assert.equal(it.pointName, l.title)
      } else assert.equal(it.pointId, l.pointIds[0])
    }
    // 没上过课的考点不排练习：练习只给已经排过课的考点
    const taughtPts = new Set(teach1.flatMap((it: any) => lessons.find((x) => x.id === it.lessonId)!.pointIds))
    assert.ok(plan1.items.filter((x: any) => x.action === 'practice').every((x: any) => taughtPts.has(x.pointId)))
    assert.ok(plan1.items.filter((x: any) => x.action !== 'teach').every((x: any) => x.lessonId === undefined))
    // 练习页「去上这节课」
    const lp = lessons.find((x) => x.kind === 'exam' && x.pointIds.includes(pt))
    assert.deepEqual((await b.client.json('GET', `${b.C}/points/${pt}/practice`, 200)).lesson, { id: lp.id, no: lp.no, title: lp.title })

    // currentLesson：第一节 todo；有进行中的就是它；全部上完为 null
    const cur = async () => (await b.client.json('GET', '/api/courses', 200)).courses.find((c: any) => c.id === b.course.id).currentLesson
    assert.deepEqual(await cur(), { id: lessons[0].id, no: 1, title: lessons[0].title })
    await b.client.json('PATCH', `${b.C}/lessons/${lessons[2].id}`, 200, { json: { status: 'doing' } })
    assert.equal((await cur()).id, lessons[2].id)
    assert.equal((await b.client.json('GET', `${b.C}`, 200)).course.currentLesson.id, lessons[2].id)
    assert.equal((await b.client.json('GET', `${b.C}/syllabus`, 200)).current.id, lessons[2].id)
    for (const l of lessons) await b.client.json('PATCH', `${b.C}/lessons/${l.id}`, 200, { json: { status: 'done' } })
    assert.equal(await cur(), null)
  } finally {
    await b.cleanup()
  }
})
