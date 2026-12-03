import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LlmJsonRequest } from '@exam/core'
import { FakeLlm, PAPER_A, PAPER_B, analyzedCourse, setup, type TestClient } from './test-helpers.ts'
import { getCourse } from './repo.ts'
import { slideSnippets } from './lessons/common.ts'

class MaterialsLlm extends FakeLlm {
  override async chatJson<T>(req: LlmJsonRequest<T>) {
    const user = String(req.user)
    let raw: unknown
    switch (req.step) {
      case 'classify_source':
        raw = { role: 'notes' }
        break
      case 'extract_material': {
        const parts: { part: number; text: string }[] = JSON.parse(user.slice(user.indexOf('\n') + 1))
        const names = ['行列式的计算', '矩阵方程', '伴随矩阵', '迹的性质']
        raw = { points: names.flatMap((name) => parts.flatMap((p) => {
          if (!p.text.includes(name)) return []
          return [{ name, aliases: [], description: `复习${name}。`, refs: [{ part: p.part, developed: true,
            mark: p.text.includes(`不考${name}`) ? `不考${name}` : p.text.includes(`必考${name}`) ? `必考${name}` : null }] }]
        })) }
        break
      }
      case 'extract_exercises':
        raw = { questions: [
          { part: 1, response: 'math_steps', stem: '解矩阵方程 $AX = B$，其中 $A$ 可逆。', topic: '矩阵方程' },
          { part: 1, response: 'short_text', stem: '用矩阵方程表示这个线性系统。', topic: '矩阵方程' },
        ] }
        break
      case 'merge_material': {
        const { existing, candidates } = JSON.parse(user) as Record<string, { id: string; name: string }[]>
        raw = { groups: candidates.map((p) => ({ name: p.name, members: [p.id], existing: existing.find((e) => e.name === p.name)?.id ?? null })) }
        break
      }
      case 'syllabus': {
        const refs = [...user.matchAll(/^(P\d+) (.+?)｜/gm)].map((m) => ({ ref: m[1], name: m[2].split('（')[0] }))
        const rank = (name: string) => name === '行列式的计算' || name === '伴随矩阵' ? 1 : 2
        raw = { chapters: [2, 1].flatMap((n) => {
          const lessons = refs.filter((p) => rank(p.name) === n).map((p) => ({
            ref: `L${p.ref.slice(1)}`, title: p.name, kind: 'exam', points: [p.ref], prereqs: [], goal: `学会${p.name}`, keywords: [p.name],
          }))
          return lessons.length ? [{ title: `第${n}章`, lessons }] : []
        }) }
        break
      }
      default:
        return super.chatJson(req)
    }
    this.calls.push({ step: req.step, user })
    let data: T
    try {
      data = req.validate(raw)
    } catch (error) {
      if (req.step !== 'syllabus') throw error
      // 模拟模型收到校验原因后再排一次，这份资料的假回复坚持沿用全考点课。
      this.calls.push({ step: req.step, user: (error as Error).message })
      data = req.validate(raw)
    }
    return { data, usage: { promptTokens: 10, completionTokens: 10, model: '假模型' }, cached: false, costYuan: 0 }
  }
}

async function analyze(c: TestClient, root: string, body = {}) {
  const { job } = await c.json('POST', `${root}/analyze`, 202, { json: body })
  const done = await c.waitJob(job.id)
  assert.equal(done.status, 'done', done.error)
  return done
}

