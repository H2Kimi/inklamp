/**
 * 示例课：示例包能导入、导入后和包里一致、没 Key 时回放和换数题不调模型、
 * 包里不出现学校和老师的名字、删了能再导入、学生自己的课程包冒充不了示例课。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { math } from '@exam/core'
import { DEFAULT_LIMITS } from '../config.ts'
import { all } from '../db.ts'
import { packCounts, readPack } from '../pack.ts'
import { FakeLlm, analyzedCourse, setup } from '../test-helpers.ts'
import { SAMPLE_PACK_PATH, SAMPLE_REPLAY_FILE, importSample } from './index.ts'
import { SampleReplaySchema } from './replay.ts'

const bytes = () => new Uint8Array(readFileSync(SAMPLE_PACK_PATH))

async function packTexts(): Promise<Map<string, string>> {
  const zip = await JSZip.loadAsync(bytes())
  const out = new Map<string, string>()
  for (const name of Object.keys(zip.files)) out.set(name, await zip.file(name)!.async('string'))
  return out
}

test('示例包：自编、带许可、带第 1 课的回放，体积小', async () => {
  const texts = await packTexts()
  assert.ok(bytes().byteLength < 64 * 1024, `示例包 ${bytes().byteLength} 字节，应小于 64 KB`)
  const manifest = JSON.parse(texts.get('manifest.json')!)
  assert.equal(manifest.course.name, '线性代数')
  assert.equal(manifest.course.school, undefined)
  assert.match(manifest.license, /自编/)
  assert.equal(manifest.includesOriginals, false)
  const replay = SampleReplaySchema.parse(JSON.parse(texts.get(SAMPLE_REPLAY_FILE)!))
  const lessons = JSON.parse(texts.get('syllabus.json')!).chapters.flatMap((c: { lessons: { id: string; no: number }[] }) => c.lessons)
  assert.equal(lessons[0].id, replay.lessonId, '回放录的是第 1 课')
  // 开场 + 几轮讲解和问答 + 一道检查题 + 下课要点
  assert.equal(replay.turns[0].action, 'start')
  assert.ok(replay.turns.filter((t) => t.role === 'tutor').length >= 5)
  assert.ok(replay.turns.some((t) => t.role === 'student' && (t.action === 'answer' || t.action === 'ask')))
  assert.ok(replay.turns.some((t) => t.gateFor || t.checkCard), '至少一道检查题')
  assert.ok(replay.finish && replay.finish.summary.length > 0, '有下课要点')
  // B 站片段不带（标题、UP 主名里可能有学校和老师）
  assert.equal((texts.get('clips.jsonl') ?? '').trim(), '')
})

test('示例包里不含学校名、老师名、卷号（扫包里全部文字）', async () => {
  const texts = await packTexts()
  assert.ok(texts.size >= 9)
  const SCHOOL = /大学|学院|学校|中学|高校|University|College|Institute|School/i
  // 「王老师」「李教授」这样的称呼（姓 + 老师 / 教授 / 讲师）
  const SURNAMES = '张王李赵刘陈杨黄周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文'
  const TEACHER = new RegExp(`[${SURNAMES}][\\u4e00-\\u9fa5]?(?:老师|教授|讲师)`)
  const PAPER_CODE = /命题人|出卷人|任课教师|审核人|试卷编号|卷号|[AB]\s*卷/
  for (const [name, text] of texts) {
    // JSON 里的中文可能被转义：先按 JSON 解析一遍再扫
    const plain = name.endsWith('.jsonl')
      ? text.split('\n').filter(Boolean).map((l) => JSON.stringify(JSON.parse(l), null, 0)).join('\n')
      : text
    const decoded = plain.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    assert.doesNotMatch(decoded, SCHOOL, `${name} 里出现了学校`)
    assert.doesNotMatch(decoded, TEACHER, `${name} 里出现了老师的名字`)
    assert.doesNotMatch(decoded, PAPER_CODE, `${name} 里出现了卷号`)
  }
  for (const p of (await readPack(bytes(), DEFAULT_LIMITS)).papers) {
    assert.equal(p.header.school, undefined)
    assert.equal(p.code, undefined)
  }
})

test('导入示例课：考点数、题数、课程表、分段计划和包里一致，课程标上示例', async () => {
  const s = await setup({ llm: null })
  try {
    const pack = await readPack(bytes(), DEFAULT_LIMITS)
    const counts = packCounts(pack)
    assert.ok(counts.papers >= 2 && counts.papers <= 3)
    assert.ok(counts.lessons > 0 && counts.plans === counts.lessons, '每节课都有分段计划')

    const st0 = await s.client.json('GET', '/api/sample', 200)
    assert.deepEqual(st0, { available: true, courseId: null, lessonId: null })

    const r = await s.client.json('POST', '/api/sample', 201)
    assert.equal(r.created, true)
    assert.deepEqual(r.counts, counts)
    const id = r.course.id
    assert.equal(r.course.origin, 'pack')
    assert.equal(r.course.pack.sample.id, 'linear-algebra')
    assert.equal(r.course.pack.sample.lessonId, r.lessonId)
    assert.equal(r.course.base, 'zero')

    const points = (await s.client.json('GET', `/api/courses/${id}/points`, 200)).points
    assert.equal(points.length, counts.effectivePoints)
    const papers = (await s.client.json('GET', `/api/courses/${id}/papers`, 200)).papers
    assert.equal(papers.length, counts.papers)
    assert.equal(papers.reduce((n: number, p: { questionCount: number }) => n + p.questionCount, 0), counts.questions)
    const syl = await s.client.json('GET', `/api/courses/${id}/syllabus`, 200)
    const lessons = syl.syllabus.chapters.flatMap((c: { lessons: unknown[] }) => c.lessons)
    assert.equal(lessons.length, counts.lessons)
    assert.equal(syl.stale, false)
    assert.equal(syl.syllabus.origin, 'pack')
    assert.ok(lessons.every((l: { hasPlan: boolean; status: string }) => l.hasPlan && l.status === 'todo'))
    assert.equal(syl.current.id, r.lessonId, '该上的课就是录了回放的第 1 课')

    // 课程列表里同样带示例标记；再点一次不会导入第二门
    const list = (await s.client.json('GET', '/api/courses', 200)).courses
    assert.equal(list.length, 1)
    assert.equal(list[0].pack.sample.lessonId, r.lessonId)
    const again = await s.client.json('POST', '/api/sample', 200)
    assert.equal(again.created, false)
    assert.equal(again.course.id, id)
    assert.deepEqual(await s.client.json('GET', '/api/sample', 200), { available: true, courseId: id, lessonId: r.lessonId })
  } finally {
    await s.cleanup()
  }
})

test('同时点两次「先看看示例课」只导入一门', async () => {
  const s = await setup({ llm: null })
  try {
    const [a, b] = await Promise.all([importSample(s.handle.ctx), importSample(s.handle.ctx)])
    assert.equal(a.course.id, b.course.id)
    assert.equal((await s.client.json('GET', '/api/courses', 200)).courses.length, 1)
  } finally {
    await s.cleanup()
  }
})

test('没 Key：回放、考点、课程表、换数题、程序答案都能用，不触发任何模型调用', async () => {
  for (const llm of [null, new FakeLlm()]) {
    const s = await setup({ llm })
    try {
      const { course, lessonId } = await s.client.json('POST', '/api/sample', 201)
      const id = course.id

      // 课堂回放：形状同会话全貌，只读
      const rp = await s.client.json('GET', `/api/courses/${id}/sample/replay`, 200)
      assert.equal(rp.replay, true)
      assert.equal(rp.session.status, 'finished')
      assert.equal(rp.session.lessonId, lessonId)
      assert.equal(rp.lesson.id, lessonId)
      assert.equal(rp.lesson.no, 1)
      assert.ok(rp.plan.segments.length > 0)
      assert.ok(rp.turns.length >= 6)
      assert.ok(rp.turns.every((t: { remembered?: unknown; costYuan: number }) => t.remembered === undefined && t.costYuan === 0))
      assert.ok(rp.finish.log.summary.length > 0)
      assert.deepEqual(rp.memories, [])

      // 考点、课程表
      const points = (await s.client.json('GET', `/api/courses/${id}/points`, 200)).points
      assert.ok(points.length >= 8)
      await s.client.json('GET', `/api/courses/${id}/syllabus`, 200)

      // 练习页：有母题的考点能出换数题，程序核对、记作答
      let tried = 0
      for (const p of points) {
        const pr = await s.client.json('GET', `/api/courses/${id}/points/${p.id}/practice`, 200)
        if (!pr.variants.length) continue
        const family = pr.variants[0].family
        const v = await s.client.json('GET', `/api/math/variants/${family}?seed=7`, 200)
        const f = math.variantFamily(family)!.make(7)
        const a = f.answer as { type: string; rows?: string[][]; value?: string }
        const input = a.type === 'matrix' ? a.rows!.map((r) => r.join(',')).join(';') : String(a.value ?? '')
        const ok = await s.client.json('POST', '/api/math/verify', 200, { json: { spec: v.answer, input } })
        assert.equal(ok.ok, true, `${family} 的正确答案判成了错`)
        const bad = await s.client.json('POST', '/api/math/verify', 200, { json: { spec: v.answer, input: '1' } })
        assert.equal(bad.ok, false)
        await s.client.json('POST', `/api/courses/${id}/attempts`, 201, {
          json: { questionId: `variant:${family}:7`, pointId: p.id, correct: true, confidence: 'sure', seconds: 90, novel: true, grader: 'cas', input },
        })
        const sol = await s.client.json('GET', `/api/courses/${id}/questions/${encodeURIComponent(`variant:${family}:7`)}/solution`, 200)
        assert.equal(sol.solution.by, 'program')
        tried++
      }
      assert.ok(tried >= 3, `能换数练的考点只有 ${tried} 个`)

      // 母题写法的往年题：「看答案和思路」由程序算
      const qs = pointsQuestions(points)
      const programmed = []
      for (const qid of qs) {
        const sol = await s.client.json('GET', `/api/courses/${id}/questions/${encodeURIComponent(qid)}/solution`, 200)
        if (sol.solution?.by === 'program') programmed.push(qid)
      }
      assert.ok(programmed.length >= 5, `程序认得出的往年题只有 ${programmed.length} 道`)

      assert.equal(llm?.calls.length ?? 0, 0, '不应该调模型')
      assert.equal(all(s.handle.ctx.db, 'SELECT * FROM llm_calls').length, 0)
    } finally {
      await s.cleanup()
    }
  }
})

test('没 Key：示例卷的往年题带着答案（看答案和思路、模拟冲刺都不用 AI）；回放有出处、第 1 轮的话不前后矛盾', async () => {
  const s = await setup({ llm: null })
  try {
    const { course, lessonId } = await s.client.json('POST', '/api/sample', 201)
    const id = course.id
    // 看答案和思路：程序认不出的往年题也有答案（题目自带，不是 AI 写的）
    const points = (await s.client.json('GET', `/api/courses/${id}/points`, 200)).points
    const qids = pointsQuestions(points)
    let given = 0
    for (const qid of qids) {
      const sol = await s.client.json('GET', `/api/courses/${id}/questions/${encodeURIComponent(qid)}/solution`, 200)
      assert.ok(sol.solution, `${qid} 没有答案`)
      assert.equal(sol.canGenerate, false)
      if (sol.solution.by === 'answer') {
        given++
        assert.equal(sol.solution.text, sol.solution.answer)
      }
    }
    assert.ok(given >= 20, `自带答案的题只有 ${given} 道`)

    // 模拟冲刺：快速小测不用配答案，直接开考；矩阵答案的填空给矩阵格子
    for (const length of ['quick', 'full'] as const) {
      const draft = await s.client.json('POST', `/api/courses/${id}/mocks`, 201, { json: { length } })
      assert.equal(draft.draft.quote.needsModel, false, `${length}：不该要接 AI`)
      assert.equal(draft.draft.ready, true)
      if (length === 'full') break
      const exam = await s.client.json('POST', `/api/mocks/${draft.mock.id}/start`, 200)
      assert.equal(exam.mock.status, 'doing')
      await s.client.json('DELETE', `/api/mocks/${draft.mock.id}`, 200)
    }

    // 回放：出处对得上老师引用的 S 编号；第 1 轮不再「算对了…写错了」
    const rp = await s.client.json('GET', `/api/courses/${id}/sample/replay`, 200)
    assert.equal(rp.session.lessonId, lessonId)
    const cited = new Set(rp.turns.flatMap((t: { meta?: { cites: string[] } }) => t.meta?.cites ?? []))
    assert.ok(cited.size > 0)
    for (const ref of cited) assert.ok(rp.excerpts.some((e: { ref: string; source: string }) => e.ref === ref && /卷/.test(e.source)), `${String(ref)} 没有出处`)
    const first = rp.turns.find((t: { role: string; meta?: { judge: string | null } }) => t.role === 'tutor' && t.meta?.judge === 'partial')
    assert.doesNotMatch(first.text, /^算对了/)
    assert.equal(all(s.handle.ctx.db, 'SELECT * FROM llm_calls').length, 0)
  } finally {
    await s.cleanup()
  }
})

test('有了自己的课：示例课不再排进计划、不占学习时间；只有示例课时照排', async () => {
  // 固定在上午：用真实时间时，晚上 11 点后（过了默认就寝时间）当天没有可排的时间，计划为空
  const morning = new Date(); morning.setHours(10, 0, 0, 0)
  const s = await setup({ llm: new FakeLlm(), now: () => morning })
  try {
    const { course } = await s.client.json('POST', '/api/sample', 201)
    const only = (await s.client.json('GET', '/api/plan?budgetMin=120', 200)).plan
    assert.ok(only.items.some((i: { courseId: string }) => i.courseId === course.id), '只有示例课时照排')
    const own = await analyzedCourse(s.client)
    await s.client.json('PATCH', `/api/courses/${own.course.id}`, 200, { json: { examAt: '2027-01-12' } })
    const plan = (await s.client.json('GET', '/api/plan?budgetMin=120', 200)).plan
    assert.ok(plan.items.length > 0)
    assert.ok(plan.items.every((i: { courseId: string }) => i.courseId !== course.id), '示例课不占自己的课的时间')
    // 单看示例课（课程页的计划）照排
    const single = (await s.client.json('GET', `/api/plan?courseId=${course.id}&budgetMin=120`, 200)).plan
    assert.ok(single.items.length > 0)
  } finally {
    await s.cleanup()
  }
})

function pointsQuestions(points: { questions?: { id: string }[]; questionIds?: string[] }[]): string[] {
  return points.flatMap((p) => p.questions?.map((q) => q.id) ?? p.questionIds ?? [])
}

test('不是示例课没有回放；删了示例课能从首页再导入，留下的回放记录会清掉', async () => {
  const s = await setup({ llm: null })
  try {
    const plain = await s.client.createCourse('高等数学')
    await s.client.json('GET', `/api/courses/${plain.id}/sample/replay`, 404)
    await s.client.json('GET', '/api/courses/nope/sample/replay', 404)

    const first = await s.client.json('POST', '/api/sample', 201)
    await s.client.json('DELETE', `/api/courses/${first.course.id}`, 200)
    const metaRows = () => all<{ key: string }>(s.handle.ctx.db, "SELECT key FROM meta WHERE key LIKE 'sample_replay:%'").length
    assert.equal(metaRows(), 1, '删课接口不管回放记录')
    assert.deepEqual(await s.client.json('GET', '/api/sample', 200), { available: true, courseId: null, lessonId: null })
    assert.equal(metaRows(), 0)

    const second = await s.client.json('POST', '/api/sample', 201)
    assert.notEqual(second.course.id, first.course.id)
    await s.client.json('GET', `/api/courses/${second.course.id}/sample/replay`, 200)
  } finally {
    await s.cleanup()
  }
})

test('学生自己的课程包冒充不了示例课（manifest 里的 sample 被去掉）', async () => {
  const s = await setup({ llm: null })
  try {
    const zip = await JSZip.loadAsync(bytes())
    const m = JSON.parse(await zip.file('manifest.json')!.async('string'))
    zip.file('manifest.json', JSON.stringify({ ...m, sample: { id: 'linear-algebra', version: 1, lessonId: 'les_x' } }))
    const forged = await zip.generateAsync({ type: 'uint8array' })
    const form = new FormData()
    form.append('file', new Blob([forged as Uint8Array<ArrayBuffer>]), 'x.cpack')
    const r = await s.client.json('POST', '/api/packs/import', 201, { form })
    assert.equal(r.course.pack.sample, undefined)
    await s.client.json('GET', `/api/courses/${r.course.id}/sample/replay`, 404)
    assert.deepEqual(await s.client.json('GET', '/api/sample', 200), { available: true, courseId: null, lessonId: null })
  } finally {
    await s.cleanup()
  }
})

test('示例包坏了（缺回放）或没带上：报错，不留下半门课；拷到别处也能导入', async () => {
  const s = await setup({ llm: null })
  const dir = mkdtempSync(join(tmpdir(), 'ecw-sample-'))
  try {
    const zip = await JSZip.loadAsync(bytes())
    zip.remove(SAMPLE_REPLAY_FILE)
    const broken = join(dir, 'broken.cpack')
    writeFileSync(broken, await zip.generateAsync({ type: 'uint8array' }))
    await assert.rejects(importSample(s.handle.ctx, broken), /示例课的文件坏了/)
    await assert.rejects(importSample(s.handle.ctx, join(dir, 'missing.cpack')), /没有带示例课/)
    assert.equal((await s.client.json('GET', '/api/courses', 200)).courses.length, 0)
    // 好的包拷一份到别处也能导入（便携包里的位置不同）
    const copy = join(dir, 'ok.cpack')
    cpSync(SAMPLE_PACK_PATH, copy)
    const res = await importSample(s.handle.ctx, copy)
    assert.equal(res.created, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    await s.cleanup()
  }
})

test('有 Key：示例课和普通课一样能开课，用包里的分段计划（开课不调模型）', async () => {
  const llm = new FakeLlm()
  const s = await setup({ llm })
  try {
    const { course, lessonId } = await s.client.json('POST', '/api/sample', 201)
    const rp = await s.client.json('GET', `/api/courses/${course.id}/sample/replay`, 200)
    const opened = await s.client.json('POST', `/api/courses/${course.id}/lessons/${lessonId}/sessions`, 201, { json: {} })
    assert.equal(opened.session.status, 'open')
    assert.deepEqual(opened.plan.segments.map((x: { title: string }) => x.title), rp.plan.segments.map((x: { title: string }) => x.title))
    assert.equal(llm.calls.length, 0)
    // 开过课以后课程表里这节课不再是「没上过」，前端不再放回放（看学生自己的这节课）
    const syl = await s.client.json('GET', `/api/courses/${course.id}/syllabus`, 200)
    assert.equal(syl.syllabus.chapters[0].lessons[0].status, 'doing')
  } finally {
    await s.cleanup()
  }
})
