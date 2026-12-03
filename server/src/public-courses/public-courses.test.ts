/**
 * 公共课包：每个包都能导入，导入后考点、分层、题、课程表、分段计划和包里一致；
 * 没 Key 时能练习（换数题、看着答案和思路自评）、能出一套快速小测且不花钱；老师资料给了分层时包里的分层让位。
 * 包里文字的扫描和程序核对答案的重算在 scripts/public-courses/content.test.ts。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { DEFAULT_LIMITS } from '../config.ts'
import { type Db, all, run } from '../db.ts'
import { readPack } from '../pack.ts'
import { getCourse, loadBasePoints, updatePointData } from '../repo.ts'
import { FakeLlm, setup } from '../test-helpers.ts'
import { PUBLIC_DIR, importPublicCourse, publicCatalog, publicMark, readPublicFile, reconcileTeacherTiers } from './index.ts'
import { publicCourseHooks } from './hooks.ts'

const IDS = ['calculus-1', 'calculus-2', 'linear-algebra', 'probability', 'physics-1', 'modern-history']

/** 模拟学生传了一份资料（分析读过它）：只写资料行，页面不要 */
function addSource(db: Db, courseId: string, id: string, fileName: string, role: string) {
  run(db, `INSERT INTO sources (course_id, id, file_name, kind, role, size, ord, created_at) VALUES (?, ?, ?, 'docx', ?, 10, 1, ?)`,
    courseId, id, fileName, role, new Date().toISOString())
}

async function packOf(id: string) {
  const bytes = new Uint8Array(readFileSync(join(PUBLIC_DIR, `${id}.cpack`)))
  return { bytes, pack: await readPack(bytes, DEFAULT_LIMITS), file: await readPublicFile(bytes) }
}

test('六门公共课都在，列表里有课程名、章节数、知识点数、题数、简介', async () => {
  const list = await publicCatalog()
  assert.deepEqual(list.map((e) => e.info.id), IDS)
  for (const { info } of list) {
    const { pack, file } = await packOf(info.id)
    assert.equal(info.name, pack.manifest.course.name)
    assert.equal(info.chapters, file.chapters.length)
    assert.equal(info.points, pack.points.length)
    assert.equal(info.questions, pack.papers.reduce((n, p) => n + p.questions.length, 0))
    assert.ok(info.intro.length > 4 && info.note.includes('为准'))
    assert.match(pack.manifest.license, /自编/)
    assert.equal(pack.manifest.course.school, undefined)
    assert.ok(info.bytes < 512 * 1024, `${info.id} 包 ${info.bytes} 字节`)
  }
})

for (const id of IDS) {
  test(`导入「${id}」：考点、分层、题、课程表、分段计划和包里一致，课程标「公共课包」`, async () => {
    const s = await setup({ llm: null })
    try {
      const { pack, file } = await packOf(id)
      const st0 = await s.client.json('GET', '/api/public-courses', 200)
      assert.equal(st0.courses.find((c: { id: string }) => c.id === id).courseId, null)

      const r = await s.client.json('POST', `/api/public-courses/${id}/import`, 201, { json: { base: 'some', examAt: '2027-01-10' } })
      assert.equal(r.created, true)
      const co = r.course
      assert.equal(co.origin, 'pack')
      assert.equal(co.base, 'some')
      assert.equal(co.examAt?.slice(0, 10), '2027-01-10')
      assert.equal(co.basis, 'materials', '没有往年卷，按资料估计')
      assert.equal(co.pack.publicCourse.id, id)
      assert.equal(co.pack.publicCourse.note, file.note)
      assert.equal(co.materialsSparse, false)
      const low = pack.points.find((p) => file.points[p.id].tier === 'low')!
      const recall = await s.client.json('PUT', `/api/courses/${co.id}/afterexam/recall`, 200, { json: { marks: { [low.id]: 'hit' } } })
      assert.match(recall.recall.rateText, /了解级的考了 1 个/)
      assert.doesNotMatch(recall.recall.rateText, /往年/)
      assert.equal(co.counts.papers, 0, '包里的题都是练习题，不算往年卷')
      const questions = pack.papers.reduce((n, p) => n + p.questions.length, 0)
      assert.equal(co.counts.questions, questions)
      assert.deepEqual(r.counts, { chapters: file.chapters.length, points: pack.points.length, questions, lessons: r.counts.lessons, plans: r.counts.lessons })

      // 考点：数量、分层（必考 / 重点 / 了解）和包里一致，每个至少 3 道题
      const pts = (await s.client.json('GET', `/api/courses/${co.id}/points`, 200)).points as { id: string; tier: string; questions: unknown[]; description?: string }[]
      assert.equal(pts.length, pack.points.length)
      for (const p of pts) {
        assert.equal(p.tier, file.points[p.id].tier === 'low' ? 'low' : file.points[p.id].tier, p.id)
        assert.ok(p.questions.length >= 3, `${p.id} 只有 ${p.questions.length} 道题`)
        assert.equal(p.description, file.points[p.id].description)
      }
      for (const t of ['must', 'key', 'low']) assert.ok(pts.some((p) => p.tier === t), `有${t}`)

      // 课程表：不过期、来自课程包、每节课都有分段计划
      const syl = await s.client.json('GET', `/api/courses/${co.id}/syllabus`, 200)
      const lessons = syl.syllabus.chapters.flatMap((c: { lessons: unknown[] }) => c.lessons)
      assert.equal(syl.stale, false)
      assert.equal(syl.syllabus.origin, 'pack')
      assert.equal(lessons.length, pack.lessons!.syllabus.chapters.reduce((n, c) => n + c.lessons.length, 0))
      assert.equal(lessons.length, r.counts.lessons)
      assert.ok(lessons.every((l: { hasPlan: boolean; status: string }) => l.hasPlan && l.status === 'todo'))
      assert.equal(pack.lessons!.syllabus.pointsHash, syl.syllabus.pointsHash ?? pack.lessons!.syllabus.pointsHash)
      const cover = new Set(lessons.flatMap((l: { pointIds: string[] }) => l.pointIds))
      assert.ok(pts.every((p) => cover.has(p.id)), '每个知识点都有课')

      // 再导入一次：返回同一门，不重复
      const again = await s.client.json('POST', `/api/public-courses/${id}/import`, 200, { json: {} })
      assert.equal(again.created, false)
      assert.equal(again.course.id, co.id)
      const st1 = await s.client.json('GET', '/api/public-courses', 200)
      assert.equal(st1.courses.find((c: { id: string }) => c.id === id).courseId, co.id)
      assert.equal((await s.client.json('GET', '/api/courses', 200)).courses.length, 1)
    } finally {
      await s.cleanup()
    }
  })
}