test('统一资料入口：自动判断、手动改类型，重复上传保留手动结果', async () => {
  const s = await setup({ llm: new MaterialsLlm() })
  const { client: c } = s
  try {
    const { id } = await c.createCourse()
    const root = `/api/courses/${id}`
    const inputs = [
      { name: '第1章课件.txt', data: '第1章 行列式的计算' },
      { name: '这本教材.txt', data: '行列式采用按行展开' },
      { name: '第一次作业.txt', data: '计算三阶行列式。' },
      { name: '材料.txt', data: '将概念以小节分开。' },
    ]
    const response = await c.upload(id, inputs)
    assert.equal(response.status, 201)
    const { sources } = await response.json()
    assert.deepEqual(sources.map((source: { role: string }) => source.role), ['slides', 'textbook', 'exercises', 'notes'])
    assert.equal(s.llm.stepsCalled('classify_source'), 1)
    const sourcePath = `${root}/sources/${sources[3].id}`
    assert.equal((await c.json('PATCH', sourcePath, 200, { json: { role: 'exercises' } })).source.role, 'exercises')
    const repeated = (await (await c.upload(id, [inputs[3]])).json()).sources[0]
    assert.equal(repeated.role, 'exercises')
    assert.equal(repeated.duplicate, true)
    assert.equal(s.llm.stepsCalled('classify_source'), 1)
    assert.equal((await c.json('PATCH', sourcePath, 200, { json: { auto: true } })).source.role, 'notes')
    assert.equal((await c.json('GET', root, 200)).course.basis, null)
  } finally {
    await s.cleanup()
  }
})

test('资料分析：分层、习题练习、章节顺序，加入和删除往年卷后切换依据', async () => {
  const s = await setup({ llm: new MaterialsLlm(), autoSyllabus: true })
  const { client: c } = s
  try {
    const { id } = await c.createCourse()
    const root = `/api/courses/${id}`
    const up = await c.upload(id, [
      { name: '第2章课件.md', data: '# 第2章 方程与矩阵\n矩阵方程\n迹的性质' },
      { name: '第1章课件.md', data: '# 第1章 行列式\n行列式的计算\n伴随矩阵' },
      { name: '老师划的重点.txt', data: '必考行列式的计算。\n不考伴随矩阵。' },
      { name: '矩阵作业.txt', data: '解矩阵方程 AX = B，其中 A 可逆。\n用矩阵方程表示这个线性系统。' },
    ])
    assert.equal(up.status, 201)
    const quote = await c.json('GET', `${root}/analyze/quote`, 200)
    assert.deepEqual([quote.basis, quote.papers, quote.materials, quote.exercises, quote.needsModel], ['materials', 0, 3, 1, true])
    const job = await analyze(c, root)
    assert.deepEqual(job.steps.map((step: { key: string }) => step.key.split(':')[0]), ['material', 'material', 'material', 'material', 'stats', 'syllabus'])
    assert.equal(job.steps[4].result.basis, 'materials')
    assert.equal(job.steps[4].result.exercises, 2)
    assert.equal((await c.json('GET', root, 200)).course.basis, 'materials')
    const result = await c.json('GET', `${root}/points`, 200)
    const points = new Map<string, any>(result.points.map((p: any) => [p.name, p]))
    const det = points.get('行列式的计算')
    const equation = points.get('矩阵方程')
    assert.deepEqual([det.tier, equation.tier, points.get('迹的性质').tier, points.get('伴随矩阵').tier], ['must', 'key', 'low', 'none'])
    assert.deepEqual([det.priorityWeight, equation.priorityWeight, points.get('迹的性质').priorityWeight].map(Math.round), [50, 33, 17])
    assert.equal(det.slideRefs[0].page, 1)
    assert.equal(equation.stats.papersTotal, 0)
    assert.equal(equation.stats.totalScore, 0)
    const exercises = (await c.json('GET', `${root}/questions`, 200)).questions
    assert.equal(exercises.length, 2)
    assert.ok(exercises.every((q: any) => q.pointId === equation.id && q.sourceRole === 'exercises'))
    assert.equal((await c.json('GET', `${root}/papers`, 200)).papers.length, 0)
    const practice = await c.json('GET', `${root}/points/${equation.id}/practice`, 200)
    assert.deepEqual(practice.questions.map((q: { id: string }) => q.id).sort(), exercises.map((q: { id: string }) => q.id).sort())
    assert.ok(practice.lesson)
    await c.json('POST', `${root}/attempts`, 201, { json: {
      pointId: equation.id, questionId: practice.questions[0].id, correct: true, confidence: 'maybe', seconds: 25,
    } })
    const attempted = await c.json('GET', `${root}/points/${equation.id}/practice`, 200)
    assert.equal(attempted.questions.find((q: { id: string }) => q.id === practice.questions[0].id).attempts.total, 1)
    const syllabusInput = s.llm.calls.find((call) => call.step === 'syllabus')!.user
    assert.match(syllabusInput, /原资料章节顺序\n1\. 第1章 行列式\n2\. 第2章 方程与矩阵/)
    assert.match(syllabusInput, /知识点所在章节：.*→ [12]/)
    const syllabus = await c.json('GET', `${root}/syllabus`, 200)
    assert.deepEqual(syllabus.syllabus.chapters.map((chapter: { title: string }) => chapter.title), ['第1章', '第2章'])
    await c.json('POST', `${root}/overrides`, 201, { json: { op: 'set_tier', pointId: equation.id, tier: 'must' } })
    const updated = (await c.json('GET', `${root}/points`, 200)).points.find((p: any) => p.id === equation.id)
    assert.equal(updated.tier, 'must')
    const materialReads = s.llm.stepsCalled('extract_material')
    await analyze(c, root)
    assert.equal(s.llm.stepsCalled('extract_material'), materialReads)
    assert.equal(s.llm.stepsCalled('syllabus'), 2)

    const paper = (await (await c.upload(id, [{ name: '2022期末卷.txt', data: PAPER_A }], 'past_paper')).json()).sources[0]
    assert.equal((await c.json('GET', `${root}/analyze/quote`, 200)).basis, 'papers')
    assert.equal((await c.json('GET', root, 200)).course.basis, 'materials')
    await analyze(c, root)
    assert.equal((await c.json('GET', root, 200)).course.basis, 'papers')
    assert.match(s.llm.calls.filter((call) => call.step === 'syllabus').at(-1)!.user, /0 基础，计算题为主/)
    const paperPoints = await c.json('GET', `${root}/points`, 200)
    const picked = paperPoints.points.find((p: any) => p.id === equation.id)
    assert.deepEqual([picked.stats.papersHit, picked.stats.papersTotal, picked.stats.totalScore], [1, 1, 10])
    assert.equal(picked.questions.length, 3)
    assert.ok(picked.questions.some((q: any) => q.sourceRole === 'exercises'))
    assert.equal((await c.json('GET', `${root}/papers`, 200)).papers[0].questionCount, 4)

    await c.json('DELETE', `${root}/sources/${paper.id}`, 200)
    await analyze(c, root)
    assert.equal((await c.json('GET', root, 200)).course.basis, 'materials')
    const restored = (await c.json('GET', `${root}/points`, 200)).points.find((p: any) => p.id === equation.id)
    assert.equal(restored.tier, 'must')
    assert.equal(restored.questions.length, 2)
    assert.equal(restored.stats.papersTotal, 0)
  } finally {
    await s.cleanup()
  }
})

