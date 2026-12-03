import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { get } from './db.ts'
import { insertGen, listGen } from './qgen/store.ts'
import { GENERATED_FILE } from './qgen/pack.ts'
import { makeGenValidator } from './qgen/validate.ts'
import { PAPER_A, analyzedCourse, setup } from './test-helpers.ts'
import type { TestClient } from './test-helpers.ts'

async function download(c: TestClient, courseId: string): Promise<Uint8Array> {
  const res = await c.get(`/api/courses/${courseId}/pack`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/zip')
  assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename=".*\.cpack"; filename\*=UTF-8''/)
  return new Uint8Array(await res.arrayBuffer())
}

function packForm(bytes: Uint8Array, fields: Record<string, string> = {}): FormData {
  const form = new FormData()
  form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), 'course.cpack')
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  return form
}

/** 比较考点：只看学生能看到的内容（origin 导入后记为 pack） */
function comparable(points: any[]) {
  return points.map((p) => ({
    id: p.id,
    name: p.name,
    aliases: [...p.aliases].sort(),
    tier: p.tier,
    stats: p.stats,
    questionIds: [...p.questionIds].sort(),
    questions: p.questions.map((q: any) => [q.paperId, q.id, q.stem, q.score]).sort(),
  }))
}

test('课程包往返：导出再导入得到相同的考点、题目和修正；不含原件和进度', async () => {
  const s = await setup()
  const c = s.client
  try {
    const { course } = await analyzedCourse(c)
    const pts0 = await c.json('GET', `/api/courses/${course.id}/points`, 200)
    const det = pts0.points.find((p: any) => p.name === '行列式的计算')
    const eq = pts0.points.find((p: any) => p.name === '矩阵方程')
    await c.json('POST', `/api/courses/${course.id}/overrides`, 201, {
      json: { overrides: [{ op: 'rename', pointId: det.id, name: '行列式' }, { op: 'set_tier', pointId: eq.id, tier: 'key' }] },
    })
    // 有进度的课程导出时不带进度
    await c.json('POST', `/api/courses/${course.id}/attempts`, 201, {
      json: { questionId: det.questionIds[0], correct: true, confidence: 'sure', seconds: 60 },
    })
    const before = await c.json('GET', `/api/courses/${course.id}/points`, 200)
    const bytes = await download(c, course.id)

    // 包内容：只有公开层文件
    const zip = await JSZip.loadAsync(bytes)
    assert.deepEqual(Object.keys(zip.files).sort(), ['manifest.json', 'overrides.jsonl', 'papers.jsonl', 'points.jsonl', 'questions.jsonl', 'sources.jsonl'])
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
    assert.equal(manifest.formatVersion, 1)
    assert.equal(manifest.course.name, '线性代数')
    assert.equal(manifest.includesOriginals, false)
    assert.deepEqual(manifest.years, ['2022-2023', '2023-2024'])
    assert.ok(manifest.promptVersions.extract_paper)
    const all = (await Promise.all(Object.values(zip.files).map((f) => f.async('string')))).join('\n')
    assert.equal(all.includes('2022-2023期末A卷.txt'), false, '不含文件名')
    assert.equal(all.includes('某某大学 2022-2023学年第一学期'), false, '不含原件文字')
    assert.equal(/attempt|mastery|stability|ecw_token|DEEPSEEK/i.test(all), false, '不含作答、进度、凭证')
    const srcLines = (await zip.file('sources.jsonl')!.async('string')).trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(Object.keys(srcLines[0]).sort(), ['id', 'kind', 'pages', 'role', 'size'])

    // 先预览，再导入
    const inspect = await c.json('POST', '/api/packs/inspect', 200, { form: packForm(bytes) })
    assert.deepEqual(inspect.counts, { papers: 2, questions: 7, points: 4, effectivePoints: 4, overrides: 2, lessons: 0, plans: 0, clips: 0 })
    const imported = await c.json('POST', '/api/packs/import', 201, { form: packForm(bytes, { examAt: '2027-01-12', base: 'some' }) })
    const nc = imported.course
    assert.notEqual(nc.id, course.id)
    assert.equal(nc.name, '线性代数')
    assert.equal(nc.origin, 'pack')
    assert.equal(nc.examAt, '2027-01-12')
    assert.equal(nc.base, 'some')
    assert.equal(nc.pack.includesOriginals, false)
    assert.deepEqual(imported.counts, { papers: 2, questions: 7, points: 4, effectivePoints: 4, overrides: 2, lessons: 0, plans: 0, clips: 0 })

    const after = await c.json('GET', `/api/courses/${nc.id}/points`, 200)
    assert.deepEqual(comparable(after.points), comparable(before.points))
    assert.ok(after.points.every((p: any) => p.origin === 'pack'))
    assert.equal(after.points.find((p: any) => p.id === det.id).name, '行列式')
    assert.equal(after.overrides, 2)
    assert.deepEqual(after.coverage, before.coverage)

    // 导入的课没有原件、没有进度，但可以直接练习
    assert.equal((await c.json('GET', `/api/courses/${nc.id}/sources`, 200)).sources.length, 0)
    assert.equal((await c.json('GET', `/api/courses/${nc.id}/attempts`, 200)).attempts.length, 0)
    const m = await c.json('GET', `/api/courses/${nc.id}/mastery`, 200)
    assert.equal(m.states.length, 4)
    assert.ok(m.states.every((x: any) => x.phase === 'unseen' && x.base === 'some'))
    const qs = (await c.json('GET', `/api/courses/${nc.id}/questions`, 200)).questions
    assert.equal(qs.length, 7)
    await c.json('POST', `/api/courses/${nc.id}/attempts`, 201, { json: { questionId: qs[0].id, correct: true, confidence: 'sure', seconds: 30 } })

    // 再导出一次：考点和题目一致（包可以继续转发）
    const again = await JSZip.loadAsync(await download(c, nc.id))
    for (const f of ['points.jsonl', 'questions.jsonl', 'papers.jsonl', 'overrides.jsonl']) {
      const a = (await zip.file(f)!.async('string')).replaceAll('"origin":"model"', '"origin":"pack"')
      assert.equal(await again.file(f)!.async('string'), a, f)
    }
    // 改名导入
    const renamed = await c.json('POST', '/api/packs/import', 201, { form: packForm(bytes, { name: '线代（室友版）' }) })
    assert.equal(renamed.course.name, '线代（室友版）')
    assert.equal(renamed.course.examAt, null)
  } finally {
    await s.cleanup()
  }
})