test('包里的考点指纹就是导入后的指纹（课程表不会显示考点有变化）', async () => {
  const s = await setup({ llm: null })
  try {
    for (const id of IDS) {
      const { pack } = await packOf(id)
      const r = await s.client.json('POST', `/api/public-courses/${id}/import`, 201, { json: {} })
      const row = all<{ points_hash: string }>(s.handle.ctx.db, 'SELECT points_hash FROM syllabus WHERE course_id = ?', r.course.id)[0]
      assert.equal(row.points_hash, pack.lessons!.syllabus.pointsHash, id)
    }
  } finally {
    await s.cleanup()
  }
})

test('没 Key 也能练：看答案和思路、自评、换数题都不调模型', async () => {
  const s = await setup({ llm: null })
  try {
    const r = await s.client.json('POST', '/api/public-courses/probability/import', 201, { json: { base: 'zero' } })
    const id = r.course.id
    const { file, pack } = await packOf('probability')
    const pts = (await s.client.json('GET', `/api/courses/${id}/points`, 200)).points as { id: string; name: string }[]
    // 有母题的知识点：练习页能出换数题
    const classical = pts.find((p) => p.name === '古典概型')!
    const prac = await s.client.json('GET', `/api/courses/${id}/points/${classical.id}/practice`, 200)
    assert.ok(prac.variants.some((v: { family: string }) => v.family === 'classical_probability'))
    assert.ok(prac.questions.length >= 3)
    const v = await s.client.json('GET', '/api/math/variants/classical_probability', 200)
    assert.ok(v.stem)
    // 每道题都有答案和思路（存好的，不调模型）
    for (const q of prac.questions) {
      const sol = await s.client.json('GET', `/api/courses/${id}/questions/${q.id}/solution`, 200)
      assert.equal(sol.canGenerate, false)
      const source = pack.papers.flatMap((p) => p.questions).find((item) => item.id === q.id)!.answer!.source
      if (source === 'ai_consensus' || source === 'ai_single') assert.equal(sol.solution.by, 'model')
      else assert.deepEqual([sol.solution.by, sol.solution.source], ['answer', source])
      assert.equal(sol.solution.text, file.solutions[q.id])
    }
    // 自评记一次
    const q = prac.questions[0]
    const a = await s.client.json('POST', `/api/courses/${id}/attempts`, 201, {
      json: { questionId: q.id, pointId: classical.id, correct: true, confidence: 'maybe', seconds: 60, grader: 'self', novel: true },
    })
    assert.ok(a.attempt ?? a)
  } finally {
    await s.cleanup()
  }
})

