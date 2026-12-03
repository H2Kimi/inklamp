// 通过产品的提示词构造器、校验器和计算内核执行；人工标注只在拿到回复之后评分。
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { extract, ingest, math, mock, tutor, vision } from '@exam/core'
import type { Paper, Question, ResponseType, SourcePage } from '@exam/core'
import { GRADE_SYSTEM, buildGradeUser } from '../server/src/qgen/prompts.ts'
import { makeGradeValidator } from '../server/src/qgen/validate.ts'
import bank from './datasets/questions.json' with { type: 'json' }
import cards from './datasets/photos.json' with { type: 'json' }
import { grading, groups, lessonAsk, lessons, materials, mergePapers, otherSources, papers, tutoring } from './datasets/cases.ts'
import { comparePartitions, greedyMatch, mean } from './metrics.ts'
import { edits, groundedFrequency, metadata, namedNumber, photoText, tutorMode } from './scoring.ts'
import type { Tape } from './tape.ts'

export interface StepResult {
  metrics: Record<string, number>
  samples: { id: string; expected: unknown; actual: unknown }[]
}
type Samples = StepResult['samples']
const get = (id: string) => {
  const q = bank.find(q => q.id === id)
  if (!q) throw new Error(`公开题库缺少题目 ${id}`)
  return q
}
const pagesOf = (texts: string[]): SourcePage[] => texts.map((text, i) => ({
  page: i + 1, text, charCount: text.length, garbled: false, needsVision: false,
}))

async function classify(tape: Tape): Promise<StepResult> {
  const samples: Samples = []
  const documents = [...materials, ...otherSources.map(d => ({
    ...d, pages: [d.id === 'homework' ? d.text + '\n' + get('10d0c12a84d297a4').stem : d.text],
  }))]
  for (const d of documents) {
    const actual = await extract.classifySource({ fileName: d.fileName, kind: 'txt', pages: pagesOf(d.pages) }, tape.forCase(d.id))
    samples.push({ id: d.id, expected: d.role, actual })
  }
  return { samples, metrics: { accuracy: mean(samples.map(s => Number(s.expected === s.actual))) } }
}

function paperText(paper: typeof papers[number]): string {
  const lines = [paper.title, `满分 ${paper.total} 分`]
  for (const section of new Set(paper.items.map(q => q.section))) {
    const items = paper.items.filter(q => q.section === section)
    lines.push(`${section}（每题 ${items[0].score} 分，共 ${items.reduce((s, q) => s + q.score, 0)} 分）`)
    items.forEach((item, i) => {
      const q = get(item.id)
      lines.push(`${i + 1}. ${q.stem}`, ...(q.options ?? []).map((o, j) => `${String.fromCharCode(65 + j)}. ${o}`))
    })
  }
  return lines.join('\n')
}

async function extractPapers(tape: Tape): Promise<StepResult> {
  const samples: Samples = []
  let predicted = 0, gold = 0, matched = 0, scores = 0, counts = 0, totals = 0
  for (const p of papers) {
    const paper = await extract.extractPaper(tape.forCase(p.id), { sourceId: p.id, fileName: p.title, text: paperText(p) })
    const qs = paper.questions
    const { match } = greedyMatch(p.items.map(i => get(i.id).stem), qs.map(q => q.stem), 0.65)
    const aligned = match.map(j => qs[j]?.score ?? null)
    matched += match.filter(j => j >= 0).length
    scores += p.items.filter((q, i) => q.score === aligned[i]).length
    counts += Number(qs.length === p.items.length)
    totals += Number(paper.scoreCheck.ok && paper.scoreCheck.actual === p.total && paper.scoreCheck.expected === p.total)
    predicted += qs.length
    gold += p.items.length
    samples.push({ id: p.id, expected: { count: p.items.length, scores: p.items.map(q => q.score), total: p.total },
      actual: { count: qs.length, scores: aligned, total: paper.scoreCheck.actual } })
  }
  return { samples, metrics: { countAccuracy: counts / papers.length, questionF1: 2 * matched / (predicted + gold),
    scoreAccuracy: scores / Math.max(gold, predicted), totalAccuracy: totals / papers.length } }
}

