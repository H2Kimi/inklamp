/** 段末检查的规则。一次作答只更新当前这一题，换题保留本段累计错数和独立连对数。 */
import { math, tutor } from '@exam/core'
import { matchVariants } from '../practice.ts'
import { asksCalendarDate, calendarDate } from './calendar.ts'
import { matchesQuantity } from './units.ts'
import type { LessonCtx } from './common.ts'
import type { SegGate } from './progress.ts'

export type Feedback = 'hint' | 'solution' | 'prerequisite' | 'practice' | 'step' | 'pass'

export function gateGrade(gate: SegGate, correct: boolean, target: number, novel: boolean): { gate: SegGate; feedback: Feedback } {
  if (!correct) {
    const wrong = (gate.wrong ?? 0) + 1
    const itemWrong = (gate.itemWrong ?? 0) + 1
    const feedback = wrong === 3 ? 'prerequisite' : itemWrong >= 2 ? 'solution' : 'hint'
    return { gate: { ...gate, status: 'remedy', correct, wrong, itemWrong, required: target, hints: (gate.hints ?? 0) + 1, streak: 0 }, feedback }
  }
  if (gate.path) {
    const more = gate.path.index + 1 < gate.path.items.length
    return { gate: { ...gate, status: 'remedy', correct, streak: 0, required: target }, feedback: more ? 'step' : 'practice' }
  }
  const independent = !gate.hints && novel
  const streak = independent ? (gate.streak ?? 0) + 1 : 0
  const required = gate.status === 'remedy' || !independent ? target : 1
  const passed = streak >= required
  return { gate: { ...gate, correct, required, streak, status: passed ? 'passed' : 'remedy' }, feedback: passed ? 'pass' : 'practice' }
}

export function gatePoints(lc: LessonCtx, lesson: tutor.SyllabusLesson | undefined, seg: tutor.LessonSegment) {
  const live = (ids: string[]) => ids.filter((id) => lc.points.has(id))
  const own = live(seg.pointIds)
  if (own.length) return own
  if (!lesson) return []
  const associated = live(lesson.pointIds)
  if (associated.length) return associated
  // 基础段没有自己的考点，挂到最先用到这项前置知识的考点课。
  const related = new Set([lesson.id])
  for (const l of lc.lessons) {
    if (!l.prereqs.some((id) => related.has(id))) continue
    const points = live(l.pointIds)
    if (points.length) return points
    related.add(l.id)
  }
  // 一些旧课程表把基础课排在考点课前面，却没有填前置关系。明确以随后考点的入门步骤出题。
  const following = lc.lessons.find(l => l.no >= lesson.no && l.kind === 'exam' && live(l.pointIds).length)
  return following ? live(following.pointIds).slice(0, 1) : []
}

export function recoveryFamily(lc: LessonCtx, seg: tutor.LessonSegment, stem: string) {
  if (seg.family) return seg.family
  // 概念段的目标可能仅是认出符号，整道母题会考到后面的内容。
  if (seg.kind !== 'steps') return null
  const direct = math.familiesIn([seg.title, ...seg.keywords, stem].join('\n'))[0]
  if (direct) return direct
  for (const id of seg.pointIds) {
    const p = lc.points.get(id)
    if (!p) continue
    const stems = lc.view.papers.flatMap((paper) => paper.questions.filter((q) => p.questionIds.includes(q.id)).map((q) => q.stem))
    const family = matchVariants(p, stems)[0]?.family
    if (family) return family
  }
  return null
}

/** 新题的答案由后端保管；等价数值、公式、全半角写法用现有的核对器。 */
export function matchesKey(answers: string[], input: string, stem = '') {
  if (asksCalendarDate(stem, answers) && answers.every(a => calendarDate(a))) {
    const date = calendarDate(input)
    return !!date && answers.some(a => calendarDate(a) === date)
  }
  const quantity = matchesQuantity(stem, answers, input)
  if (quantity !== undefined) return quantity
  return answers.some((value) => math.verifyAnswer({ type: 'text', value }, input.trim()).ok)
}

/** 只提示下一步，不含这组数字的答案。 */
export function firstHint(family: math.VariantFamilyId | undefined, gate: SegGate) {
  if (gate.path) return '先只看当前这一步。圈出要找的量，按题目给的条件再算一次。'
  if (family === 'cofactor_combination') return '看各个代数余子式的第一个下标。写出替换对应行后的行列式，再沿这一行展开。'
  if (family === 'matrix_equation') return '先把含未知矩阵的项移到同一边，注意矩阵乘法的先后顺序。'
  if (family === 'classical_probability') return '分开数两件事：所有等可能的取法有几种，满足条件的取法有几种。'
  if (family === 'conditional_probability' || family === 'bayes') return '先看已经知道哪个事件发生。这个条件决定分母，再找两个事件同时发生的情形。'
  if (family === 'definite_integral') return '先检查原函数，再分别代入两个端点，留意相减的顺序。'
  if (family === 'derivative') return '先看最外层是乘积、商还是复合函数，再选求导法则。'
  return '先核对题目要求的量和用到的条件，再答这道原题。'
}

export function gateDirection(feedback: Feedback): string {
  switch (feedback) {
    case 'pass': return '这段已过关。只用一句话确认做对的步骤。停在本段，等学生选择下一段。'
    case 'hint': return '第一次错或部分对。只给一个能帮助重算的提示，不给最终答案，不收尾。仍答原题。'
    case 'solution': return '同题第二次错。按原题数字分步解释，指出作答中能确定的卡点，把它写入 remember（misconception）。然后只练一个步骤。'
    case 'prerequisite': return '这是第三次错。先查这题用到的前置知识，用另一种讲法作小例子，再做眼前这一步。记具体卡点为 misconception。'
    case 'step': return '这一步做对了，只说对在哪里。下一步单独作答，不提示其答案。'
    case 'practice': return '这一题做对了。请学生独立做换了数字的整题；不提示新题答案，不讲新内容。'
  }
}