for (const id of IDS) {
  test(`没 Key 出一套快速小测（${id}）：都是现成的题，不花钱，能开考、交卷`, async () => {
    const s = await setup({ llm: null })
    try {
      const r = await s.client.json('POST', `/api/public-courses/${id}/import`, 201, { json: {} })
      const d = await s.client.json('POST', `/api/courses/${r.course.id}/mocks`, 201, { json: { length: 'quick' } })
      assert.equal(d.draft.quote.needsModel, false, JSON.stringify(d.draft.quote))
      assert.equal(d.draft.ready, true)
      assert.equal(d.mock.from.publicMock, true)
      assert.equal(d.mock.from.year, '模拟卷 2', '照包里第二套模拟卷的结构')
      for (const length of ['half', 'full']) {
        await s.client.json('DELETE', `/api/mocks/${d.mock.id}`, 200).catch(() => null)
        const x = await s.client.json('POST', `/api/courses/${r.course.id}/mocks`, 201, { json: { length } })
        assert.equal(x.draft.quote.needsModel, false, `${length}：${JSON.stringify(x.draft.quote)}`)
      }
      const q = await s.client.json('POST', `/api/courses/${r.course.id}/mocks`, 201, { json: { length: 'quick' } })
      const exam = await s.client.json('POST', `/api/mocks/${q.mock.id}/start`, 200)
      assert.equal(exam.mock.status, 'doing')
      const done = await s.client.json('POST', `/api/mocks/${q.mock.id}/submit`, 200, { json: { selfGrade: true } })
      assert.equal(done.mock.status, 'submitted')
      for (const it of done.items) {
        assert.notEqual(it.source, 'past')
        if (it.source === 'exercise') assert.equal(it.origin, '资料里的习题')
      }
    } finally {
      await s.cleanup()
    }
  })
}

test('老师资料给了分层：包里的分层修正让位（必考、不考、重点），学生自己改的不动', async () => {
  const s = await setup({ llm: null })
  try {
    const r = await s.client.json('POST', '/api/public-courses/linear-algebra/import', 201, { json: {} })
    const id = r.course.id
    const { db } = s.handle.ctx
    const mark = publicMark(getCourse(db, id)!)!
    assert.ok(mark.tierSeqs.length > 0)
    const base = loadBasePoints(db, id)
    const low = base.find((p) => p.id === 'la-det-def')!
    const must = base.find((p) => p.id === 'la-det-calc')!
    const other = base.find((p) => p.id === 'la-cramer')!
    // 学生自己把另一个「了解」改成必考
    await s.client.json('POST', `/api/courses/${id}/overrides`, 201, { json: { op: 'set_tier', pointId: other.id, tier: 'must' } })
    // 模拟分析读了老师的划重点：「行列式的定义」必考，「行列式的计算」不考
    const sid = 'a'.repeat(64)
    addSource(db, id, sid, '划重点.docx', 'outline')
    updatePointData(db, id, { ...low, materialRefs: [{ sourceId: sid, page: 1, role: 'outline', signal: 'must' }] })
    updatePointData(db, id, { ...must, materialRefs: [{ sourceId: sid, page: 1, role: 'outline', signal: 'exclude' }] })
    assert.equal(reconcileTeacherTiers(s.handle.ctx, id), 2)
    const pts = (await s.client.json('GET', `/api/courses/${id}/points`, 200)).points as { id: string; tier: string }[]
    assert.equal(pts.find((p) => p.id === low.id)!.tier, 'must')
    assert.equal(pts.find((p) => p.id === must.id)!.tier, 'none')
    assert.equal(pts.find((p) => p.id === other.id)!.tier, 'must', '学生自己改的还在')
    assert.equal(reconcileTeacherTiers(s.handle.ctx, id), 0, '再跑一次不变')
  } finally {
    await s.cleanup()
  }
})

test('挂钩：分析任务排课程表之前先合并分层；没开自动排课时不挂（分析步骤不变）', async () => {
  const off = await setup({ llm: null })
  try {
    assert.equal(off.handle.ctx.jobs.syllabusHook, null)
    publicCourseHooks(off.handle.ctx)
    assert.equal(off.handle.ctx.jobs.syllabusHook, null)
  } finally {
    await off.cleanup()
  }
  const on = await setup({ llm: new FakeLlm(), autoSyllabus: true })
  try {
    const calls: string[] = []
    const ctx = on.handle.ctx
    ctx.jobs.syllabusHook = async (courseId) => {
      calls.push(courseId)
      return { status: 'skipped', result: null }
    }
    publicCourseHooks(ctx)
    const r = await on.client.json('POST', '/api/public-courses/linear-algebra/import', 201, { json: {} })
    const id = r.course.id
    const low = loadBasePoints(ctx.db, id).find((p) => p.id === 'la-det-def')!
    const sid = 'b'.repeat(64)
    addSource(ctx.db, id, sid, '课件.pptx', 'slides')
    updatePointData(ctx.db, id, { ...low, materialRefs: [{ sourceId: sid, page: 3, role: 'slides', signal: 'emphasis' }] })
    await ctx.jobs.syllabusHook!(id)
    assert.deepEqual(calls, [id])
    const pts = (await on.client.json('GET', `/api/courses/${id}/points`, 200)).points as { id: string; tier: string }[]
    assert.equal(pts.find((p) => p.id === low.id)!.tier, 'key', '课件标了重点：了解 → 重点')
  } finally {
    await on.cleanup()
  }
})

