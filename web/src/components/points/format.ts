/**
 * 考点页用的小工具：分层文字、题型、出处、修正记录的说法、名字缓存。
 */
import type { Override, OverrideRow, PaperSummary, PointView, PointsPayload, QuestionRef, Tier } from '../../api/types'

export const TIER_LABEL: Record<Tier, string> = { must: '必考', key: '重点', low: '低频', none: '不考' }
export const tierLabel = (tier: Tier, materials = false) => materials && tier === 'low' ? '了解' : TIER_LABEL[tier]
export const isExercise = (q: QuestionRef) => 'sourceRole' in q && q.sourceRole === 'exercises'
export const TIERS: Tier[] = ['must', 'key', 'low', 'none']

/** 13.33 → "13.3"，10 → "10" */
export function num(x: number): string {
  if (!Number.isFinite(x)) return '—'
  return Number.isInteger(x) ? String(x) : x.toFixed(1).replace(/\.0$/, '')
}

const RESPONSE_LABEL: Record<string, string> = {
  choice_single: '选择',
  choice_multi: '多选',
  true_false: '判断',
  blank: '填空',
  short_text: '简答',
  essay: '论述',
  math_steps: '计算',
  proof: '证明',
  code: '编程',
  structure: '作图',
  table: '表格',
  translation: '翻译',
}

/** 原卷题型名缩短：「单项选择题」→「选择」、「计算题」→「计算」 */
function shortType(s: string): string {
  const t = s.replace(/\s/g, '').replace(/题$/, '')
  if (/^单(项|选)/.test(t)) return '选择'
  if (/^多(项|选)/.test(t)) return '多选'
  return t
}

/** 题型列：优先用原卷题型名（按出现顺序去重），没有题目时用作答类型 */
export function typeLabel(p: PointView): string {
  const seen: string[] = []
  for (const q of p.questions) {
    const t = q.displayType ? shortType(q.displayType) : RESPONSE_LABEL[q.response] ?? ''
    if (t && !seen.includes(t)) seen.push(t)
  }
  if (seen.length === 0) for (const r of p.stats.responseTypes) if (RESPONSE_LABEL[r] && !seen.includes(RESPONSE_LABEL[r])) seen.push(RESPONSE_LABEL[r])
  return seen.join(' · ') || '—'
}