async function zipOf(files: Record<string, string | Uint8Array>, opts: { createFolders?: boolean } = {}): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(files)) zip.file(name, data, { createFolders: opts.createFolders ?? false })
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

/** 把 zip 里某个条目在本地头和中央目录里声明的解压大小改掉，返回改了几处 */
function lieAboutSize(bytes: Uint8Array, name: string, fake: number): number {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dec = new TextDecoder()
  let n = 0
  for (let i = 0; i + 46 < bytes.length; i++) {
    const sig = dv.getUint32(i, true)
    if (sig === 0x04034b50) {
      const len = dv.getUint16(i + 26, true)
      if (dec.decode(bytes.subarray(i + 30, i + 30 + len)) === name) {
        dv.setUint32(i + 22, fake, true)
        n++
      }
    } else if (sig === 0x02014b50) {
      const len = dv.getUint16(i + 28, true)
      if (dec.decode(bytes.subarray(i + 46, i + 46 + len)) === name) {
        dv.setUint32(i + 24, fake, true)
        n++
      }
    }
  }
  return n
}

const MANIFEST = JSON.stringify({
  formatVersion: 1,
  course: { name: '测试课' },
  years: [],
  contributors: [],
  license: 'CC BY-NC-SA 4.0',
  createdAt: '2026-12-01T00:00:00.000Z',
  promptVersions: {},
  includesOriginals: false,
})

