/**
 * 出卷（草稿）：从数据库收集考点、掌握度、现成的题和做题记录，调 core 的 mock.assembleMock 组卷，存成 draft。
 * 草稿里还有两类没准备好的题：要 AI 新出的（source = generate）、没有答案的往年原题和习题（key = null），
 * 「开始」之前由 prepare.ts 准备好。报价按这两类估算（不调模型）。
 */
import { randomInt, randomUUID } from 'node:crypto'
import { learner, math, mock } from '@exam/core'
import type { AnswerSpec, Paper, Question, ResponseType } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { type EffectiveView, activeStates, effectiveView, givenAnswer, weightOf, weightsOf } from '../analysis.ts'
import { run } from '../db.ts'
import { type Course, listCourseAttempts } from '../repo.ts'
import { publicMark } from '../public-courses/index.ts'
import { matchVariants } from '../practice.ts'
import { SET_HINT, familyInputHint, inputHintFor } from './labels.ts'
import { type GenKey, type GenQuestion } from '../qgen/validate.ts'
import { getGen, getKey, listGen } from '../qgen/store.ts'
import { type Quote, currentPrice, quoteFor } from '../qgen/service.ts'
import { type InputShape, type ItemData, type ItemRow, type MockRow, insertMock, listMocks, usedInMocks } from './store.ts'

/** 最近几套模拟卷里出过的题、最近几天练过的题，这次不出 */
export const RECENT_MOCKS = 3
export const RECENT_DAYS = 3

/* ============================== 题目 → 考场里的样子和判法 ============================== */

/**
 * 往年填空题（答案开考后才配，组卷时还不知道）：题干里有矩阵、空前面是「A^3 =」「A^{-1} =」这种矩阵记号时，
 * 答案多半是同阶矩阵，给矩阵格子。「|A^*| =」「行列式 … =」「秩为」这类是数，不算。
 */
export function matrixBlankShape(stem: string): { rows: number; cols: number } | null {
  let ms: ReturnType<typeof math.extractLatexMatrices>
  try {
    ms = math.extractLatexMatrices(stem).filter((m) => m.env !== 'vmatrix' && m.env !== 'Vmatrix')
  } catch {
    return null
  }
  const blank = /_{2,}|＿{2,}|\\underline\{[^{}]*\}|（\s*）/.exec(stem)
  if (!ms.length || !blank) return null
  const before = math.normalizeMathChars(stem.slice(Math.max(0, blank.index - 30), blank.index)).replace(/\s+/g, '')
  const m = /(?:^|[^A-Za-z|\\}])((?:[A-Z](?:\^(?:\{[^{}]{1,6}\}|[0-9nkT*]))?[0-9]?){1,3})=$/.exec(before)
  if (!m || /\|$/.test(before.slice(0, -1))) return null
  const rows = ms[0].rows
  if (rows.length < 2 || !rows.every((r) => r.length === rows[0].length)) return null
  const transpose = /\^(?:\{T\}|T)/.test(m[1])
  return transpose ? { rows: rows[0].length, cols: rows.length } : { rows: rows.length, cols: rows[0].length }
}

