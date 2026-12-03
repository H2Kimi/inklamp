/**
 * 自测单、一页纸共用：课程上下文（生效考点、课程表、分段计划、课堂记录、易错点）、给模型的考点输入、
 * 典型题（往年题 / 换数题）和答案来源、生成时的并发合并。
 */
import { math, tutor } from '@exam/core'
import type { ExamPoint, Paper } from '@exam/core'
import * as sheets from '@exam/core/sheets/index.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { effectiveView, givenAnswer, questionSource } from '../analysis.ts'
import type { EffectiveView } from '../analysis.ts'
import type { Course } from '../repo.ts'
import { listCourseAttempts } from '../repo.ts'
import { matchVariants } from '../practice.ts'
import { readStoredSolution } from '../solutions.ts'
import { type LessonCtx, loadLessonCtx } from '../lessons/common.ts'
import { listFacts, listLessonLogs, listPlans } from '../lessons/store.ts'

export interface SheetCtx {
  course: Course
  view: EffectiveView
  lc: LessonCtx
  plans: Map<string, tutor.LessonPlan>
  /** 考点 → 课堂记录要点（讲这个考点的课的下课要点，新的在前） */
  notes: Map<string, string[]>
  /** 考点 → 学生的易错点（课堂记忆里的 misconception） */
  pitfalls: Map<string, string[]>
}

export function sheetCtx(ctx: AppContext, course: Course): SheetCtx {
  const view = effectiveView(ctx.db, course.id)
  const lc = loadLessonCtx(ctx, course, view)
  const plans = listPlans(ctx.db, course.id)
  const notes = new Map<string, string[]>()
  for (const log of listLessonLogs(ctx.db, course.id)) {
    const l = lc.byId.get(log.lessonId)
    if (!l) continue
    for (const pid of l.pointIds) notes.set(pid, [...(notes.get(pid) ?? []), ...log.summary])
  }
  const pitfalls = new Map<string, string[]>()
  for (const f of listFacts(ctx.db, course.id)) {
    if (f.kind !== 'misconception') continue
    for (const pid of f.pointIds) pitfalls.set(pid, [...(pitfalls.get(pid) ?? []), f.text])
  }
  return { course, view, lc, plans, notes, pitfalls }
}

/** 课程能不能做自测单 / 一页纸：分析完、有考点 */
export function readiness(ctx: AppContext, sc: SheetCtx, points: ExamPoint[]): { ready: boolean; reason?: string } {
  if (ctx.jobs.activeJobFor(sc.course.id)) return { ready: false, reason: '课程还在分析，分析完再来' }
  if (points.length === 0) return { ready: false, reason: '还没分析出考点：先在资料页传好资料，点「开始分析」' }
  return { ready: true }
}

/** 这个考点的往年题（按题去重，分值高、年份新的在前） */
export function pointQuestions(view: EffectiveView, pointId: string): { q: Paper['questions'][number]; paper: Paper }[] {
  const seen = new Map<string, { q: Paper['questions'][number]; paper: Paper }>()
  for (const p of view.papers) {
    for (const q of p.questions) {
      if (view.assignment[q.id] !== pointId) continue
      // 同一道题出现在几套卷里：出处取年份最新的一套（卷子按年份升序，后面的覆盖前面的）
      seen.set(q.id, { q, paper: p })
    }
  }
  return [...seen.values()].sort((a, b) => b.q.score - a.q.score || (b.paper.year ?? '').localeCompare(a.paper.year ?? ''))
}

/** 给模型的一个考点 */
export function pointInput(sc: SheetCtx, p: ExamPoint): sheets.SheetPointInput {
  const stems: string[] = []
  for (const { q } of pointQuestions(sc.view, p.id)) if (!stems.includes(q.stem)) stems.push(q.stem)
  const taught: string[] = []
  for (const plan of sc.plans.values()) {
    for (const s of plan.segments) if (s.pointIds.includes(p.id)) taught.push(s.goal ? `${s.title}：${s.goal}` : s.title)
  }
  return {
    id: p.id,
    name: p.name,
    aliases: p.aliases,
    tier: sheets.isSheetTier(p.tier) ? p.tier : 'low',
    papersHit: p.stats.papersHit,
    papersTotal: p.stats.papersTotal,
    avgScore: p.stats.avgScorePerPaper,
    responseTypes: p.stats.responseTypes,
    stems,
    taught: [...new Set(taught)],
    notes: [...new Set(sc.notes.get(p.id) ?? [])],
    pitfalls: [...new Set(sc.pitfalls.get(p.id) ?? [])],
  }
}

/** 出处：「2024-2025 卷 · 三、计算题 · 10 分」、资料习题写「资料里的习题」（同「答案和思路」，见 analysis.questionSource） */
export function sourceText(paper: Paper, q: Paper['questions'][number]): string {
  return questionSource(paper, q)
}

/* ============================== 典型题 ============================== */

export interface ExampleView {
  kind: 'past' | 'variant'
  questionId: string
  /** Markdown + $LaTeX$ */
  stem: string
  options?: string[]
  /** 往年题的出处；换数题为「换数字」+ 母题名 */
  source: string
  /** program：程序算的；answer：题目自带的答案（课程包、示例课）；model：「看答案和思路」里存下的 AI 解答（取「答案：」那一行）；没有答案为 null */
  answer: { text: string; by: 'program' | 'answer' | 'model' } | null
}

