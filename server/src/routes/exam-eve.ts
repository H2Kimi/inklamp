import { Hono } from 'hono'
import { math } from '@exam/core'
import type { ExamPoint, Question } from '@exam/core'
import { examRetests, firstStepsMinutes } from '@exam/core/learner/exam-eve.ts'
import { exampleSeed, layoutOrder, sheetTargets, type ExamForm } from '@exam/core/sheets/index.ts'
import { effectiveView, givenAnswer } from '../analysis.ts'
import { type AppContext, courseOr404 } from '../context.ts'
import { matchVariants } from '../practice.ts'
import { pointQuestions, sheetCtx, sourceText } from '../sheets/common.ts'
import { examFormOf } from '../sheets/onepage.ts'
import { solutionPayload, type Solution } from '../solutions.ts'
import { courseMistakes, type MistakeItem } from './mistakes.ts'

export function eveSummary(courseId: string, mistakes: Pick<MistakeItem, 'courseId' | 'questionId' | 'lastAt' | 'status'>[], points: ExamPoint[], form: ExamForm | null) {
  const due = examRetests(mistakes, courseId)
  const open = form === 'open' || form === 'half'
  const groups = open ? layoutOrder(points).length : sheetTargets(points).length
  const must = points.filter(p => p.tier === 'must').length
  return {
    retest: { count: due.length, stuck: due.filter(m => m.status === 'stuck').length, minutes: 3 * due.length },
    sheet: { kind: open ? 'onepage' as const : 'sheet' as const, count: groups, minutes: open ? Math.min(5, groups) : 2 * groups },
    firstSteps: { count: must, minutes: firstStepsMinutes(must) },
  }
}

const stepMark = /(?:(?:第[一二三四五六七八九十\d]+步|步骤[一二三四五六七八九十\d]+)\s*[：:、.]?|[（(]\d+[)）]|\d+\.(?!\d)|\d+[、)）]|[①-⑳])/u
const numbered = new RegExp('^\\s*' + stepMark.source + '\\s*', 'u')
const nextStep = new RegExp('(?<=[。；;！？])\\s*(?=' + stepMark.source + ')|[ \\t]+(?=(?:第[一二三四五六七八九十\\d]+步|步骤[一二三四五六七八九十\\d]+|\\d+\\.\\s+))', 'gu')
const answerLine = /^\s*(?:答案|结论|容易错)\s*[：:]/u
const methodTitle = /^(?:解题步骤|解法|思路|解)\s*[：:]\s*/u
const methodLead = /^(?:先|首先|设|令|取|利用|根据|由|把|将|写出|列出|求出|化为|代入|移项|比较|检查|整理|计算|确定)/u

/** 已缓存的模型解答仍是参考。只有答案来源可靠且确有解题过程，才能抽第一步。 */
export function checkedSteps(solution: Solution | null): string[] {
  if (!solution || solution.by === 'model') return []
  if (solution.steps.length) return solution.steps.map(step => step.trim()).filter(Boolean)
  if (solution.by !== 'answer') return []
  const original = solution.text.trim()
  let text = original.replace(methodTitle, '')
  // 旧课程包有时把解法写进答案栏。小数、选项、分小问列出的最终结果都不是第一步。
  if (original === solution.answer.trim() || text === solution.answer.trim()) {
    const startsMethod = /^(?:第一步|步骤一|首先|先)/u.test(text)
    const hasMethod = (original !== text || numbered.test(text)) && methodLead.test(text.replace(numbered, ''))
    if (!startsMethod && !hasMethod) return []
  }
  text = text.replace(/。\s*(?:答案|结论)\s*[：:][\s\S]*$/u, '。')
  // 同一段也可能写了好几步。公式内部的编号、换行和句号保留原样。
  text = text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]*\$)/g).map((part, i) => i % 2 ? part : part.replace(nextStep, '\n')).join('')
  const lines = text.match(/(?:\$\$[\s\S]*?\$\$|[^\r\n])+/g) ?? []
  const steps: string[] = []
  const hasNumbers = lines.some(line => numbered.test(line))
  for (const line of lines) {
    if (answerLine.test(line)) break
    if (!line.trim()) continue
    if (!hasNumbers) steps.push(...(line.match(/(?:\$\$[\s\S]*?\$\$|\$[^$\n]*\$|[^。])+。?/g) ?? []))
    else if (numbered.test(line)) steps.push(line.replace(numbered, ''))
    else if (steps.length) steps[steps.length - 1] += '\n' + line
  }
  return steps.map(step => step.trim()).filter(Boolean)
}

interface StepExample {
  source: 'program' | 'checked'
  origin: string
  stem: string
  options?: string[]
  steps: string[]
  answer: string
}

type Candidate = ReturnType<typeof pointQuestions>[number]

function pastSolution(q: Question, stored: (q: Question) => Solution | null): Solution | null {
  if (givenAnswer(q)) return stored(q)
  // 题目没有可靠答案时只尝试核算原题，连缓存的模型正文也不用读。
  try {
    const ex = math.stemSteps(q.stem)
    return ex ? { by: 'program', steps: ex.steps, answer: ex.answerContent } : null
  } catch {
    return null
  }
}

export function firstStepExample(courseId: string, point: ExamPoint, candidates: Candidate[], stored: (q: Question) => Solution | null): StepExample | null {
  const reviewed = candidates.filter(({ q }) => !q.unreviewed)
  const calc = reviewed.filter(({ q }) => q.response === 'math_steps')
  for (const offer of matchVariants(point, calc.map(({ q }) => q.stem))) {
    try {
      const ex = math.exampleSteps(offer.family, exampleSeed(courseId, point.id, offer.family))
      if (ex.steps[0]?.trim()) return { source: 'program', origin: '程序核算', stem: ex.stem, steps: ex.steps, answer: ex.answerContent }
    } catch {
      // 该种子不能成题时继续找有依据的解法。
    }
  }
  for (const { q, paper } of reviewed) {
    if (paper.sourceRole === 'exercises') continue
    const solution = pastSolution(q, stored)
    if (!solution || solution.by === 'model') continue
    const steps = checkedSteps(solution)
    if (!steps.length) continue
    const answer = solution.by === 'answer' && solution.text.trim() === solution.answer.trim()
      ? solution.text.match(/(?:^|\n|。)\s*(?:答案|结论)\s*[：:]\s*([^\n]+)/u)?.[1]?.trim() ?? ''
      : solution.answer
    return { source: solution.by === 'program' ? 'program' : 'checked', origin: sourceText(paper, q),
      stem: q.stem, options: q.options, steps, answer }
  }
  return null
}

export function examEveRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  r.get('/courses/:id/exam-eve', c => {
    const course = courseOr404(ctx, c.req.param('id'))
    const sc = sheetCtx(ctx, course)
    return c.json(eveSummary(course.id, courseMistakes(ctx, course, ctx.now()), sc.view.points, examFormOf(ctx, sc).value))
  })
  r.get('/courses/:id/first-steps', c => {
    const course = courseOr404(ctx, c.req.param('id'))
    const view = effectiveView(ctx.db, course.id)
    const points = sheetTargets(view.points).filter(p => p.tier === 'must')
    return c.json({ points: points.map(p => ({
      id: p.id, name: p.name,
      example: firstStepExample(course.id, p, pointQuestions(view, p.id), q => solutionPayload(ctx, course, q.id).solution),
    })) })
  })
  return r
}