async function merge(tape: Tape): Promise<StepResult> {
  const inputs: Paper[] = mergePapers.map((ids, i) => {
    const id = `练习${i + 1}`
    const questions = ids.map((qid, j): Question => {
      const q = get(qid), response = q.response as ResponseType
      return { id: q.id, paperId: id, section: '练习', no: j + 1, score: 5, displayType: '练习',
        stimulus: 'none', stem: q.stem, options: q.options, response, grading: { strategy: 'self' }, srcBlockIds: [] }
    })
    const total = questions.length * 5
    return { id, sourceId: id, kind: 'mock', header: {}, questions, scoreCheck: { expected: total, actual: total, ok: true } }
  })
  const { assignment, points } = await extract.mergePoints(tape.forCase('two-papers'), inputs)
  const samples = mergePapers.flat().map(id => {
    const group = groups.find(g => g.ids.includes(id)), actual = assignment[id]
    if (!group || !actual) throw new Error(`题目 ${id} 缺少分组`)
    return { id, expected: group.method, actual: points.find(p => p.id === actual)!.name }
  })
  // 模型起的名字不参与一致性评分。
  const { ari, f1 } = comparePartitions(samples.map(s => assignment[s.id]), samples.map(s => s.expected))
  return { samples, metrics: { ari, pairF1: f1 } }
}

async function material(tape: Tape): Promise<StepResult> {
  const samples: Samples = []
  let hits = 0, predicted = 0, gold = 0, signals = 0, flags = 0
  for (const d of materials) {
    const candidates: extract.MaterialCandidate[] = []
    for (const chunk of ingest.materialChunks(pagesOf(d.pages))) {
      candidates.push(...await extract.extractMaterialPoints(tape.forCase(d.id), d, chunk))
    }
    const used = new Set<number>()
    for (const g of d.gold) {
      const j = candidates.findIndex((p, i) => !used.has(i) && p.refs.some(r => r.sourceId === d.id && r.page === g.page)
        && [p.name, ...p.aliases].some(n => g.names.some(alias => n.includes(alias))))
      if (j >= 0) { hits++; used.add(j) }
      if (g.signal) {
        flags++
        signals += Number(candidates[j]?.refs.some(r => r.page === g.page && r.signal === g.signal) ?? false)
      }
    }
    predicted += candidates.length
    gold += d.gold.length
    samples.push({ id: d.id, expected: d.gold, actual: candidates.map(p => ({ name: p.name, refs: p.refs })) })
  }
  return { samples, metrics: { pointRecall: hits / gold, pointPrecision: predicted ? hits / predicted : 0, signalAccuracy: signals / flags } }
}

function determinant(id: string) {
  const q = get(id)
  const [{ rows }] = math.extractLatexMatrices(q.stem)
  const p = math.qToNumber(math.qMul(rows[0][0], rows[1][1]))
  const cross = math.qToNumber(math.qMul(rows[0][1], rows[1][0]))
  const d = math.qToNumber(math.det(rows))
  return { q, values: { p, q: cross, D: d }, facts: `主对角乘积 p=${p}，副对角乘积 q=${cross}，行列式 D=${d}。` }
}

async function lesson(tape: Tape): Promise<StepResult> {
  const samples: Samples = []
  let parsed = 0, format = 0, numbers = 0, grounded = 0
  for (const item of lessons) {
    const { q, values, facts } = determinant(item.question)
    const title = '二阶行列式求值', goal = '用两个对角乘积的差计算行列式'
    const pointIds = [q.pointId]
    const plan: tutor.LessonPlan = { version: 1, lessonId: item.id, segments: [
      { key: 's1', title, goal, kind: 'steps', keywords: ['行列式'], pointIds, family: null },
    ] }
    const context = tutor.buildLessonContext({
      courseName: '线性代数', base: 'some', lesson: { id: item.id, no: 1, kind: 'exam', title, goal, pointIds, prereqs: [], keywords: [] },
      points: [{ id: q.pointId, name: q.pointName, tier: 'key', papersHit: 0, papersTotal: 0, avgScore: 0 }],
      plan, basis: 'materials', recap: { items: [], goal }, memories: [], examples: [{ segmentKey: 's1', text: q.stem + '\n' + facts }],
      excerpts: [{ ref: 'S1', source: '自编练习页', text: q.stem }],
    })
    const action = tutor.renderAction({ action: 'ask', text: lessonAsk, plan, segment: 0, turnNo: 1 })
    const reply = await tape.forCase(item.id).text({ step: tutor.TURN_STEP, promptVersion: tutor.TURN_VERSION,
      system: tutor.LESSON_SYSTEM, messages: tutor.buildTurnMessages(context, [], action), temperature: 0.4, maxTokens: 1800 })
    const m = metadata(reply, true)
    const checks = Object.keys(values).map(label => namedNumber(m.text, label, values))
    const groundedAnswer = groundedFrequency(m.text)
    parsed += Number(m.parsed)
    format += Number(m.format)
    numbers += Number(checks.every(Boolean))
    grounded += Number(groundedAnswer)
    samples.push({ id: item.id, expected: { ...values, basis: '没有往年卷' },
      actual: { parsed: m.parsed, format: m.format, numbers: checks, grounded: groundedAnswer } })
  }
  const n = samples.length
  return { samples, metrics: { metaParsed: parsed / n, metaFormat: format / n, numbers: numbers / n, grounded: grounded / n } }
}

