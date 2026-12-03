/**
 * 卷子的样子：有往年卷就照最近一套的结构（大题、题型、题数、分值、时长），没有就按考点类型给一个常见结构。
 * 半套、快速小测在整套的基础上按比例缩。纯函数。
 */
import type { Paper, ResponseType } from '../types.ts'
import type { Blueprint, BlueprintSection, ItemKind, MockLength } from './types.ts'

export const DEFAULT_MINUTES = 120
export const DEFAULT_TOTAL = 100

/** 三种时长：整套按卷头的时长（读不出按 120 分钟），半套一半，快速小测 20 分钟 */
export const LENGTH_LABEL: Record<MockLength, string> = { full: '整套', half: '半套', quick: '快速小测' }

export function kindOf(r: ResponseType): ItemKind {
  if (r === 'choice_single' || r === 'choice_multi' || r === 'true_false') return 'choice'
  if (r === 'blank') return 'blank'
  if (r === 'math_steps') return 'calc'
  return 'text'
}

/** 题型能不能互相顶替：同一类答题方式；计算、证明、简答都是写在纸上的大题，可以互相顶 */
export function compatible(slot: ResponseType, cand: ResponseType): boolean {
  const a = kindOf(slot)
  const b = kindOf(cand)
  if (a === b) return a !== 'choice' || slot === cand || (slot !== 'choice_multi' && cand !== 'choice_multi')
  return (a === 'calc' || a === 'text') && (b === 'calc' || b === 'text')
}

function mode<T>(xs: T[]): T {
  const cnt = new Map<T, number>()
  for (const x of xs) cnt.set(x, (cnt.get(x) ?? 0) + 1)
  let best = xs[0]
  let n = 0
  for (const [k, v] of cnt) if (v > n) [best, n] = [k, v]
  return best
}

/** 往年卷的结构（整套）：相邻、同名的题归成一个大题 */
export function sectionsOfPaper(paper: Paper): BlueprintSection[] {
  const out: { title: string; responses: ResponseType[]; scores: number[] }[] = []
  for (const q of paper.questions) {
    const last = out[out.length - 1]
    if (last && last.title === q.section) {
      last.responses.push(q.response)
      last.scores.push(q.score)
    } else out.push({ title: q.section, responses: [q.response], scores: [q.score] })
  }
  return out.filter((s) => s.scores.length > 0).map((s) => ({ title: s.title, response: mode(s.responses), scores: s.scores.map((x) => (x > 0 ? x : 1)) }))
}

/** 没有往年卷时的常见结构：选择 / 填空 / 计算或简答 / 综合，总分 100 */
export function defaultSections(types: ResponseType[]): BlueprintSection[] {
  const calc = types.some((t) => kindOf(t) === 'calc')
  return [
    { title: '一、单项选择题', response: 'choice_single', scores: Array(10).fill(2) },
    { title: '二、填空题', response: 'blank', scores: Array(5).fill(4) },
    calc ? { title: '三、计算题', response: 'math_steps', scores: Array(4).fill(10) } : { title: '三、简答题', response: 'short_text', scores: Array(4).fill(10) },
    calc ? { title: '四、综合题', response: 'math_steps', scores: [20] } : { title: '四、论述题', response: 'essay', scores: [20] },
  ]
}

const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length)

/**
 * 按时长缩卷：
 * - 半套：每个大题取一半（四舍五入，至少 1 道）
 * - 快速小测：小题（每题 ≤ 5 分）各取 4 成（至少 1 道），中等的题（≤ 12 分）只在第一个这样的大题里出 1 道，大题不出；
 *   一道小题都没有的卷子，出第一个大题的 1 道
 */
export function scaleSections(full: BlueprintSection[], length: MockLength): BlueprintSection[] {
  if (length === 'full') return full.map((s) => ({ ...s, scores: [...s.scores] }))
  if (length === 'half') {
    return full.map((s) => ({ ...s, scores: s.scores.slice(0, Math.max(1, Math.round(s.scores.length / 2))) }))
  }
  const out: BlueprintSection[] = []
  let mid = false
  for (const s of full) {
    const each = avg(s.scores)
    if (each <= 5) out.push({ ...s, scores: s.scores.slice(0, Math.max(1, Math.round(s.scores.length * 0.4))) })
    else if (each <= 12 && !mid) {
      mid = true
      out.push({ ...s, scores: s.scores.slice(0, 1) })
    }
  }
  if (out.length === 0 && full.length > 0) out.push({ ...full[0], scores: full[0].scores.slice(0, 1) })
  return out
}

export function minutesFor(length: MockLength, fullMinutes: number): number {
  if (length === 'full') return fullMinutes
  if (length === 'half') return Math.max(20, Math.round(fullMinutes / 2))
  return 20
}

/**
 * 卷子的结构。papers：这门课的往年卷（按年份升序，取最后一套，即最近的一套）；没有就按考点题型给常见结构。
 */
export function blueprintFor(papers: Paper[], length: MockLength, pointTypes: ResponseType[] = []): Blueprint {
  const latest = [...papers].filter((p) => p.questions.length > 0).sort((a, b) => (a.year ?? '').localeCompare(b.year ?? '')).at(-1)
  const full = latest ? sectionsOfPaper(latest) : defaultSections(pointTypes)
  const fullMinutes = latest?.header.minutes && latest.header.minutes >= 10 && latest.header.minutes <= 300 ? latest.header.minutes : DEFAULT_MINUTES
  const sections = scaleSections(full, length)
  const totalScore = sections.reduce((s, x) => s + x.scores.reduce((a, b) => a + b, 0), 0)
  const fullTotal = full.reduce((s, x) => s + x.scores.reduce((a, b) => a + b, 0), 0)
  return {
    length,
    minutes: minutesFor(length, fullMinutes),
    totalScore,
    sections,
    from: latest
      ? { paperId: latest.id, totalScore: latest.header.totalScore ?? fullTotal, ...(latest.year ? { year: latest.year } : {}), ...(latest.code ? { code: latest.code } : {}) }
      : null,
  }
}

/** 这套卷子一共几道题 */
export const questionCount = (b: Blueprint) => b.sections.reduce((n, s) => n + s.scores.length, 0)