test('课程包导入防护：路径穿越、绝对路径、压缩炸弹、条目过多、格式错误', async () => {
  const s = await setup({ limits: { packEntryBytes: 64 * 1024, packTotalBytes: 100 * 1024, packMaxEntries: 10, packBytes: 512 * 1024 } })
  const c = s.client
  const importErr = async (bytes: Uint8Array, status = 400) => (await c.json('POST', '/api/packs/import', status, { form: packForm(bytes) })).error as string
  try {
    // 最小的合法包
    const ok = await c.json('POST', '/api/packs/import', 201, { form: packForm(await zipOf({ 'manifest.json': MANIFEST })) })
    assert.equal(ok.course.name, '测试课')

    assert.match(await importErr(await zipOf({ 'manifest.json': MANIFEST, '../evil.json': '{}' })), /不安全的路径/)
    assert.match(await importErr(await zipOf({ 'manifest.json': MANIFEST, 'a/../../evil.json': '{}' })), /不安全的路径/)
    assert.match(await importErr(await zipOf({ 'manifest.json': MANIFEST, '/etc/passwd': 'x' })), /不安全的路径/)
    assert.match(await importErr(await zipOf({ 'manifest.json': MANIFEST, 'C:/evil.txt': 'x' })), /不安全的路径/)

    // 压缩炸弹：2 MB 的 0 压缩后只有几 KB，单条超过 64 KB 上限
    const bomb = await zipOf({ 'manifest.json': MANIFEST, 'questions.jsonl': '0'.repeat(2 * 1024 * 1024) })
    assert.ok(bomb.byteLength < 20 * 1024)
    assert.match(await importErr(bomb), /太大/)
    // 每条都不超，但加起来超过总上限：边解压边计数
    const sum = await zipOf({
      'manifest.json': MANIFEST,
      'papers.jsonl': '\n'.repeat(60 * 1024),
      'questions.jsonl': '\n'.repeat(60 * 1024),
    })
    assert.match(await importErr(sum), /总大小/)

    // 声明的大小造假（写成 100 字节），实际解压 2 MB：边解压边计数，到上限就停
    const liar = await zipOf({ 'manifest.json': MANIFEST, 'questions.jsonl': '0'.repeat(2 * 1024 * 1024) })
    assert.equal(lieAboutSize(liar, 'questions.jsonl', 100), 2)
    assert.match(await importErr(liar), /questions\.jsonl 解压后太大/)

    const many: Record<string, string> = { 'manifest.json': MANIFEST }
    for (let i = 0; i < 12; i++) many[`img/${i}.png`] = 'x'
    assert.match(await importErr(await zipOf(many)), /条目太多/)

    assert.match(await importErr(new TextEncoder().encode('not a zip')), /zip/)
    assert.match(await importErr(await zipOf({ 'points.jsonl': '' })), /manifest/)
    assert.match(await importErr(await zipOf({ 'manifest.json': '{"formatVersion":2}' })), /manifest/)
    assert.match(
      await importErr(await zipOf({ 'manifest.json': MANIFEST, 'questions.jsonl': '{"id":"q1","paperId":"nope"}\n' })),
      /questions\.jsonl 第 1 行/,
    )
    assert.match(
      await importErr(await zipOf({ 'manifest.json': MANIFEST, 'points.jsonl': 'not json\n' })),
      /不是合法 JSON/,
    )
    // 压缩包本身超过上限 → 413
    const huge = new Uint8Array(600 * 1024)
    crypto.getRandomValues(huge.subarray(0, 65536))
    assert.equal((await c.req('POST', '/api/packs/import', { form: packForm(huge) })).status, 413)
    // 没有文件
    await c.json('POST', '/api/packs/import', 400, { form: new FormData() })
    // 只有成功的那一次建了课
    assert.equal((await c.json('GET', '/api/courses', 200)).courses.length, 1)
  } finally {
    await s.cleanup()
  }
})

test('导出不存在的课程 → 404；空课程也能导出', async () => {
  const s = await setup()
  try {
    await s.client.json('GET', '/api/courses/nope/pack', 404)
    const course = await s.client.createCourse('空课')
    await s.client.upload(course.id, [{ name: 'A.txt', data: PAPER_A }], 'past_paper')
    const bytes = await download(s.client, course.id)
    const zip = await JSZip.loadAsync(bytes)
    assert.equal(await zip.file('points.jsonl')!.async('string'), '')
  } finally {
    await s.cleanup()
  }
})

test('课程包计数：带合并修正时，预览和导入都给出修正重放后的考点数（和导入后考点页一致）', async () => {
  const s = await setup()
  const c = s.client
  try {
    const { course } = await analyzedCourse(c)
    const pts = (await c.json('GET', `/api/courses/${course.id}/points`, 200)).points
    const det = pts.find((p: any) => p.name === '行列式的计算')
    const eq = pts.find((p: any) => p.name === '矩阵方程')
    await c.json('POST', `/api/courses/${course.id}/overrides`, 201, { json: { op: 'merge', from: [eq.id], into: det.id } })
    const bytes = await download(c, course.id)
    const inspect = await c.json('POST', '/api/packs/inspect', 200, { form: packForm(bytes) })
    assert.equal(inspect.counts.points, pts.length, 'points 仍是基础层条数')
    assert.equal(inspect.counts.effectivePoints, pts.length - 1)
    const imported = await c.json('POST', '/api/packs/import', 201, { form: packForm(bytes) })
    assert.equal(imported.counts.effectivePoints, pts.length - 1)
    const after = await c.json('GET', `/api/courses/${imported.course.id}/points`, 200)
    assert.equal(after.points.length, imported.counts.effectivePoints)
  } finally {
    await s.cleanup()
  }
})