export function inputFor(kind: mock.ItemKind, key: mock.ItemKey | null, options: string[] | undefined, response: ResponseType, family?: string, stem?: string): InputShape {
  if (kind === 'choice') return { type: 'choice', count: options?.length ?? 4, multi: response === 'choice_multi' }
  const spec = key?.gradeBy === 'program' ? key.spec : undefined
  if (spec?.type === 'matrix' && spec.rows.length > 0) return { type: 'matrix', rows: spec.rows.length, cols: spec.rows[0].length, ...(family === 'matrix_equation' ? { prefix: 'X' } : {}) }
  if (spec) {
    // 答案是一段文字的母题（方程组通解、特征对、分布列、概率…）：按母题给例子和写法，长的给多行
    const fh = spec.type === 'text' || spec.type === 'scalar' ? familyInputHint(family) : null
    if (fh) return { type: fh.multi ? 'lines' : 'line', placeholder: fh.placeholder, rule: fh.rule }
    const h = inputHintFor(spec.type)
    return spec.type === 'vector_set' || spec.type === 'independent_set' ? { type: 'lines', ...h } : { type: 'line', ...h }
  }
  if (kind === 'blank' || key?.gradeBy === 'match') {
    // 答案是矩阵的填空给矩阵格子（答案已知按答案的大小；还没配答案的按题干推）
    const blanks = key?.match?.blank ?? []
    const known = blanks.map(mock.blankMatrix).find((x) => x !== null)
    if (known) return { type: 'matrix', rows: known.length, cols: known[0].length }
    if (!key && stem) {
      const shape = matrixBlankShape(stem)
      if (shape) return { type: 'matrix', ...shape }
    }
    if (blanks.some(mock.isSetExpr)) return { type: 'line', ...SET_HINT }
    return { type: 'line', placeholder: '', rule: '' }
  }
  return { type: 'essay' }
}

/** 判断题没有选项时按「对 / 错」两个选项出 */
function choiceOptions(q: { response: ResponseType; options?: string[] }): string[] | undefined {
  if (q.options?.length) return q.options
  return q.response === 'true_false' ? ['对', '错'] : undefined
}

const tfLetter = (s: string) => (/^(对|正确|√)$/.test(s.trim()) ? 'A' : /^(错|错误|×)$/.test(s.trim()) ? 'B' : s)

function paperAnswerSource(source: NonNullable<Question['answer']>['source'] | undefined): mock.ItemKey['keyFrom'] {
  if (source === 'code_verified') return 'program'
  return source === 'ai_single' || source === 'ai_consensus' ? 'ai' : 'teacher'
}

/** 原题、习题自带的答案，或程序认得出的写法。 */
export function ownKey(q: Pick<Question, 'stem' | 'answer' | 'response'>, kind: mock.ItemKind): mock.ItemKey | null {
  if (kind !== 'choice') {
    let ex: math.ExampleSteps | null = null
    try {
      ex = math.stemSteps(q.stem)
    } catch {
      ex = null
    }
    if (ex) return { gradeBy: 'program', spec: ex.answer, reference: ex.answerContent, keyFrom: 'program' }
  }
  const spec = q.answer?.spec
  const keyFrom = paperAnswerSource(q.answer?.source)
  if (!spec) {
    // 只有答案原文（例如示例课的通解、二次型）：填空直接比对；大题让学生对照答案自评（不用 AI 配答案、不花钱）
    const given = givenAnswer(q)
    if (!given || kind === 'choice') return null
    return kind === 'blank'
      ? { gradeBy: 'match', match: { blank: [given] }, reference: given, keyFrom }
      : { gradeBy: 'rubric', rubric: [], reference: given, keyFrom }
  }
  if (spec.type === 'choice') return kind === 'choice' ? { gradeBy: 'match', match: { choice: spec.keys.map(tfLetter) }, reference: spec.keys.join('、'), keyFrom } : null
  if (spec.type === 'text') return kind === 'blank' ? { gradeBy: 'match', match: { blank: [spec.value] }, reference: spec.value, keyFrom } : null
  if (kind === 'choice') return null
  return { gradeBy: 'program', spec: spec as AnswerSpec, reference: q.answer?.content ?? '', keyFrom }
}

/** AI 配的答案 → 判法 */
export function keyFromGenKey(k: GenKey, kind: mock.ItemKind, keyFrom: mock.ItemKey['keyFrom'] = 'ai'): mock.ItemKey {
  if (kind === 'choice') return { gradeBy: 'match', match: { choice: k.answer.split(',').map((x) => tfLetter(x)) }, reference: k.answer.split(',').join('、'), keyFrom }
  if (kind === 'blank' || !k.rubric?.length) return { gradeBy: 'match', match: { blank: [k.answer, ...(k.alternatives ?? [])] }, reference: k.answer, keyFrom }
  return { gradeBy: 'rubric', rubric: k.rubric, reference: `${k.reference ?? ''}\n\n答案：${k.answer}`.trim(), keyFrom }
}