test('只有笔记时可以分析，提示资料偏少', async () => {
  const s = await setup({ llm: new MaterialsLlm() })
  const { client: c } = s
  try {
    const { id } = await c.createCourse()
    const root = `/api/courses/${id}`
    assert.equal((await c.upload(id, [{ name: '笔记.txt', data: '行列式的计算，按任一行展开。' }])).status, 201)
    await analyze(c, root)
    const { course } = await c.json('GET', root, 200)
    assert.equal(course.basis, 'materials')
    assert.equal(course.materialsSparse, true)
    const { points } = await c.json('GET', `${root}/points`, 200)
    assert.deepEqual(points.map((p: any) => [p.name, p.tier, p.priorityWeight]), [['行列式的计算', 'low', 100]])
  } finally {
    await s.cleanup()
  }
})

test('课程包：按资料建的课（含习题）导出再导入，资料类型、习题和归属、分层、分析依据、课程表都还在，能出模拟卷', async () => {
  const s = await setup({ llm: new MaterialsLlm(), autoSyllabus: true })
  const { client: c } = s
  try {
    const { id } = await c.createCourse('线代（资料）')
    const root = `/api/courses/${id}`
    assert.equal((await c.upload(id, [
      { name: '第1章课件.md', data: '# 第1章 行列式\n行列式的计算\n伴随矩阵' },
      { name: '第2章课件.md', data: '# 第2章 方程与矩阵\n矩阵方程\n迹的性质' },
      { name: '老师划的重点.txt', data: '必考行列式的计算。\n不考伴随矩阵。' },
      { name: '矩阵作业.txt', data: '解矩阵方程 AX = B，其中 A 可逆。\n用矩阵方程表示这个线性系统。' },
    ])).status, 201)
    await analyze(c, root)
    const before = (await c.json('GET', `${root}/points`, 200)).points
    const tiers = (pts: any[]) => Object.fromEntries(pts.map((p: any) => [p.name, p.tier]))
    assert.deepEqual(tiers(before), { 行列式的计算: 'must', 矩阵方程: 'key', 迹的性质: 'low', 伴随矩阵: 'none' })

    const res = await c.get(`${root}/pack`)
    assert.equal(res.status, 200)
    const bytes = new Uint8Array(await res.arrayBuffer())
    const form = () => {
      const f = new FormData()
      f.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), 'course.cpack')
      return f
    }
    const inspect = await c.json('POST', '/api/packs/inspect', 200, { form: form() })
    assert.deepEqual([inspect.counts.papers, inspect.counts.exercises, inspect.counts.questions], [0, 2, 2])
    assert.ok(inspect.counts.lessons > 0, '课程表能直接用')
    const imported = await c.json('POST', '/api/packs/import', 201, { form: form() })
    const nid = imported.course.id
    const nroot = `/api/courses/${nid}`
    assert.equal((await c.json('GET', nroot, 200)).course.basis, 'materials')
    const after = (await c.json('GET', `${nroot}/points`, 200)).points
    assert.deepEqual(tiers(after), tiers(before), '导入后分层不变（不会全变成不考）')
    const eq = after.find((p: any) => p.name === '矩阵方程')
    assert.equal(eq.description, '复习矩阵方程。')
    assert.ok(eq.priorityWeight > 0)
    const questions = (await c.json('GET', `${nroot}/questions`, 200)).questions
    assert.equal(questions.length, 2)
    assert.ok(questions.every((q: any) => q.pointId === eq.id && q.sourceRole === 'exercises'))
    assert.equal((await c.json('GET', `${nroot}/papers`, 200)).papers.length, 0, '习题不算往年卷')
    assert.ok((await c.json('GET', `${nroot}/syllabus`, 200)).syllabus.chapters.length > 0)
    const mock = await c.json('POST', `${nroot}/mocks`, 201, { json: { length: 'quick' } })
    assert.ok(mock.mock.questions > 0)
  } finally {
    await s.cleanup()
  }
})

