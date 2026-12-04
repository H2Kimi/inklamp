/** 首次归并的定向合并。数量只调整复核灵敏度，模型只能选择有证据的整对考点。 */
import type { Question } from '../types.ts'
import type { GranularityQuestion } from './granularity.ts'
import { makeMergeValidator, type RawMerge } from './merge.ts'
import { wordPairs } from './method-evidence.ts'
import { normalizePointName } from './normalize.ts'

export type FineQuestion = GranularityQuestion & Pick<Question, 'stem' | 'response'>
export interface FinePair {
  left: string
  right: string
}

export interface FineReport {
  count: number
  upper: number
  pairs: FinePair[]
  before: number
  candidate?: number
  after: number
  joined: number
}

export function findFinePairs(raw: RawMerge, qs: FineQuestion[], upper: number, samples: RawMerge[], beforeSplit?: RawMerge): FinePair[] {
  const members = new Map<string, FineQuestion[]>()
  for (const q of qs) {
    const ref = raw.assign[q.ref]
    const group = members.get(ref) ?? []
    group.push(q)
    members.set(ref, group)
  }
  const groups = raw.newPoints.filter(p => members.has(p.ref)).map(p => {
    const questions = members.get(p.ref)!
    return { ...p, questions, title: wordPairs(p.name), body: wordPairs(questions.map(q => q.stem).join('\n')) }
  })
  // 本批标题里越少见的相邻汉字，重合时权重越大。
  const frequency = new Map<string, number>()
  for (const g of groups) for (const term of g.title) frequency.set(term, (frequency.get(term) ?? 0) + 1)
  const weight = (term: string) => Math.log((groups.length + 1) / frequency.get(term)!)
  const titleWeight = groups.map(g => [...g.title].reduce((sum, t) => sum + weight(t), 0))
  const supportedOverlap = groups.length > upper ? 0.22 : 0.34
  const candidates: (FinePair & { score: number })[] = []
  for (const [i, a] of groups.entries()) {
    for (let j = i + 1; j < groups.length; j++) {
      const b = groups[j]
      if (Math.min(a.questions.length, b.questions.length) > 2 || raw.outline[a.ref] !== raw.outline[b.ref]) continue
      const cross = a.questions.flatMap(x => b.questions.map(y => [x, y] as const))
      if (cross.some(([x, y]) => (x.large && y.large && x.paperId === y.paperId)
        || (beforeSplit && beforeSplit.assign[x.ref] === beforeSplit.assign[y.ref]))) continue
      const shared = [...a.title].filter(t => b.title.has(t))
      const overlap = 2 * shared.reduce((sum, t) => sum + weight(t), 0) / (titleWeight[i] + titleWeight[j] || 1)
      const corroborated = shared.some(t => a.body.has(t) && b.body.has(t))
        || cross.some(([x, y]) => x.paperId !== y.paperId && x.response === y.response)
      // 同组票按两边所有跨组题对取平均，仅一两道边界题碰巧同组不足以提出整组合并。
      const votes = samples.length < 3 ? 0 : cross.reduce((n, [x, y]) =>
        n + samples.filter(s => s.assign[x.ref] === s.assign[y.ref]).length, 0) / (samples.length * cross.length)
      const similarNames = shared.length >= 2 && (overlap >= 0.58 || (corroborated && overlap >= supportedOverlap))
      if (votes >= 2 / 3 || similarNames) candidates.push({ left: a.ref, right: b.ref, score: Math.max(votes, overlap) })
    }
  }
  // 一次看至多十二对。分数一样时沿用原考点顺序。
  return candidates.sort((a, b) => b.score - a.score).slice(0, 12).map(({ left, right }) => ({ left, right }))
}

export function buildJoinUser(raw: RawMerge, pairs: FinePair[], refs: string[], lines: string[]) {
  const review = new Set(pairs.flatMap(p => [p.left, p.right]))
  const parts = ['可复核的考点对', ...pairs.map((p, i) => `P${i + 1} = ${p.left} + ${p.right}`)]
  for (const p of raw.newPoints.filter(p => review.has(p.ref))) {
    parts.push('', `## ${p.ref} ${p.name}`, ...lines.filter((_, i) => raw.assign[refs[i]] === p.ref))
  }
  return parts.join('\n')
}

interface Join {
  pair: string
  name: string
}

export function makeJoinValidator(raw: RawMerge, pairs: FinePair[]) {
  const validateName = makeMergeValidator([], [])
  return (value: unknown): Join[] => {
    if (!value || typeof value !== 'object' || !('joins' in value) || !Array.isArray(value.joins)) throw new Error('需要合并清单 joins')
    const used = new Set<string>()
    const names = new Set<string>()
    const active = new Set(Object.values(raw.assign))
    return value.joins.map((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || !('pair' in entry) || !('name' in entry)
          || typeof entry.name !== 'string' || typeof entry.pair !== 'string') throw new Error('每项要有考点对编号和中文名')
      const pair = pairs.find((_, i) => entry.pair === 'P' + (i + 1))
      if (!pair || used.has(pair.left) || used.has(pair.right)) throw new Error('考点对超出清单，或同一考点参加了多次合并')
      const name = entry.name.trim()
      validateName({ newPoints: [{ ref: 'N1', name }], assign: {} })
      const key = normalizePointName(name)
      if (names.has(key) || raw.newPoints.some(p => active.has(p.ref) && p.ref !== pair.left && p.ref !== pair.right
        && normalizePointName(p.name) === key)) throw new Error('合并后的名字与其他考点重名')
      names.add(key)
      used.add(pair.left)
      used.add(pair.right)
      return { pair: entry.pair, name }
    })
  }
}

export function applyJoins(raw: RawMerge, pairs: FinePair[], joins: Join[]): RawMerge {
  const points = new Map(raw.newPoints.map(p => [p.ref, p]))
  const outline = { ...raw.outline }
  const moved = new Map<string, string>()
  for (const join of joins) {
    const { left, right } = pairs[Number(join.pair.slice(1)) - 1]
    const a = points.get(left)!
    const b = points.get(right)!
    const aliases = new Set([a.name, b.name, ...a.aliases, ...b.aliases])
    aliases.delete(join.name)
    points.set(left, { ref: left, name: join.name, aliases: [...aliases] })
    points.delete(right)
    delete outline[right]
    moved.set(right, left)
  }
  return { newPoints: [...points.values()], outline,
    assign: Object.fromEntries(Object.entries(raw.assign).map(([q, ref]) => [q, moved.get(ref) ?? ref])) }
}

/** 固定复核前的题对作比较。改名不会消除重复嫌疑，只有两组的题实际合到一起才扣分。 */
export function finePenalty(coarsePenalty: number, pairs: FinePair[], original: RawMerge, candidate: RawMerge) {
  const members = new Map(Object.entries(original.assign).map(([q, ref]) => [ref, q]))
  const separated = pairs.filter(p => candidate.assign[members.get(p.left)!] !== candidate.assign[members.get(p.right)!])
  return coarsePenalty + 0.5 * separated.length
}
