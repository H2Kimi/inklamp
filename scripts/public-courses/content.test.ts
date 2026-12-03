/**
 * 公共课包的内容：
 * - 扫包里全部文字：没有学校名、老师名、卷号、教材出版信息；
 * - 程序核对过的题全部重算一遍（母题按种子重新生成，线代按矩阵、高数与概率按算式、物理按指定单位核对）；
 * - 和大纲一致：章节、知识点、分层、说明；每个知识点至少 3 道题，每道题都有答案和思路，按要点判分的题都有评分要点；
 * - 两套模拟卷的结构和大纲里写的一样。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { extract, math, mock } from '../../packages/core/src/index.ts'
import type { Question } from '../../packages/core/src/index.ts'
import { PUBLIC_COURSE_FILE, PublicCourseFileSchema } from '../../server/src/public-courses/format.ts'
import { COURSES, OUT_DIR, lessonId, pointId } from './build.ts'
import { forbiddenIn } from './draft.ts'
import { checkNumeric, checkQuantity, valueOf } from './numeric.ts'
import { displayDesc } from './display.ts'
import { allLessons, allPoints } from './spec.ts'
import { matchVariants } from '../../server/src/practice.ts'
import { setup } from '../../server/src/test-helpers.ts'
import { reviewCalculus2 } from './calculus-2-review.ts'
import { createRequire } from 'node:module'

async function texts(id: string): Promise<Map<string, string>> {
  const zip = await JSZip.loadAsync(readFileSync(join(OUT_DIR, `${id}.cpack`)))
  const out = new Map<string, string>()
  for (const name of Object.keys(zip.files)) out.set(name, await zip.file(name)!.async('string'))
  return out
}

/** JSON 里的字符串全部取出来（中文可能被转义） */
function strings(x: unknown, out: string[] = []): string[] {
  if (typeof x === 'string') out.push(x)
  else if (Array.isArray(x)) for (const y of x) strings(y, out)
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) strings(k, out), strings(v, out)
  return out
}

function parseAll(name: string, text: string): unknown[] {
  if (name.endsWith('.jsonl')) return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  return [JSON.parse(text)]
}

// 首版概率包的这两题用分数给次品率，现行母题已改用百分数。按原题指纹和原题数据精确复算。
const originalMixtures = new Map([
  ['b3801be328b4d500', { family: 'total_probability', seed: 336635479 }],
  ['c2903e24336ef9ad', { family: 'bayes', seed: 1450013710 }],
])

function checkOriginalMixture(q: Question): void {
  assert.equal(extract.questionIdFor(q.stem, q.options), q.id)
  const fractions = [...q.stem.matchAll(/\$\\frac\{(\d+)\}\{(\d+)\}\$/g)].map(m => math.q(`${m[1]}/${m[2]}`))
  assert.equal(fractions.length, 4)
  const [first, second, rate1, rate2] = fractions
  assert.equal(math.qs(math.qAdd(first, second)), '1')
  const total = math.qAdd(math.qMul(first, rate1), math.qMul(second, rate2))
  const bayes = q.familyId === 'bayes'
  const event = bayes ? 'A_{2}\\mid B' : 'B'
  assert.ok(q.stem.includes(`求${bayes ? ' ' : '抽到次品的概率 '}$P(${event})$`))
  const value = bayes ? math.qDiv(math.qMul(second, rate2), total) : total
  const answer = `概率：$P(${event})=${math.qToLatex(value)}$`
  assert.equal(q.answer?.content, answer)
  assert.deepEqual(q.answer.spec, { type: 'text', value: answer })
}

test('扫描用的规则：认得出学校、老师、卷号和教材出版信息，不误伤「中学为体」', () => {
  for (const bad of ['某某大学数学系', '某大学物理（上）', '某大学物理系', '王老师说', '2023-2024 学年第一学期', '高等教育出版社', '第七版', 'B 卷', '军官学校', '京师大学堂', '李教授']) {
    assert.ok(forbiddenIn(bad), bad)
  }
  for (const ok of ['大学物理（上）', '以「中学为体，西学为用」为指导思想', '以你们的教材和老师为准', '1919 年五四运动', '学生在课堂上'])
    assert.equal(forbiddenIn(ok), null, ok)
})