test('AI 模拟题独立往返，保留题型、评分要点和核对结果，可以离线看解答，不带原作者账单', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const { course } = await analyzedCourse(s.client)
  const { db } = s.handle.ctx
  const { points } = await s.client.json('GET', `/api/courses/${course.id}/points`, 200)
  const pointId = points[0].id
  const base = { pointId, score: 4, count: 1, existing: new Set<string>() }
  const rows = [
    makeGenValidator({ ...base, response: 'blank' })({ questions: [{
      stem: '若 $A=\\begin{pmatrix}2&0\\\\0&5\\end{pmatrix}$，则其行列式为 ____。',
      answer: '10', solution: '对角矩阵取对角线乘积。', check: { kind: 'det', A: [[2, 0], [0, 5]] },
    }] })[0],
    makeGenValidator({ ...base, response: 'short_text' })({ questions: [{
      stem: '用自己的话说明对角矩阵怎样相乘。', answer: '对应的对角元素相乘。', reference: '从矩阵乘法的定义出发。',
      rubric: [{ text: '指出非对角元素为零', score: 2 }, { text: '说明对角元素的乘法', score: 2 }], solution: '逐行计算。',
    }] })[0],
    makeGenValidator({ ...base, response: 'true_false' })({ questions: [{ stem: '所有对角矩阵都是可逆矩阵。', answer: '错' }] })[0],
  ]
  for (const q of rows) insertGen(db, course.id, q, { model: '仅原作者可见', promptVersion: 'test', costYuan: 0.03, at: '2026-12-02' })
  const bytes = await download(s.client, course.id)
  const zip = await JSZip.loadAsync(bytes)
  const contents = await zip.file(GENERATED_FILE)!.async('string')
  const lines = contents.trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines.length, 3)
  assert.ok(lines.every((l) => l.source === 'ai'))
  assert.doesNotMatch(contents, /仅原作者可见|costYuan|createdAt|attempt/)
  const preview = await s.client.json('POST', '/api/packs/inspect', 200, { form: packForm(bytes) })
  assert.deepEqual([preview.counts.generated, preview.counts.questions], [3, 7])
  const { course: imported } = await s.client.json('POST', '/api/packs/import', 201, { form: packForm(bytes) })
  assert.deepEqual([imported.counts.generated, imported.counts.questions], [3, 7])
  const restored = listGen(db, imported.id)
  assert.deepEqual(restored.map((g) => g.q), listGen(db, course.id).map((g) => g.q))
  for (const g of restored) {
    const stored = get<{ origin: string; cost_yuan: number }>(db, 'SELECT origin, cost_yuan FROM qgen_questions WHERE course_id = ? AND id = ?', imported.id, g.q.id)!
    assert.deepEqual([stored.origin, stored.cost_yuan], ['pack', 0])
    const { solution, canGenerate } = await s.client.json('GET', `/api/courses/${imported.id}/questions/${g.q.id}/solution`, 200)
    assert.equal(canGenerate, false)
    assert.equal(solution.by, g.verified ? 'answer' : 'model')
    assert.match(solution.text, /答案：/)
  }
  const again = await JSZip.loadAsync(await download(s.client, imported.id))
  assert.equal(await again.file(GENERATED_FILE)!.async('string'), contents)
  const verified = lines.find((l) => l.verifiedKind)
  for (const bad of [[{ ...verified, answer: '20' }], [{ ...verified, source: 'teacher' }], [verified, verified]]) {
    zip.file(GENERATED_FILE, bad.map((q) => JSON.stringify(q)).join('\n'))
    const invalid = await zip.generateAsync({ type: 'uint8array' })
    await s.client.json('POST', '/api/packs/import', 400, { form: packForm(invalid) })
  }
  assert.equal((await s.client.json('GET', '/api/courses', 200)).courses.length, 2)
})
