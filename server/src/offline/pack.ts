import { randomInt, randomUUID } from 'node:crypto'
import { math } from '@exam/core'
import type { ExamPoint, Question } from '@exam/core'
import { effectiveView, givenAnswer, sortPoints } from '../analysis.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { matchVariants, parseVariantId } from '../practice.ts'
import { getGen, getKey } from '../qgen/store.ts'
import type { Course } from '../repo.ts'
import { courseMistakes } from '../routes/mistakes.ts'
import { readSelfTest } from '../sheets/store.ts'
import { readStoredSolution } from '../solutions.ts'
import type { OfflineItem, OfflinePack, Scope } from './format.ts'
import { issueProofs, questionKey, signingKey } from './seal.ts'

type Content = Pick<OfflineItem, 'kind' | 'stem' | 'options' | 'multiple' | 'answer' | 'steps' | 'model' | 'spec'>
type Reference = Pick<Content, 'answer' | 'steps' | 'model'>

function reference(ctx: AppContext, courseId: string, q: Question): Reference {
  try {
    const solved = math.stemSteps(q.stem)
    if (solved) return { answer: solved.answerContent, steps: solved.steps }
  } catch {
    // 原卷里的矩阵有时缺一项，仍可以读题目自带或已经存好的解答。
  }
  const given = givenAnswer(q)
  if (given) return { answer: given, steps: q.grading?.points?.map(p => p.text) }
  const stored = readStoredSolution(ctx, courseId, q.id)
  if (stored) return { answer: stored, model: true }
  const key = getKey(ctx.db, courseId, q.id)
  if (key) return { answer: key.answer, steps: [key.reference, key.brief].filter((s): s is string => !!s), model: true }
  if (q.answer?.source.startsWith('ai_')) return { answer: q.answer.content.trim(), model: true }
  return { answer: '' }
}

function paperContent(ctx: AppContext, courseId: string, q: Question, exercise: boolean): Content {
  const parts = q.parts?.map((p, i) => [
    `（${i + 1}）${p.stem}`, ...(p.options ?? []).map((opt, j) => String.fromCharCode(65 + j) + '．' + opt),
  ].join('\n')) ?? []
  let solution = reference(ctx, courseId, q)
  if (!solution.answer && q.parts?.length) {
    const refs = q.parts.map(p => reference(ctx, courseId, p))
    if (refs.every(r => r.answer)) {
      solution = {
        answer: refs.map((r, i) => `（${i + 1}）${[r.answer, ...(r.steps ?? [])].join('\n')}`).join('\n'),
        ...(refs.some(r => r.model) ? { model: true } : {}),
      }
    }
  }
  return {
    kind: exercise ? '资料习题' : '往年题', stem: [q.stem, ...parts].join('\n'),
    ...(q.options?.length ? { options: q.options } : {}), ...(q.response === 'choice_multi' ? { multiple: true } : {}), ...solution,
  }
}

function variant(family: math.VariantFamilyId, seed: number): Content {
  const ex = math.exampleSteps(family, seed)
  return { kind: '换数题', stem: ex.stem, spec: ex.answer, answer: ex.answerContent, steps: ex.steps }
}

const EMPTY: Record<Scope, string> = {
  today: '这门课今天没有安排刷题，可以换个范围。',
  mistakes: '这门课没有待复测的错题，可以换个范围。',
  must: '还没有能练的必考考点，可以试试「全部」。',
  all: '这门课还没有可练的题目，先在电脑上整理考点。',
}

export function makePack(ctx: AppContext, course: Course, scope: Scope, today: ReadonlySet<string> = new Set()): OfflinePack {
  const view = effectiveView(ctx.db, course.id)
  const points = sortPoints(view.points).filter(p => {
    if (scope === 'today') return today.has(p.id)
    if (scope === 'must') return p.tier === 'must'
    return true
  })
  const byPoint = new Map(points.map(p => [p.id, p]))
  const papers = new Map(view.papers.flatMap(p => p.questions.map(q => [q.id, { q, exercise: p.sourceRole === 'exercises' }] as const)))
  const pack: OfflinePack = { id: randomUUID(), courseId: course.id, issuedAt: ctx.now().getTime(), courseName: course.name, scope, items: [] }
  const key = signingKey(ctx.db)
  const seen = new Set<string>()
  function add(p: ExamPoint | undefined, id: string, content: Content) {
    if (seen.has(id)) return
    seen.add(id)
    pack.items.push({
      pointId: p?.id ?? '', questionId: id, point: p?.name ?? '待归类', ...content,
      proofs: p && content.answer ? issueProofs(questionKey(key, pack, p.id, id, content.spec)) : '',
    })
  }
  const due = courseMistakes(ctx, course, ctx.now()).filter(m => m.status !== 'fixed')
  due.sort((a, b) => Number(b.status === 'stuck') - Number(a.status === 'stuck') || b.lastAt.localeCompare(a.lastAt))
  for (const m of due) {
    const id = m.questionId
    const past = papers.get(id)
    const p = byPoint.get(past ? view.assignment[id] : m.pointId)
    if (!p) {
      if (scope === 'mistakes' && past && !view.assignment[id]) add(undefined, id, paperContent(ctx, course.id, past.q, past.exercise))
      continue
    }
    const v = parseVariantId(id)
    if (v) add(p, id, variant(v.family, v.seed))
    else if (past) add(p, id, paperContent(ctx, course.id, past.q, past.exercise))
    else if (m.lesson) add(p, id, { kind: '课堂题', stem: m.stem, answer: m.lesson.reference ?? '', model: true })
    else if (m.generated) {
      const g = getGen(ctx.db, course.id, id)?.q
      if (g) add(p, id, {
        kind: '模拟题', stem: g.stem, options: g.options, ...(g.response === 'choice_multi' ? { multiple: true } : {}),
        answer: g.answer, steps: [g.solution], model: true,
      })
    }
  }
  if (scope !== 'mistakes') {
    const groups = new Map(readSelfTest(ctx.db, course.id)?.groups.map(g => [g.pointId, g]))
    for (const p of points) {
      const originals = p.questionIds.flatMap(id => papers.get(id) ?? [])
      for (const { family } of matchVariants(p, originals.map(({ q }) => q.stem))) {
        const seed = randomInt(1, 2 ** 31)
        add(p, `variant:${family}:${seed}`, variant(family, seed))
      }
      for (const { q, exercise } of originals) add(p, q.id, paperContent(ctx, course.id, q, exercise))
      const group = groups.get(p.id)
      if (group && (p.tier === 'must' || p.tier === 'key')) {
        add(p, `sheet:${p.id}`, { kind: '自测单', stem: group.q, answer: group.a, model: true })
      }
    }
  }
  if (scope === 'all') {
    for (const { q, exercise } of papers.values()) {
      if (!seen.has(q.id)) add(undefined, q.id, paperContent(ctx, course.id, q, exercise))
    }
  }
  if (!pack.items.length) throw new ApiError(422, EMPTY[scope])
  pack.items.sort((a, b) => Number(!a.proofs) - Number(!b.proofs))
  return pack
}