for (const c of COURSES) {
  test(`${c.name}：包里全部文字没有学校名、老师名、卷号和教材出版信息`, async () => {
    const t = await texts(c.id)
    assert.ok(t.size >= 10)
    for (const [name, text] of t) {
      for (const row of parseAll(name, text)) {
        for (const s of strings(row)) assert.equal(forbiddenIn(s), null, `${name}：${s.slice(0, 120)}`)
      }
    }
    const manifest = JSON.parse(t.get('manifest.json')!)
    assert.equal(manifest.course.school, undefined)
    assert.match(manifest.license, /自编/)
    assert.deepEqual(manifest.years, [])
  })

  test(`${c.name}：程序核对过的题全部重算一遍`, async () => {
    const t = await texts(c.id)
    const file = PublicCourseFileSchema.parse(JSON.parse(t.get(PUBLIC_COURSE_FILE)!))
    const qs = parseAll('questions.jsonl', t.get('questions.jsonl')!) as Question[]
    let program = 0
    for (const q of qs) {
      const ck = file.checks[q.id]
      assert.ok(ck, `${q.id} 没写核对方式`)
      if (ck.by === 'family') {
        assert.equal(q.answer?.source, 'code_verified')
        assert.equal(q.familyId, ck.family)
        const original = c.id === 'probability' && originalMixtures.get(q.id)
        if (original) {
          assert.deepEqual(ck, { by: 'family', ...original })
          checkOriginalMixture(q)
          program++
          continue
        }
        const v = math.variantFamily(ck.family)!.make(ck.seed)
        assert.equal(v.stem, q.stem, `${q.id} 母题题干对不上`)
        assert.deepEqual(q.answer?.spec, v.answer, `${q.id} 母题答案对不上`)
        const display = q.answer.content.split('\n\n', 1)[0]
        assert.equal(display, v.params.answerContent, `${q.id} 显示答案与母题不一致`)
        if (c.id === 'physics-1' || c.id === 'calculus-2') {
          assert.ok(math.verifyAnswer(v.answer, display).ok, q.stem)
          for (const step of math.exampleSteps(v.params.family, ck.seed).steps) assert.ok(file.solutions[q.id].includes(step), q.id)
        }
        program++
      } else if (ck.by === 'matrix') {
        const spec = { kind: ck.kind, A: ck.A, ...(ck.B ? { B: ck.B } : {}) } as mock.CheckSpec
        const r = mock.runCheck(spec)
        assert.ok(r, `${q.id} 矩阵算不出来`)
        assert.ok(mock.stemHasMatrices(q.stem, spec), `${q.id} 题干里没有核对用的矩阵`)
        assert.ok(mock.claimMatches(r!, ck.claim), `${q.id} 答案 ${ck.claim} 和程序算的 ${r!.content} 对不上`)
        if (q.answer?.spec && q.answer.spec.type !== 'text' && q.answer.spec.type !== 'choice') {
          assert.ok(math.verifyAnswer(q.answer.spec, ck.claim).ok || mock.claimMatches(r!, q.answer.content), `${q.id} 判分用的答案和程序算的对不上`)
        }
        program++
      } else if (ck.by === 'numeric') {
        if (c.check === 'physics' && ck.kind === 'value') {
          assert.equal(checkQuantity(ck.f, ck.claim), true, q.id)
          const advertised = valueOf(ck.claim)!
          const answer = q.answer!
          assert.ok(answer.spec?.type === 'text' || answer.spec?.type === 'scalar', q.id)
          const printedValue = answer.content.split('\n\n', 1)[0].replace(/\$/g, '')
          const displayed = math.parseCalculusExpression(printedValue, []).node.evaluate()
          assert.equal(valueOf(answer.spec.value), advertised, q.id)
          assert.ok(Math.abs(displayed - advertised) <= Math.abs(advertised) * 1e-12, q.id)
        } else {
          assert.equal(checkNumeric(ck, ck.claim), true, `${q.id}（${ck.kind}：${ck.f}）数值核对不过：${ck.claim}`)
        }
        program++
      } else if (ck.by === 'manual') {
        assert.equal(q.answer?.source, 'teacher', `${q.id} 人工编写的题标 teacher`)
      } else {
        assert.equal(q.answer?.source, 'ai_consensus', `${q.id} 不是程序核对的，不能标程序核对`)
      }
    }
    if (c.check !== 'none') assert.ok(program > 0, '至少有程序核对的题')
  })

  test(`${c.name}：和大纲一致，每个知识点至少 3 道题，每道题都有答案和思路`, async () => {
    const t = await texts(c.id)
    const file = PublicCourseFileSchema.parse(JSON.parse(t.get(PUBLIC_COURSE_FILE)!))
    const points = parseAll('points.jsonl', t.get('points.jsonl')!) as { id: string; name: string; questionIds: string[] }[]
    const qs = parseAll('questions.jsonl', t.get('questions.jsonl')!) as Question[]
    const papers = parseAll('papers.jsonl', t.get('papers.jsonl')!) as { id: string; year?: string; header: { minutes?: number; totalScore?: number } }[]
    const syl = JSON.parse(t.get('syllabus.json')!) as { chapters: { title: string; lessons: { id: string; pointIds: string[] }[] }[] }
    const plans = parseAll('lesson_plans.jsonl', t.get('lesson_plans.jsonl')!) as { lessonId: string; segments: unknown[] }[]

    assert.equal(file.id, c.id)
    assert.deepEqual(file.chapters.map((x) => x.title), c.chapters.map((x) => x.title))
    assert.deepEqual(points.map((p) => p.id), allPoints(c).map((p) => pointId(c, p)))
    for (const p of allPoints(c)) {
      const id = pointId(c, p)
      assert.equal(file.points[id].tier, p.tier)
      assert.equal(file.points[id].description, displayDesc(c.id, p.key, p.desc))
      assert.doesNotMatch(file.points[id].description, /[$\\]/, `${p.name} 的说明要是纯文字（考点页不渲染公式）`)
      assert.ok(points.find((x) => x.id === id)!.questionIds.length >= 3, `${p.name} 不到 3 道题`)
    }
    // 每道题：答案和思路；简答、论述、答案是文字的计算题：评分要点
    for (const q of qs) {
      assert.ok(file.solutions[q.id]?.trim(), `${q.id} 没有答案和思路`)
      assert.ok(q.answer?.content.trim(), `${q.id} 没有答案`)
      const needKey = q.response === 'short_text' || q.response === 'essay' || (q.response === 'math_steps' && q.answer?.spec?.type === 'text')
      if (needKey) {
        const k = file.keys[q.id]
        assert.ok(k?.rubric?.length, `${q.id} 没有评分要点`)
        assert.ok(Math.abs(k!.rubric!.reduce((n, r) => n + r.score, 0) - q.score) < 1e-9, `${q.id} 评分要点的分加起来不是 ${q.score}`)
      }
      if (q.response === 'choice_single') assert.equal(q.answer?.spec?.type === 'choice' && q.answer.spec.keys.length, 1)
    }
    // 课程表：一节课就是大纲里的一课，每节课都有分段计划
    const lessons = syl.chapters.flatMap((ch) => ch.lessons)
    assert.deepEqual(lessons.map((l) => l.id), allLessons(c).map((l) => lessonId(c, l.key)))
    assert.deepEqual(new Set(plans.map((p) => p.lessonId)), new Set(lessons.map((l) => l.id)))
    assert.ok(plans.every((p) => p.segments.length >= 3 && p.segments.length <= 5))
    // 两套模拟卷：照大纲的结构，总分 100
    assert.deepEqual(file.mockPaperIds, [`${c.prefix}-mock1`, `${c.prefix}-mock2`])
    for (const id of file.mockPaperIds) {
      const p = papers.find((x) => x.id === id)!
      const inPaper = qs.filter((q) => q.paperId === id)
      assert.equal(p.header.totalScore, 100)
      assert.equal(p.header.minutes, c.mock.minutes)
      assert.equal(inPaper.reduce((n, q) => n + q.score, 0), 100)
      for (const s of c.mock.sections) {
        const sec = inPaper.filter((q) => q.section === s.title)
        assert.equal(sec.length, s.count, `${id} ${s.title}`)
        assert.ok(sec.every((q) => q.response === s.response && q.score === s.score))
      }
      assert.equal(new Set(inPaper.map((q) => q.id)).size, inPaper.length)
    }
  })
}