/** 划重点：只给写了「极大无关组的求法」「二次型」的行出候选；归并时按意思（共同的关键词）挂到卷子里的考点 */
class OutlineLlm extends FakeLlm {
  override async chatJson<T>(req: LlmJsonRequest<T>) {
    const user = String(req.user)
    let raw: unknown
    if (req.step === 'extract_material') {
      const parts: { part: number; text: string }[] = JSON.parse(user.slice(user.indexOf('\n') + 1))
      raw = { points: parts.flatMap((p) => p.text.split('\n').flatMap((line) => {
        const name = line.includes('极大无关组的求法') ? '极大无关组的求法' : line.includes('二次型') ? '二次型的规范形' : null
        return name ? [{ name, aliases: [], description: `复习${name}。`, refs: [{ part: p.part, developed: false, mark: line.trim() }] }] : []
      })) }
    } else if (req.step === 'merge_material') {
      const { existing, candidates } = JSON.parse(user) as Record<string, { id: string; name: string }[]>
      raw = { groups: candidates.map((c) => ({
        name: c.name, members: [c.id],
        existing: existing.find((e) => ['极大无关组', '行列式'].some((k) => c.name.includes(k) && e.name.includes(k)))?.id ?? null,
      })) }
    } else return super.chatJson(req)
    this.calls.push({ step: req.step, user })
    return { data: req.validate(raw), usage: { promptTokens: 10, completionTokens: 10, model: '假模型' }, cached: false, costYuan: 0 }
  }
}