async function assistant(tape: Tape): Promise<StepResult> {
  const samples: Samples = []
  let parsed = 0, format = 0, appropriate = 0
  for (const item of tutoring) {
    const { q, values, facts } = determinant(item.question)
    const context = tutor.buildTutorContext({
      courseName: '线性代数', base: 'some', pointName: q.pointName,
      question: { kind: 'variant', source: '自编练习', stem: q.stem, options: q.options, answerText: facts },
      attempts: [{ at: '2026-12-01T10:00', correct: false, cause: 'calc_slip', input: item.wrong }], memories: [], excerpts: [],
    })
    const action = tutor.renderTutorMessage({ mode: item.mode, turnNo: 1 })
    const reply = await tape.forCase(item.id).text({ step: tutor.TUTOR_STEP, promptVersion: tutor.TUTOR_VERSION,
      system: tutor.TUTOR_SYSTEM, messages: tutor.buildTurnMessages(context, [], action), temperature: 0.4,
      maxTokens: item.mode === 'explain' ? 2500 : 1200 })
    const m = metadata(reply, false)
    const good = tutorMode(m.text, item.mode, values.D)
    parsed += Number(m.parsed)
    format += Number(m.format)
    appropriate += Number(good)
    samples.push({ id: item.id, expected: { mode: item.mode, answer: values.D }, actual: { parsed: m.parsed, format: m.format, appropriate: good } })
  }
  const n = samples.length
  return { samples, metrics: { metaParsed: parsed / n, metaFormat: format / n, modeAccuracy: appropriate / n } }
}

async function grade(tape: Tape): Promise<StepResult> {
  const samples: Samples = [], errors: number[] = [], criteria: number[] = []
  for (const task of grading) {
    const q = get(task.question), score = task.rubric.reduce((sum, r) => sum + r.score, 0)
    for (const a of task.answers) {
      const id = task.id + '-' + a.id
      const { data } = await tape.forCase(id).chatJson({
        step: 'mock_grade', promptVersion: extract.PROMPT_VERSIONS.mock_grade, system: GRADE_SYSTEM,
        user: buildGradeUser({ courseName: task.course, response: q.response as ResponseType, score, stem: q.stem,
          reference: task.reference, rubric: task.rubric, student: a.student }),
        validate: makeGradeValidator(task.rubric.length), temperature: 0, maxTokens: 2000,
      })
      const settled = mock.settleRubric(task.rubric, data.awards, a.student, score)
      const human = a.human.reduce((sum, v) => sum + v, 0)
      errors.push(settled.score - human)
      criteria.push(...settled.points.map((p, i) => Number(p.got === a.human[i])))
      samples.push({ id, expected: { points: a.human, score: human }, actual: { points: settled.points.map(p => p.got), score: settled.score } })
    }
  }
  return { samples, metrics: {
    mae: mean(errors.map(Math.abs)), maxError: Math.max(...errors.map(Math.abs)), bias: mean(errors), rubricAccuracy: mean(criteria),
  } }
}

async function photo(tape: Tape): Promise<StepResult> {
  const samples: Samples = []
  let distance = 0, chars = 0, numbers = 0
  for (const card of cards) {
    const image = await readFile(new URL(`./datasets/${card.id}.jpg`, import.meta.url))
    const { data } = await vision.recognizePage(tape.forCase(card.id), image)
    const expected = photoText(card.lines.join('\n')), actual = photoText(data.text)
    const digits = (s: string) => s.match(/-?\d+(?:\.\d+)?/g) ?? []
    distance += edits(expected, actual)
    chars += Array.from(expected).length
    numbers += Number(isDeepStrictEqual(digits(expected), digits(actual)))
    samples.push({ id: card.id, expected: card.lines.join('\n'), actual: data.text })
  }
  return { samples, metrics: { charAccuracy: Math.max(0, 1 - distance / chars), numberAccuracy: numbers / cards.length } }
}

export const steps = { classify, extract: extractPapers, merge, material, lesson, tutor: assistant, grade, photo }
export type Step = keyof typeof steps