/** AI 出的题 → 判法（程序核对过的按程序算的答案判） */
export function keyFromGen(g: GenQuestion, kind: mock.ItemKind): mock.ItemKey {
  if (g.verified?.spec) return { gradeBy: 'program', spec: g.verified.spec, reference: g.reference ? `${g.reference}\n\n答案：${g.verified.content}` : g.verified.content, keyFrom: 'program' }
  if (g.verified?.blank) return { gradeBy: 'match', match: { blank: [g.verified.blank] }, reference: g.verified.content, keyFrom: 'program' }
  if (kind === 'choice') return { gradeBy: 'match', match: { choice: g.answer.split(',') }, reference: g.answer.split(',').join('、'), keyFrom: 'ai' }
  if (kind === 'blank' || !g.rubric?.length) return { gradeBy: 'match', match: { blank: [g.answer, ...(g.alternatives ?? [])] }, reference: g.answer, keyFrom: 'ai' }
  return { gradeBy: 'rubric', rubric: g.rubric, reference: `${g.reference ?? ''}\n\n答案：${g.answer}`.trim(), keyFrom: 'ai' }
}

/** AI 出的题放进卷子：题面、判法、输入方式 */
export function itemDataFromGen(g: GenQuestion, response: ResponseType): ItemData {
  const kind = mock.kindOf(response)
  const key = keyFromGen(g, kind)
  return {
    kind,
    response,
    stem: g.stem,
    ...(g.options?.length ? { options: g.options } : {}),
    ai: { verified: !!g.verified },
    key,
    input: inputFor(kind, key, g.options, response, undefined, g.stem),
    ...(g.solution ? { brief: g.solution } : {}),
  }
}

/* ============================== 收集候选 ============================== */

/* 有自己的往年卷就照往年卷。公共课原有的两套模拟卷可以提供卷面结构，章节习题只用来挑题。 */
export function templatePapers(view: EffectiveView, course: Course): Paper[] {
  const exams = view.examPapers.filter((p) => p.questions.length)
  if (exams.length) return exams
  const mark = publicMark(course)
  if (!mark) return []
  // 早期公共课标记里没有模拟卷编号，旧包用年份栏保存了「模拟卷 1」「模拟卷 2」。
  return view.papers.filter((p) => p.sourceRole === 'exercises' && p.questions.length &&
    (mark.mockPaperIds ? mark.mockPaperIds.includes(p.id) : /^模拟卷\s*\d+$/.test(p.year ?? '')))
}

/** 一道往年题的出处：同一道题出现在几套卷里时取年份最新的一套 */
function questionIndex(papers: Paper[]) {
  const out = new Map<string, { q: Question; paper: Paper; exercise: boolean }>()
  // 同一道题既是习题又有真实卷面出处时，优先显示往年卷。
  const sorted = [...papers].sort((a, b) => Number(b.sourceRole === 'exercises') - Number(a.sourceRole === 'exercises') || (a.year ?? '').localeCompare(b.year ?? ''))
  for (const p of sorted) {
    for (const q of p.questions) out.set(q.id, { q, paper: p, exercise: p.sourceRole === 'exercises' })
  }
  return out
}

/* ============================== 出卷 ============================== */

export interface Draft {
  mock: MockRow
  items: ItemRow[]
}

export interface DraftQuote extends Quote {
  /** 要不要调模型（AI 出题或配答案） */
  needsModel: boolean
}