test('先分析往年卷、后传划重点：划重点的说法和考点名不一样也能对上（交给模型按意思归并），对不上的写进步骤结果；只是新加划重点时不清掉以前的必考标记', async () => {
  const s = await setup({ llm: new OutlineLlm() })
  const { client: c } = s
  try {
    // 先只传卷子分析，再传「不考极大无关组的求法」
    const { course } = await analyzedCourse(c)
    const root = `/api/courses/${course.id}`
    const tierOf = async (name: string) => (await c.json('GET', `${root}/points`, 200)).points.find((p: any) => p.name === name)?.tier
    assert.equal(await tierOf('向量组的极大无关组'), 'key')
    assert.equal((await c.upload(course.id, [{ name: '老师划的重点.txt', data: '不考极大无关组的求法。\n了解：二次型的规范形' }], 'outline')).status, 201)
    const quote = await c.json('GET', `${root}/analyze/quote`, 200)
    assert.equal(quote.materials, 1)
    const job = await analyze(c, root)
    assert.ok(s.llm.calls.some((x) => x.step === 'merge_material' && x.user.includes('极大无关组的求法')), '划重点的条目交给模型和考点对')
    assert.equal(await tierOf('向量组的极大无关组'), 'none', '老师说不考：对上了')
    const stats = job.steps.find((x: any) => x.key === 'stats')
    assert.deepEqual(stats.result.outlineUnmatched, [{ name: '二次型的规范形', signal: 'low' }], '对不上的不静默丢掉')
    assert.equal(await tierOf('二次型的规范形'), undefined, '按往年卷分析时不为它新建考点')

    // 第一次分析就带着划重点（卷子归并时给了必考标记）；之后再加一份：以前的必考标记还在；删掉那份才清
    const second = await c.createCourse('线代二')
    const root2 = `/api/courses/${second.id}`
    const tier2 = async (name: string) => (await c.json('GET', `${root2}/points`, 200)).points.find((p: any) => p.name === name)?.tier
    for (const [name, data] of [['2022-2023期末A卷.txt', PAPER_A], ['2023-2024期末A卷.txt', PAPER_B]]) {
      assert.equal((await c.upload(second.id, [{ name, data }], 'past_paper')).status, 201)
    }
    const first = (await (await c.upload(second.id, [{ name: '第一份划重点.txt', data: '必考：无关组' }], 'outline')).json()).sources[0]
    await analyze(c, root2)
    assert.equal(await tier2('向量组的极大无关组'), 'must')
    assert.equal((await c.upload(second.id, [{ name: '第二份划重点.txt', data: '了解：二次型的规范形' }], 'outline')).status, 201)
    await analyze(c, root2)
    assert.equal(await tier2('向量组的极大无关组'), 'must', '只是新加了一份划重点：卷子归并时给的必考标记照留')
    await c.json('DELETE', `${root2}/sources/${first.id}`, 200)
    await analyze(c, root2)
    assert.equal(await tier2('向量组的极大无关组'), 'key', '给出必考的那份删了：标记清掉')
  } finally {
    await s.cleanup()
  }
})

test('课件和教材片段：教材也算；出处写文件名，整份只有一页的 .md 写最近的小节标题', async () => {
  const s = await setup({ llm: new MaterialsLlm() })
  const { client: c } = s
  try {
    const { id } = await c.createCourse('概率论')
    assert.equal((await c.upload(id, [{ name: '概率论课件.md', data: '# 第 1 页 样本空间\n随机试验的所有可能结果组成样本空间。\n\n# 第 6 页 全概率公式\n全概率公式把复杂事件拆成几种情况。' }], 'slides')).status, 201)
    assert.equal((await c.upload(id, [{ name: '概率论教材.txt', data: '1.4 全概率公式与贝叶斯公式\n全概率公式：设 B1…Bn 是一个划分。' }], 'textbook')).status, 201)
    const course = getCourse(s.handle.ctx.db, id)!
    const hits = slideSnippets(s.handle.ctx, course.id, ['全概率公式'], 3)
    assert.equal(hits.length, 2)
    assert.equal(hits[0].source, '概率论课件.md 「第 6 页 全概率公式」')
    assert.match(hits[1].source, /^概率论教材\.txt /)
    assert.equal(slideSnippets(s.handle.ctx, course.id, ['样本空间'], 3)[0].source, '概率论课件.md 「第 1 页 样本空间」')
  } finally {
    await s.cleanup()
  }
})
