/**
 * 取记忆：从候选里按「前置关系、最近程度、关键词重合」打分，取前 8 条以内、合计不超过约 1200 字，
 * 编成 m1…mN。只选和这节课有关的：前置课（往前两层）和最近两节课的课堂记录、相关考点的掌握与错误、
 * 全部学习偏好和记号、关键词相关的笔记和易错点、关键词相关还没讲透的问题、
 * 相关考点（或这节课、前置课里）看过的片段效果。
 */
import { clipMath } from './mathtext.ts'
import type { MemoryCandidate, SelectedMemory } from './types.ts'

export interface MemoryContext {
  /** 这节课（或助教对话所在的课）的 id；没有时为 undefined */
  lessonId?: string
  /** 前置课 → 层数（1 = 直接前置，2 = 前置的前置） */
  prereqDepth: Map<string, number>
  /** 最近上过的两节课（不含这节） */
  recentLessonIds: string[]
  /** 这节课直接对应的考点 */
  pointIds: string[]
  /** 前置课的考点（关系弱一点） */
  prereqPointIds?: string[]
  /** 这节课和各段的关键词、考点名 */
  keywords: string[]
  now: Date
}

export interface SelectOptions {
  maxItems?: number
  maxChars?: number
  /** 单条最多多少字（超了截断） */
  maxItemChars?: number
}

const BASE_SCORE: Record<MemoryCandidate['kind'], number> = {
  preference: 5,
  notation: 5,
  misconception: 3,
  mastery: 2.5,
  question: 2.5,
  lesson_log: 2,
  clip_view: 2,
  note: 1.5,
}

/** 关键词命中数（关键词至少 2 个字，按子串匹配，同一个词只算一次） */
export function keywordHits(text: string, keywords: string[]): number {
  const seen = new Set<string>()
  let n = 0
  for (const k of keywords) {
    const t = k.trim()
    if (t.length < 2 || seen.has(t)) continue
    seen.add(t)
    if (text.includes(t)) n++
  }
  return n
}

/** 这条候选和这节课有没有关系（没关系的直接不选） */
function relevant(c: MemoryCandidate, ctx: MemoryContext, hits: number): boolean {
  const pts = new Set([...ctx.pointIds, ...(ctx.prereqPointIds ?? [])])
  const pointHit = c.pointIds.some((p) => pts.has(p))
  const lessonHit = !!c.lessonId && (c.lessonId === ctx.lessonId || ctx.prereqDepth.has(c.lessonId))
  switch (c.kind) {
    case 'preference':
    case 'notation':
      return true
    case 'lesson_log':
      return !!c.lessonId && (c.lessonId === ctx.lessonId || ctx.prereqDepth.has(c.lessonId) || ctx.recentLessonIds.includes(c.lessonId))
    case 'mastery':
      return pointHit
    case 'clip_view':
      // 看过的片段：讲的是这节课 / 前置课的考点，或者就是在这节课、前置课里看的
      return pointHit || lessonHit
    case 'misconception':
    case 'note':
    case 'question':
      return pointHit || lessonHit || hits > 0
  }
}

export function scoreMemory(c: MemoryCandidate, ctx: MemoryContext): number | null {
  const hits = keywordHits(c.text, ctx.keywords)
  if (!relevant(c, ctx, hits)) return null
  let s = BASE_SCORE[c.kind]
  if (c.lessonId) {
    const d = ctx.prereqDepth.get(c.lessonId)
    if (d === 1) s += 3
    else if (d === 2) s += 1.5
    if (c.lessonId === ctx.lessonId) s += 2
    if (ctx.recentLessonIds.includes(c.lessonId)) s += 1
  }
  if (c.pointIds.some((p) => ctx.pointIds.includes(p))) s += 2
  else if (c.pointIds.some((p) => ctx.prereqPointIds?.includes(p))) s += 1
  s += Math.min(3, hits) * 0.7
  const days = Math.max(0, (ctx.now.getTime() - new Date(c.at).getTime()) / 86_400_000)
  if (Number.isFinite(days)) s += Math.exp(-days / 7)
  return Math.round(s * 1000) / 1000
}

/** 选记忆并编号。同分时偏好/记号在前，再按时间新的在前 */
export function selectMemories(cands: MemoryCandidate[], ctx: MemoryContext, opts: SelectOptions = {}): SelectedMemory[] {
  const maxItems = opts.maxItems ?? 8
  const maxChars = opts.maxChars ?? 1200
  const maxItemChars = opts.maxItemChars ?? 240
  const scored = cands
    .map((c) => ({ c, s: scoreMemory(c, ctx) }))
    .filter((x): x is { c: MemoryCandidate; s: number } => x.s !== null && x.c.text.trim() !== '')
    .sort((a, b) => b.s - a.s || b.c.at.localeCompare(a.c.at) || a.c.id.localeCompare(b.c.id))
  const out: SelectedMemory[] = []
  let chars = 0
  for (const { c, s } of scored) {
    if (out.length >= maxItems) break
    // 截短不切进公式；库里旧的半截公式（以前下课写回按字数硬截）这里也去掉
    const text = clipMath(c.text, maxItemChars)
    if (!text) continue
    if (chars + text.length > maxChars) continue
    chars += text.length
    out.push({ ...c, text, score: s, ref: `m${out.length + 1}` })
  }
  return out
}

const KIND_LABEL: Record<MemoryCandidate['kind'], string> = {
  lesson_log: '课堂记录',
  preference: '学习偏好',
  notation: '记号习惯',
  misconception: '易错点',
  note: '笔记',
  question: '问过、还没讲透的问题',
  mastery: '做题情况',
  clip_view: '看过的片段',
}

export function memoryKindLabel(k: MemoryCandidate['kind']): string {
  return KIND_LABEL[k]
}

/** 提示词里的一行：「m1［第 3 课 · 课堂记录］…」 */
export function memoryLine(m: SelectedMemory, lessonNo?: (id: string) => number | undefined): string {
  const no = m.lessonId ? lessonNo?.(m.lessonId) : undefined
  const where = no ? `第 ${no} 课 · ` : ''
  return `${m.ref}［${where}${KIND_LABEL[m.kind]}］${m.text.replace(/\s+/g, ' ')}`
}