export function draftQuote(ctx: AppContext, items: ItemRow[]): DraftQuote {
  const gen = new Map<string, { response: ResponseType; count: number }>()
  for (const it of items) {
    if (it.source !== 'generate') continue
    const k = `${it.pointId}\u0000${it.data.response}`
    const g = gen.get(k) ?? { response: it.data.response, count: 0 }
    g.count++
    gen.set(k, g)
  }
  const keys = items.filter((it) => it.source !== 'generate' && !it.data.key).map((it) => ({ response: it.data.response }))
  const graded = items.filter((it) => (it.data.kind === 'calc' || it.data.kind === 'text') && (it.source === 'generate' ? true : !it.data.key || it.data.key.gradeBy === 'rubric')).length
  const q = quoteFor(currentPrice(ctx), [...gen.values()], keys, graded)
  return { ...q, needsModel: q.generate + q.keys > 0 }
}

/**
 * 组一套新卷（草稿）。同一门课没开始的旧草稿删掉（每门课只留一份草稿）。
 */
export function createDraft(ctx: AppContext, course: Course, length: mock.MockLength, seed = randomInt(1, 2 ** 31 - 1)): Draft {
  const { db } = ctx
  const view: EffectiveView = effectiveView(db, course.id)
  const templates = templatePapers(view, course)
  const live = view.points.filter((p) => p.tier !== 'none')
  if (live.length === 0) throw new ApiError(400, '这门课还没有考点：先在资料页点「开始分析」')

  const now = ctx.now()
  const states = new Map(activeStates(db, course.id, view).map((s) => [s.pointId, s]))
  const index = questionIndex(view.papers)
  const weights = weightsOf(view.points)
  const points: mock.AssemblePoint[] = live.map((p) => {
    const s = states.get(p.id)
    const stems = p.questionIds.map((id) => index.get(id)?.q.stem ?? '')
    const scores = p.questionIds.flatMap((id) => {
      const ref = index.get(id)
      return ref && !ref.exercise ? [{ response: ref.q.response, score: ref.q.score }] : []
    })
    return {
      scores,
      id: p.id,
      name: p.name,
      tier: p.tier,
      w: weights.get(p.id) ?? weightOf(p),
      responseTypes: p.stats.responseTypes,
      ...(s ? { pAtExam: learner.probAtExam(s) } : {}),
      families: matchVariants(p, stems).map((f) => f.family),
    }
  })
  // 没有往年卷时按考点题型给常见结构：只有课件、笔记的理科课题型是空的，考点能换数出题就按有计算题出
  // （不然整套全是简答、论述，换数题用不上，全要 AI 新出）
  const types = new Set(live.flatMap((p) => p.stats.responseTypes))
  if (points.some((p) => p.families.length)) types.add('math_steps')
  const blueprint = mock.blueprintFor(templates, length, [...types])

  // 做过的题：作答记录 + 以前的模拟卷
  const lastUsed = new Map<string, string>()
  const touch = (id: string, at: string) => {
    if ((lastUsed.get(id) ?? '') < at) lastUsed.set(id, at)
  }
  for (const a of listCourseAttempts(db, course.id)) touch(a.questionId, a.at)
  const used = usedInMocks(db, course.id)
  for (const u of used) touch(u.questionId, u.at)
  const recentMocks = new Set(listMocks(db, course.id).filter((m) => m.status !== 'draft').slice(0, RECENT_MOCKS).map((m) => m.id))
  const recent = new Set(used.filter((u) => recentMocks.has(u.mockId)).map((u) => u.questionId))
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString()
  for (const [id, at] of lastUsed) if (at >= since) recent.add(id)

  const candidates: mock.AssembleCandidate[] = []
  for (const [qid, pid] of Object.entries(view.assignment)) {
    const ref = index.get(qid)
    if (!ref || !live.some((p) => p.id === pid)) continue
    candidates.push({ id: qid, pointId: pid, source: ref.exercise ? 'exercise' : 'past', response: ref.q.response, done: lastUsed.has(qid), ...(lastUsed.has(qid) ? { lastUsedAt: lastUsed.get(qid) } : {}) })
  }
  for (const g of listGen(db, course.id)) {
    if (!live.some((p) => p.id === g.q.pointId)) continue
    candidates.push({ id: g.q.id, pointId: g.q.pointId, source: 'ai', response: g.q.response, done: lastUsed.has(g.q.id), ...(lastUsed.has(g.q.id) ? { lastUsedAt: lastUsed.get(g.q.id) } : {}) })
  }

  const result = mock.assembleMock({ blueprint, points, candidates, recent, seed })
  if (result.items.length === 0) throw new ApiError(400, '这门课还出不了卷子：先在资料页点「开始分析」')

  const id = randomUUID()
  const items: ItemRow[] = result.items.map((a) => {
    const kind = mock.kindOf(a.response)
    const base = { mockId: id, ord: a.ord, section: a.section, no: a.no, score: a.score, pointId: a.pointId, answer: null, flagged: false, grade: null, attemptId: null }
    if (a.source === 'variant' && a.family && a.seed !== undefined) {
      const fam = math.variantFamily(a.family)
      if (fam) {
        const v = fam.make(a.seed)
        const key: mock.ItemKey = { gradeBy: 'program', spec: v.answer, reference: v.params.answerContent, keyFrom: 'program' }
        // 填空题位上的换数题（答案是一个数或一个概率）按填空出，其余按计算题
        const vk: mock.ItemKind = kind === 'blank' ? 'blank' : 'calc'
        return {
          ...base,
          source: 'variant',
          questionId: `variant:${fam.family}:${a.seed}`,
          data: { kind: vk, response: a.response, stem: v.stem, family: fam.family, seed: a.seed, key, input: inputFor(vk, key, undefined, a.response, fam.family) },
        }
      }
    }
    if ((a.source === 'past' || a.source === 'exercise') && a.questionId) {
      const ref = index.get(a.questionId)!
      const q = ref.q
      const options = kind === 'choice' ? choiceOptions(q) : undefined
      const stored = getKey(db, course.id, q.id)
      const keyFrom = stored?.publicPack ? paperAnswerSource(q.answer?.source) : 'ai'
      const key = ownKey(q, kind) ?? (stored ? keyFromGenKey(stored, kind, keyFrom) : null)
      return {
        ...base,
        source: a.source,
        questionId: q.id,
        data: {
          kind,
          response: a.response,
          stem: q.stem,
          ...(options ? { options } : {}),
          origin: {
            ...(ref.paper.year ? { year: ref.paper.year } : {}),
            ...(ref.paper.code ? { code: ref.paper.code } : {}),
            section: q.section,
            no: q.no,
            ...(ref.exercise ? { exercise: true as const } : {}),
          },
          key,
          input: inputFor(kind, key, options, a.response, undefined, q.stem),
          ...(stored?.brief && key?.keyFrom === 'ai' ? { brief: stored.brief } : {}),
        },
      }
    }
    if (a.source === 'ai' && a.questionId) {
      const g = getGen(db, course.id, a.questionId)
      if (g) return { ...base, source: 'ai', questionId: g.q.id, data: itemDataFromGen(g.q, a.response) }
    }
    return { ...base, source: 'generate', questionId: null, data: { kind, response: a.response, stem: '', key: null, input: inputFor(kind, null, undefined, a.response) } }
  })

  const at = now.toISOString()
  const m: MockRow = {
    id,
    courseId: course.id,
    length,
    status: 'draft',
    seed,
    blueprint,
    clock: mock.newClock(blueprint.minutes * 60),
    options: {},
    report: null,
    submitReason: null,
    createdAt: at,
    startedAt: null,
    submittedAt: null,
    updatedAt: at,
  }
  // 没开始的旧草稿不留（同一门课只有一份草稿）
  run(db, "DELETE FROM mock_papers WHERE course_id = ? AND status = 'draft'", course.id)
  insertMock(db, m, items)
  return { mock: m, items }
}