test('物理量按量级核对，零和相差一倍的微观能量均判错', () => {
  const energy = '1.5 * 1.38e-23 * 300'
  assert.equal(checkQuantity(energy, '6.21e-21'), true)
  assert.equal(checkQuantity(energy, '0'), false)
  assert.equal(checkQuantity(energy, '3.105e-21'), false)
})

test('高数（下）逐题复核：按题面另列算式，重算所有计算、填空及数值型单选', async () => {
  const t = await texts('calculus-2')
  reviewCalculus2(parseAll('questions.jsonl', t.get('questions.jsonl')!) as Question[])
})

for (const id of ['physics-1', 'calculus-2']) {
  test(`${id}：导入后逐题打开答案和思路，离线也能看完整步骤`, async (t) => {
    const server = await setup({ llm: null })
    t.after(() => server.cleanup())
    const { course } = await server.client.json('POST', `/api/public-courses/${id}/import`, 201, { json: {} })
    const pack = await texts(id)
    const file = PublicCourseFileSchema.parse(JSON.parse(pack.get(PUBLIC_COURSE_FILE)!))
    const questions = parseAll('questions.jsonl', pack.get('questions.jsonl')!) as Question[]
    for (const q of questions) {
      const path = `/api/courses/${course.id}/questions/${q.id}/solution`
      const { solution, canGenerate } = await server.client.json('GET', path, 200)
      assert.equal(canGenerate, false, q.id)
      const body = solution.text ?? [solution.answer, ...solution.steps].join('\n')
      const reasoning = file.solutions[q.id].split(/^(?:答案|结论)[:：]/m, 1)[0].trim()
      assert.ok(reasoning.length > 0 && body.includes(reasoning), q.id)
    }
  })

  test(`${id}：课程表覆盖每个考点，练习入口认出全部指定母题，公开题面能排版`, async () => {
    const c = COURSES.find(c => c.id === id)!
    const t = await texts(id)
    const file = PublicCourseFileSchema.parse(JSON.parse(t.get(PUBLIC_COURSE_FILE)!))
    const qs = parseAll('questions.jsonl', t.get('questions.jsonl')!) as Question[]
    const points = parseAll('points.jsonl', t.get('points.jsonl')!) as { id: string; name: string; aliases: string[]; questionIds: string[] }[]
    const plans = parseAll('lesson_plans.jsonl', t.get('lesson_plans.jsonl')!) as { lessonId: string; segments: { pointIds: string[] }[] }[]
    for (const l of allLessons(c)) {
      const plan = plans.find(p => p.lessonId === lessonId(c, l.key))!
      assert.deepEqual(new Set(plan.segments.flatMap(s => s.pointIds)), new Set(l.points.map(p => pointId(c, p))), l.title)
      assert.doesNotMatch(JSON.stringify(plan), /真题|往年/)
    }
    const expected = allPoints(c).flatMap(p => p.families ?? [])
    assert.equal(new Set(expected).size, id === 'physics-1' ? 26 : 11)
    assert.deepEqual(new Set(qs.flatMap(q => q.familyId ? [q.familyId] : [])), new Set(expected))
    for (const p of allPoints(c)) {
      const point = points.find(x => x.id === pointId(c, p))!
      const stems = qs.filter(q => point.questionIds.includes(q.id)).map(q => q.stem)
      const offered = matchVariants(point, stems).map(v => v.family)
      for (const family of p.families ?? []) assert.ok(offered.some(f => f === family), `${point.name} 缺少换数题 ${family}`)
    }
    const katex = createRequire(new URL('../../web/package.json', import.meta.url))('katex')
    for (const q of qs) {
      const visible = [q.stem, ...(q.options ?? []), q.answer!.content, file.solutions[q.id], ...(file.keys[q.id]?.rubric ?? []).map(r => r.text)]
      for (const s of visible) {
        assert.equal((s.match(/\$/g)?.length ?? 0) % 2, 0, s)
        for (const [, formula] of s.matchAll(/\$([^$]+)\$/g)) {
          assert.doesNotThrow(() => katex.renderToString(formula, { throwOnError: true, strict: 'ignore' }), `${q.id}：${formula}`)
        }
      }
    }
  })
}