/** 「三、计算题」+ 5 →「三、5」 */
export function sectionNo(section: string, no: number): string {
  const m = /^([一二三四五六七八九十百]+|[0-9]+|[IVXⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+)[、.．]/.exec(section)
  return m ? `${m[1]}、${no}` : `${section} ${no}`.trim()
}

const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 大题的顺序：「三、计算题」→ 3；认不出的排最后 */
export function sectionRank(section: string): number {
  const m = /^([一二三四五六七八九十]+|[0-9]+)[、.．]/.exec(section)
  if (!m) return 999
  const t = m[1]
  if (/^[0-9]+$/.test(t)) return Number(t)
  // 十、十一、二十、二十三
  const [hi, lo] = t.includes('十') ? t.split('十') : ['', t]
  const tens = t.includes('十') ? (hi ? (CN_DIGIT[hi] ?? 0) : 1) : 0
  return tens * 10 + (lo ? (CN_DIGIT[lo] ?? 0) : 0)
}

/** 出处：「2023-2024 1-A · 三、5」 */
export function refLabel(q: Pick<QuestionRef, 'year' | 'code' | 'section' | 'no'>): string {
  const paper = [q.year, q.code].filter(Boolean).join(' ')
  const where = sectionNo(q.section, q.no)
  return paper ? `${paper} · ${where}` : where
}

/** 试卷按年份、卷号排（旧的在前），给 Hits 用 */
export function sortPapers(papers: PaperSummary[]): PaperSummary[] {
  return [...papers].sort((a, b) => (a.year ?? '').localeCompare(b.year ?? '') || (a.code ?? '').localeCompare(b.code ?? ''))
}

/** 每套卷里有没有这个考点的题 */
export function hitsOf(p: PointView, papers: PaperSummary[] | undefined): number[] {
  if (!papers || papers.length === 0) {
    const total = Math.max(p.stats.papersTotal, 0)
    return Array.from({ length: total }, (_, i) => (i < p.stats.papersHit ? 1 : 0))
  }
  const hit = new Set(p.questions.map((q) => q.paperId))
  return papers.map((x) => (hit.has(x.id) ? 1 : 0))
}

/** 同一道题出现在几套卷里时合成一条（出处按卷的顺序） */
export interface QuestionGroup {
  id: string
  refs: QuestionRef[]
  first: QuestionRef
}

export function groupQuestions(refs: QuestionRef[], papers: PaperSummary[] | undefined): QuestionGroup[] {
  const order = new Map((papers ?? []).map((p, i) => [p.id, i]))
  const byId = new Map<string, QuestionRef[]>()
  for (const r of refs) {
    const list = byId.get(r.id)
    if (list) list.push(r)
    else byId.set(r.id, [r])
  }
  const rank = (r: QuestionRef) => order.get(r.paperId) ?? Number.MAX_SAFE_INTEGER
  const groups = [...byId.entries()].map(([id, list]) => {
    const sorted = [...list].sort((a, b) => rank(a) - rank(b) || (a.year ?? '').localeCompare(b.year ?? ''))
    return { id, refs: sorted, first: sorted[0] }
  })
  return groups.sort(
    (a, b) =>
      rank(a.first) - rank(b.first) ||
      (a.first.year ?? '').localeCompare(b.first.year ?? '') ||
      sectionRank(a.first.section) - sectionRank(b.first.section) ||
      a.first.no - b.first.no,
  )
}

/** 实际集中度：coverage 里那几个考点的分值占比（四舍五入到整数百分比） */
export function coverageShare(data: PointsPayload): number {
  const total = data.coverage.totalScore
  if (!total) return 0
  const ids = new Set(data.coverage.pointIds)
  const sum = data.points.filter((p) => ids.has(p.id)).reduce((s, p) => s + p.stats.totalScore, 0)
  return Math.round((sum / total) * 100)
}

/* ------------------------------ 名字缓存 ------------------------------ */
// 合并后被并掉的考点从生效视图里消失，修正记录里只剩 id；这里记住见过的名字（每门课一份，存浏览器里，丢了也不影响功能）

const nameCache = new Map<string, Record<string, string>>()
const NAMES_KEY = (courseId: string) => `ecw.points.names.${courseId}`
const DESC_KEY = (courseId: string) => `ecw.points.desc.${courseId}`

function load(key: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(key)
    const v = raw ? (JSON.parse(raw) as unknown) : null
    return v && typeof v === 'object' ? (v as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function save(key: string, v: Record<string, string>) {
  try {
    localStorage.setItem(key, JSON.stringify(v))
  } catch {
    /* 隐私模式等：只在内存里记 */
  }
}

function names(courseId: string): Record<string, string> {
  let m = nameCache.get(courseId)
  if (!m) {
    m = load(NAMES_KEY(courseId))
    nameCache.set(courseId, m)
  }
  return m
}

export function rememberNames(courseId: string, points: { id: string; name: string }[]) {
  const m = names(courseId)
  let changed = false
  for (const p of points) {
    if (m[p.id] !== p.name) {
      m[p.id] = p.name
      changed = true
    }
  }
  if (changed) save(NAMES_KEY(courseId), m)
}

/* ------------------------------ 修正记录的说法 ------------------------------ */

export interface DescribeCtx {
  /** 当前生效的考点 */
  points: PointView[]
  courseId: string
  /** 修正提交前描述（改名时能说出旧名） */
  before?: boolean
}

function q(s: string) {
  return `「${s}」`
}

export function questionLabel(points: PointView[], questionId: string): string | null {
  for (const p of points) {
    const r = p.questions.find((x) => x.id === questionId)
    if (r) return refLabel(r)
  }
  return null
}

export function describe(op: Override, ctx: DescribeCtx): string {
  const cache = names(ctx.courseId)
  const nameOf = (id: string) => ctx.points.find((p) => p.id === id)?.name ?? cache[id]
  switch (op.op) {
    case 'rename': {
      const old = ctx.before ? nameOf(op.pointId) : undefined
      return old ? `${q(old)}改名为${q(op.name)}` : `改名为${q(op.name)}`
    }
    case 'set_tier': {
      const n = nameOf(op.pointId)
      return `${n ? q(n) : '一个考点'}设为${TIER_LABEL[op.tier]}`
    }
    case 'exclude': {
      const n = nameOf(op.pointId)
      return `${n ? q(n) : '一个考点'}标为不考`
    }
    case 'merge': {
      const from = op.from.filter((id) => id !== op.into)
      const known = from.map(nameOf)
      const into = nameOf(op.into)
      const head = known.every(Boolean) ? known.map((n) => q(n!)).join('') : `${from.length} 个考点`
      return `${head}并入${into ? q(into) : '另一个考点'}`
    }
    case 'move_question': {
      const label = questionLabel(ctx.points, op.questionId)
      const to = nameOf(op.toPointId)
      return `${label ?? '一道题'} 挪到${to ? q(to) : '另一个考点'}`
    }
  }
}

/** 提交时记下的说法（序号 → 文字），撤销列表优先用它 */
export function rememberDescriptions(courseId: string, seqs: number[], texts: string[]) {
  const m = load(DESC_KEY(courseId))
  seqs.forEach((s, i) => {
    if (texts[i]) m[String(s)] = texts[i]
  })
  save(DESC_KEY(courseId), m)
}

export function describeRow(row: OverrideRow, ctx: DescribeCtx): string {
  const saved = load(DESC_KEY(ctx.courseId))[String(row.seq)]
  return saved ?? describe(row.op, ctx)
}

/** 这个考点有没有手动定层（set_tier / exclude） */
export function manualTierRows(rows: OverrideRow[] | undefined, pointId: string): OverrideRow[] {
  return (rows ?? []).filter((r) => (r.op.op === 'set_tier' || r.op.op === 'exclude') && r.op.pointId === pointId)
}
