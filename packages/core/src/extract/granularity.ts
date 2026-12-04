/**
 * 考点粒度检查：纯代码，只看卷面结构（题型、分值、属于哪套卷），不看题目内容，和学科无关。
 *
 * 信号：
 * 1. 同卷大题撞车：同一套卷里两道以上解答/证明类大题落在同一个考点。出卷一般不会用两道大题考同一种方法，
 *    撞车多半是把同一章里方法不同的大题并在了一起。
 * 2. 分值过重：单个考点占这批题卷面分的比例过高，并且里面有两道以上大题。
 * 3. 考点太少：考点数低于按题量推算的下限（只在首次归并时看；增量加卷时考点数由已有考点决定）。
 *
 * 超出上限也计入结构惩罚。首次的小考点对复核在 join.ts 中结合名字、题面和同组票判断。
 * 检查结果给出「可疑考点」和一个惩罚分（越小越好），补救时用来在几个候选结果里挑。
 */
import type { Paper, ResponseType } from '../types.ts'
import type { RawMerge } from './merge.ts'

/** 解答/证明类作答方式（选择、判断、填空以外的主观题） */
export const LONG_RESPONSES: ReadonlySet<ResponseType> = new Set<ResponseType>([
  'math_steps', 'proof', 'essay', 'short_text', 'code', 'structure', 'table', 'translation',
])

/** 大题：解答/证明类，且分值不低于这套卷总分的 5%（至少 4 分）；卷子没有分值时只看作答方式 */
export function largeQuestionIds(papers: Paper[]): Set<string> {
  const out = new Set<string>()
  for (const p of papers) {
    const total = p.questions.reduce((a, q) => a + (q.score > 0 ? q.score : 0), 0)
    const min = Math.max(4, total * 0.05)
    for (const q of p.questions) {
      if (!LONG_RESPONSES.has(q.response)) continue
      if (total === 0 || q.score >= min) out.add(q.id)
    }
  }
  return out
}

export interface PointRange {
  lo: number
  hi: number
}

/**
 * 按题量推算考点总数的大致范围，用作「考点太少」的下限和「拆过头」的上限（只给检查用，不写进提示词）。
 * 同一门课的几套卷大量重复考点，所以考点数主要跟「一套卷有几道题」走，而不是跟总题数成正比：
 * lo = max(总题数/4, 0.6 × 单卷最多题数)，hi = max(lo+2, 总题数/2, 1.2 × 单卷最多题数)，不超过总题数。
 * （提示词里的区间是总题数的 1/4–1/2：两套卷 33 题时下限是 8，模型偶尔正好给 8 个，比一套卷的大题数还少。）
 */
export function estimatePointRange(papers: Paper[]): PointRange {
  const seen = new Set<string>()
  let maxPer = 0
  for (const p of papers) {
    let n = 0
    for (const q of p.questions) {
      if (seen.has(q.id)) continue
      seen.add(q.id)
      n++
    }
    maxPer = Math.max(maxPer, n)
  }
  const total = seen.size
  if (total === 0) return { lo: 0, hi: 0 }
  const lo = Math.min(total, Math.max(1, Math.round(total / 4), Math.round(0.6 * maxPer)))
  const hi = Math.max(lo, Math.min(total, Math.max(lo + 2, Math.round(total / 2), Math.round(1.2 * maxPer))))
  return { lo, hi }
}

/** 参与检查的一道题（顺序和 qRefs 一致） */
export interface GranularityQuestion {
  ref: string
  paperId: string
  score: number
  large: boolean
  /** 给人看的位置，例「2024-2025 三、计算题 第2题」 */
  label: string
}

export type GranularityIssue =
  | { kind: 'large_collision'; ref: string; name: string; paperId: string; questions: string[]; message: string }
  | { kind: 'score_share'; ref: string; name: string; share: number; limit: number; message: string }
  | { kind: 'too_few'; count: number; lo: number; message: string; /** 因为考点太少而拿去检查的大考点 */ refs: string[] }

export interface GranularityCheck {
  /** 用到的考点数（含挂到已有考点的） */
  pointCount: number
  /** 新建考点数 */
  newPointCount: number
  issues: GranularityIssue[]
  /** 建议拆分检查的考点编号（N*） */
  suspects: string[]
  /** 同卷大题撞车的次数（同一考点同一套卷里每多一道大题记 1） */
  collisions: number
  /** 惩罚分：撞车次数 + 分值过重的考点数 + 0.5 × 考点数超出范围的个数；越小越好 */
  penalty: number
  /** 有没有可疑之处（有就该补救） */
  triggered: boolean
}