function stemAnswer(stem: string): string | null {
  try {
    return math.stemSteps(stem)?.answerContent ?? null
  } catch {
    return null
  }
}

/**
 * 一组的典型题：考点能出换数题就出一道（seed 按课程、考点、母题固定，答案由程序算）；
 * 否则挑一道往年题（有答案的优先，见 sheets.pickExample），答案由程序算或取存下的 AI 解答，没有就不带。
 */
export function exampleFor(ctx: AppContext, sc: SheetCtx, p: ExamPoint): ExampleView | null {
  const qs = pointQuestions(sc.view, p.id)
  // 换数题要和这个考点的考法对得上：考点名、别名命中母题，或者这个考点考的是计算大题、题干命中母题
  // （「向量组秩的性质」这种选择填空考点的题干里提到极大无关组，不能出一道极大无关组的计算大题）
  const byName = new Set(math.familiesIn([p.name, ...p.aliases].join('\n')))
  const calc = p.stats.responseTypes.includes('math_steps')
  const offers = matchVariants(p, qs.map((x) => x.q.stem)).filter((o) => byName.has(o.family) || calc)
  for (const o of offers) {
    const fam = math.variantFamily(o.family)
    if (!fam) continue
    try {
      const seed = sheets.exampleSeed(sc.course.id, p.id, o.family)
      const v = fam.make(seed)
      const ex = math.exampleSteps(o.family, seed)
      return { kind: 'variant', questionId: `variant:${o.family}:${seed}`, stem: v.stem, source: `换数字 · ${o.label}`, answer: { text: ex.answerContent, by: 'program' } }
    } catch {
      /* 这个母题出不了：试下一个，或者用往年题 */
    }
  }
  if (!qs.length) return null
  const occ = new Map<string, number>()
  for (const paper of sc.view.papers) for (const q of paper.questions) occ.set(q.id, (occ.get(q.id) ?? 0) + 1)
  const answers = new Map<string, ExampleView['answer']>()
  const cands = qs.map(({ q, paper }) => {
    const prog = stemAnswer(q.stem)
    let answer: ExampleView['answer'] = prog ? { text: prog, by: 'program' } : null
    const given = givenAnswer(q)
    if (!answer && given) answer = { text: given, by: 'answer' }
    if (!answer) {
      const stored = readStoredSolution(ctx, sc.course.id, q.id)
      const short = stored ? sheets.shortAnswer(stored) : null
      if (short) answer = { text: short, by: 'model' }
    }
    answers.set(q.id, answer)
    return { questionId: q.id, stem: q.stem, score: q.score, year: paper.year ?? '', occurrences: occ.get(q.id) ?? 1, hasAnswer: !!answer, q, paper }
  })
  const pick = sheets.pickExample(cands)
  if (!pick) return null
  return {
    kind: 'past',
    questionId: pick.questionId,
    stem: pick.q.stem,
    ...(pick.q.options?.length ? { options: pick.q.options } : {}),
    source: sourceText(pick.paper, pick.q),
    answer: answers.get(pick.questionId) ?? null,
  }
}

/* ============================== 错误率（一页纸的删减顺序用） ============================== */

/** 考点 → 做错的比例（全部作答，含自测单的「不会」） */
export function wrongRates(ctx: AppContext, courseId: string): Map<string, number> {
  const n = new Map<string, { total: number; wrong: number }>()
  for (const a of listCourseAttempts(ctx.db, courseId)) {
    const s = n.get(a.pointId) ?? { total: 0, wrong: 0 }
    s.total++
    if (!a.correct) s.wrong++
    n.set(a.pointId, s)
  }
  return new Map([...n].map(([k, v]) => [k, v.total ? v.wrong / v.total : 0]))
}

/* ============================== 生成：同一门课同时只跑一次 ============================== */

const flights = new WeakMap<AppContext, Map<string, Promise<unknown>>>()

/**
 * 同一门课同一种内容同时只生成一次：后来的请求等前一个的结果（例如页面开发模式下 effect 跑两次、两个标签页同时打开），
 * 不再报 409，也不会多花一次钱。
 */
export async function once<T>(ctx: AppContext, key: string, fn: () => Promise<T>): Promise<T> {
  let m = flights.get(ctx)
  if (!m) flights.set(ctx, (m = new Map()))
  const cur = m.get(key) as Promise<T> | undefined
  if (cur) return cur
  const p = (async () => {
    try {
      return await fn()
    } finally {
      m.delete(key)
    }
  })()
  m.set(key, p)
  return p
}

export function generating(ctx: AppContext, key: string): boolean {
  return !!flights.get(ctx)?.has(key)
}

/** 测试用：等进行中的生成都结束 */
export async function sheetsIdle(ctx: AppContext): Promise<void> {
  const m = flights.get(ctx)
  if (m) await Promise.allSettled([...m.values()])
}

export function notReady(reason: string | undefined): never {
  throw new ApiError(409, reason ?? '课程还没准备好')
}
