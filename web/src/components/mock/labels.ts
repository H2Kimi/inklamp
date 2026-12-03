/**
 * 模拟冲刺的文字和小换算（纯函数）：时长、倒计时、题号、作答状态、得分、报价。
 */
import type { ExamItem, ItemGrade, MockAnswer, MockLength, MockQuote, ReviewItem } from '../../api/mock'

export const LENGTH_NAME: Record<MockLength, string> = { full: '整套', half: '半套', quick: '快速小测' }

/** 「1:32:05」「32:05」 */
export function clockText(sec: number): string {
  const s = Math.max(0, Math.ceil(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** 「1 小时 32 分钟」「8 分钟」「不到 1 分钟」 */
export function minutesText(sec: number): string {
  const m = Math.round(sec / 60)
  if (m < 1) return '不到 1 分钟'
  const h = Math.floor(m / 60)
  return h > 0 ? `${h} 小时${m % 60 ? ` ${m % 60} 分钟` : ''}` : `${m} 分钟`
}

export const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10))

/** 「约 ¥0.03」「不到 ¥0.01」 */
export function yuanText(y: number): string {
  if (y <= 0) return '¥0'
  if (y < 0.01) return '不到 ¥0.01'
  return `约 ¥${y < 1 ? y.toFixed(2) : y.toFixed(1)}`
}

/** 出卷前「要不要花钱」：一句话 */
export function quoteText(q: MockQuote): string {
  if (!q.needsModel && q.grade === 0) return '不花钱：都是现成的题'
  const parts: string[] = []
  if (q.generate) parts.push(`AI 新出 ${q.generate} 道题`)
  if (q.keys) parts.push(`给 ${q.keys} 道题配答案`)
  if (q.grade) parts.push(`交卷后判 ${q.grade} 道大题`)
  return `${parts.join('、')}，${yuanText(q.yuan)}`
}

/** 写了东西没有（在纸上做也算） */
export function isAnswered(a: MockAnswer | null | undefined): boolean {
  if (!a) return false
  if (a.paper) return true
  if (a.choice?.length) return true
  if (a.text?.trim()) return true
  return !!a.cells?.some((r) => r.some((c) => c.trim() !== ''))
}

/** 作答写成一行（复盘里「我的答案」） */
export function answerLine(a: MockAnswer | null | undefined): string {
  if (!a) return ''
  if (a.choice?.length) return [...a.choice].sort().join('、')
  if (a.paper) return '在纸上做的'
  if (a.cells?.some((r) => r.some((c) => c.trim()))) return a.cells.map((r) => r.map((c) => c.trim() || '?').join(', ')).join('; ')
  return a.text?.trim() ?? ''
}

/** 大题标题后的说明：「（共 5 题，15 分）」 */
export const sectionNote = (count: number, total: number) => `（共 ${count} 题，${fmt(total)} 分）`

/** 交卷确认里的一句话 */
export function submitWarning(items: Pick<ExamItem, 'answer' | 'flagged'>[]): string {
  const left = items.filter((it) => !isAnswered(it.answer)).length
  const flagged = items.filter((it) => it.flagged).length
  const parts: string[] = []
  if (left) parts.push(`还有 ${left} 道没答`)
  if (flagged) parts.push(`${flagged} 道标记了要再看`)
  return parts.length ? `${parts.join('，')}。交卷后不能再改。` : '都答完了。交卷后不能再改。'
}

/** 一道题的得分怎么显示：「3 / 3」「待打分」「AI 判 4 / 10」 */
export function gradeText(g: ItemGrade | null): string {
  if (!g) return ''
  if (g.status === 'pending_ai') return '等 AI 判分'
  if (g.status === 'pending_self') return '等你打分'
  return `${fmt(g.score)} / ${fmt(g.max)}`
}

export type ReviewFilter = 'all' | 'wrong' | 'todo'

export function reviewMatches(it: ReviewItem, f: ReviewFilter): boolean {
  if (f === 'all') return true
  const g = it.grade
  if (f === 'todo') return !!g && g.status !== 'final'
  return !!g && g.status !== 'pending_self' && g.status !== 'pending_ai' && g.score < g.max
}

/** 判分方式给学生看的标签 */
export function gradeBy(it: ReviewItem): string | null {
  const g = it.grade
  if (!g || !g.answered) return null
  if (g.by === 'program') return '程序核对'
  if (g.by === 'match') return it.key?.keyFrom === 'ai' ? '对照 AI 给的答案' : '对照答案'
  if (g.status === 'pending_ai') return null
  if (g.by === 'ai') return g.status === 'ai' ? 'AI 判分，仅供参考' : g.changed ? '改过分' : 'AI 判分，已确认'
  if (g.by === 'self') return g.status === 'pending_self' ? null : '自己打的分'
  return null
}

/** 参考答案的来源标签 */
export function keyTag(it: ReviewItem): string {
  if (!it.key) return ''
  if (it.key.keyFrom === 'program') return '程序验算过'
  if (it.source === 'ai') return 'AI 出题，答案仅供参考'
  if (it.key.keyFrom === 'teacher') return '题目自带'
  return 'AI 给的答案，仅供参考'
}

/** 题目从哪来 */
export function sourceText(it: ReviewItem): string {
  if (it.source === 'variant') return '换数字的同类题'
  if (it.source === 'ai') return it.verified ? 'AI 出题 · 程序核对过' : 'AI 出题'
  return it.origin ?? (it.source === 'exercise' ? '资料里的习题' : '往年卷')
}

/** 「比上一套 +8 分」 */
export function deltaText(d: number | null): string | null {
  if (d === null) return null
  const r = Math.round(d)
  if (r === 0) return '和上一套差不多'
  return r > 0 ? `比上一套多 ${r} 分` : `比上一套少 ${-r} 分`
}

/** 得分率 0–100 */
export const pctOf = (score: number, total: number) => (total > 0 ? Math.max(0, Math.min(100, (score / total) * 100)) : 0)

/** 选项字母 */
export const LETTERS = 'ABCDEFGH'

/** 成绩单上的暂停：「暂停 1 次，共 3 分钟；页面关着 1 小时（不计时）」「没有暂停」 */
export function pauseText(p: { count: number; sec: number; awayCount: number; awaySec: number }): string {
  const own = p.count - p.awayCount
  const parts: string[] = []
  const d = minutesText(p.sec - p.awaySec)
  // 「共 3 分钟」「共不到 1 分钟」
  if (own > 0) parts.push(`暂停 ${own} 次，共${/^\d/.test(d) ? ' ' : ''}${d}`)
  if (p.awayCount > 0) parts.push(`页面关着 ${minutesText(p.awaySec)}（不计时）`)
  return parts.length ? parts.join('；') : '没有暂停'
}