export interface GranularityCheckOptions {
  /** all：首次归并，全部考点都看；new：增量加卷，只看这次新建的考点（N*），不看考点数 */
  scope: 'all' | 'new'
  range: PointRange
  /** 单个考点卷面分占比上限，默认 0.2；实际用 max(shareLimit, 2 / range.lo)，题少时放宽 */
  shareLimit?: number
}

export const DEFAULT_SHARE_LIMIT = 0.2

export function checkGranularity(raw: RawMerge, questions: GranularityQuestion[], opts: GranularityCheckOptions): GranularityCheck {
  const nameOf = new Map(raw.newPoints.map((p) => [p.ref, p.name]))
  const members = new Map<string, GranularityQuestion[]>()
  for (const q of questions) {
    const ref = raw.assign[q.ref]
    if (!ref) continue
    const list = members.get(ref) ?? []
    list.push(q)
    members.set(ref, list)
  }
  const inScope = (ref: string) => opts.scope === 'all' || ref.startsWith('N')
  const issues: GranularityIssue[] = []
  const suspects = new Set<string>()
  let collisions = 0
  let shareHits = 0
  const totalScore = questions.reduce((a, q) => a + Math.max(0, q.score), 0)
  const limit = Math.max(opts.shareLimit ?? DEFAULT_SHARE_LIMIT, opts.range.lo > 0 ? 2 / opts.range.lo : 1)

  for (const [ref, qs] of members) {
    if (!inScope(ref)) continue
    const name = nameOf.get(ref) ?? ref
    const largeByPaper = new Map<string, GranularityQuestion[]>()
    for (const q of qs) {
      if (!q.large) continue
      const l = largeByPaper.get(q.paperId) ?? []
      l.push(q)
      largeByPaper.set(q.paperId, l)
    }
    for (const [paperId, l] of largeByPaper) {
      if (l.length < 2) continue
      collisions += l.length - 1
      suspects.add(ref)
      issues.push({
        kind: 'large_collision', ref, name, paperId, questions: l.map((q) => q.ref),
        message: `「${name}」里有同一套卷的 ${l.length} 道大题：${l.map((q) => q.label).join('、')}`,
      })
    }
    if (opts.scope === 'all' && totalScore > 0) {
      const share = qs.reduce((a, q) => a + Math.max(0, q.score), 0) / totalScore
      const large = qs.filter((q) => q.large).length
      if (share > limit && large >= 2) {
        shareHits++
        suspects.add(ref)
        issues.push({
          kind: 'score_share', ref, name, share, limit,
          message: `「${name}」占了这批题 ${Math.round(share * 100)}% 的卷面分（上限 ${Math.round(limit * 100)}%），含 ${large} 道大题`,
        })
      }
    }
  }

  const pointCount = members.size
  const newPointCount = [...members.keys()].filter((r) => r.startsWith('N')).length
  let countPenalty = 0
  const tooFewRefs: string[] = []
  if (opts.scope === 'all' && opts.range.lo > 0) {
    if (pointCount < opts.range.lo) {
      issues.push({
        kind: 'too_few', count: pointCount, lo: opts.range.lo, refs: tooFewRefs,
        message: `只有 ${pointCount} 个考点，低于按题量推算的下限 ${opts.range.lo}`,
      })
      countPenalty += (opts.range.lo - pointCount) * 0.5
      // 考点太少：除了上面查出来的，再把题数明显偏多的考点（超过「按下限平均每个考点几题」）也拿去检查，最多 3 个
      const avg = questions.length / opts.range.lo
      ;[...members.entries()]
        .filter(([ref, qs]) => inScope(ref) && !suspects.has(ref) && qs.length >= 2 && qs.length > avg)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 3)
        .forEach(([ref]) => {
          suspects.add(ref)
          tooFewRefs.push(ref)
        })
    }
    if (pointCount > opts.range.hi) countPenalty += (pointCount - opts.range.hi) * 0.5
  }
  const triggered = issues.length > 0
  return {
    pointCount,
    newPointCount,
    issues,
    suspects: [...suspects].filter((r) => r.startsWith('N')),
    collisions,
    penalty: collisions + shareHits + countPenalty,
    triggered,
  }
}