test('删了公共课能再导入；包坏了不留半门课', async () => {
  const s = await setup({ llm: null })
  const dir = mkdtempSync(join(tmpdir(), 'ecw-public-'))
  try {
    const r = await s.client.json('POST', '/api/public-courses/calculus-1/import', 201, { json: { name: '高数上（期末）' } })
    assert.equal(r.course.name, '高数上（期末）')
    await s.client.json('DELETE', `/api/courses/${r.course.id}`, 200)
    // 答案和思路、配好的答案跟着课程删掉
    assert.equal(all(s.handle.ctx.db, "SELECT key FROM meta WHERE key LIKE 'solution:%'").length, 0)
    assert.equal(all(s.handle.ctx.db, 'SELECT * FROM qgen_keys').length, 0)
    const again = await s.client.json('POST', '/api/public-courses/calculus-1/import', 201, { json: {} })
    assert.notEqual(again.course.id, r.course.id)
    await s.client.json('POST', '/api/public-courses/no-such-course/import', 404, { json: {} })
    await s.client.json('POST', '/api/public-courses/..%2Fx/import', 400, { json: {} })

    // 坏包：public-course.json 里多一个包里没有的知识点 → 整包不导入，不留半门课
    const zip = await JSZip.loadAsync(readFileSync(join(PUBLIC_DIR, 'probability.cpack')))
    const f = JSON.parse(await zip.file('public-course.json')!.async('string'))
    f.points['pr-nope'] = { tier: 'must', description: '' }
    zip.file('public-course.json', JSON.stringify(f))
    writeFileSync(join(dir, 'probability.cpack'), await zip.generateAsync({ type: 'uint8array' }))
    const before = all(s.handle.ctx.db, 'SELECT id FROM courses').length
    await assert.rejects(importPublicCourse(s.handle.ctx, 'probability', { base: 'zero' }, dir), /坏了/)
    assert.equal(all(s.handle.ctx.db, 'SELECT id FROM courses').length, before)
    // 文件名和包里的 id 对不上的不列（上面那个坏包读得出简介，照样列出，导入时才拦下）
    writeFileSync(join(dir, 'other-name.cpack'), readFileSync(join(PUBLIC_DIR, 'linear-algebra.cpack')))
    writeFileSync(join(dir, 'broken.cpack'), new Uint8Array([1, 2, 3]))
    assert.deepEqual((await publicCatalog(dir)).map((e) => e.info.id), ['probability'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
    await s.cleanup()
  }
})

test('同学课程包的两个入口提示从公共课开始，保留专用导入的答案和分层', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const { bytes } = await packOf('linear-algebra')
  for (const path of ['/api/packs/inspect', '/api/packs/import']) {
    const form = new FormData()
    form.append('file', new Blob([bytes]), '线性代数.cpack')
    const result = await s.client.json('POST', path, 400, { form })
    assert.match(result.error, /从公共课开始/)
  }
  assert.equal((await s.client.json('GET', '/api/courses', 200)).courses.length, 0)
})

test('公共课包保留人工答案、程序核对和模型解答的区别', async (t) => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const found = new Set<string>()
  for (const id of IDS) {
    const { pack, file } = await packOf(id)
    const { course } = await s.client.json('POST', `/api/public-courses/${id}/import`, 201, { json: {} })
    for (const q of pack.papers.flatMap((p) => p.questions)) {
      const source = q.answer?.source
      if (!source || found.has(source)) continue
      const { solution } = await s.client.json('GET', `/api/courses/${course.id}/questions/${q.id}/solution`, 200)
      if (solution.by === 'program') continue
      if (source === 'ai_consensus' || source === 'ai_single') assert.equal(solution.by, 'model')
      else assert.deepEqual([solution.by, solution.source], ['answer', source])
      assert.equal(solution.text, file.solutions[q.id])
      found.add(source)
    }
  }
  assert.ok(found.has('code_verified') && found.has('teacher') && found.has('ai_consensus'), [...found].join('、'))
})
