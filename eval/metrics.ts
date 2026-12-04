/**
 * 评测用的纯函数：题干相似度、金标准对齐、聚类一致率（Rand 指数、调整 Rand 指数、同组对的 P/R/F1）。
 */
import { normalizeStem } from '../packages/core/src/extract/normalize.ts'

/** 字符二元组 Dice 系数（规范化后），0–1 */
export function stemSimilarity(a: string, b: string): number {
  const x = normalizeStem(a)
  const y = normalizeStem(b)
  if (x === y) return 1
  if (x.length < 2 || y.length < 2) return 0
  const grams = (s: string) => {
    const m = new Map<string, number>()
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2)
      m.set(g, (m.get(g) ?? 0) + 1)
    }
    return m
  }
  const gx = grams(x)
  const gy = grams(y)
  let inter = 0
  for (const [g, n] of gx) inter += Math.min(n, gy.get(g) ?? 0)
  return (2 * inter) / (x.length - 1 + (y.length - 1))
}

/**
 * 贪心一对一对齐：按相似度从高到低配对，低于阈值的不配。
 * 返回 gold 下标 → pred 下标（没配上为 -1）。
 */
export function greedyMatch(gold: string[], pred: string[], threshold = 0.5): { match: number[]; sim: number[] } {
  const pairs: { i: number; j: number; s: number }[] = []
  for (let i = 0; i < gold.length; i++) {
    for (let j = 0; j < pred.length; j++) pairs.push({ i, j, s: stemSimilarity(gold[i], pred[j]) })
  }
  pairs.sort((a, b) => b.s - a.s)
  const match = new Array<number>(gold.length).fill(-1)
  const sim = new Array<number>(gold.length).fill(0)
  const usedPred = new Set<number>()
  for (const p of pairs) {
    if (p.s < threshold) break
    if (match[p.i] !== -1 || usedPred.has(p.j)) continue
    match[p.i] = p.j
    sim[p.i] = p.s
    usedPred.add(p.j)
  }
  return { match, sim }
}

export interface PairStats {
  /** Rand 指数：同组/不同组关系一致的题对占比 */
  rand: number
  /** 调整 Rand 指数：扣掉随机分组的期望，0≈随机、1=完全一致 */
  ari: number
  /** 以 b 为准，a 里「同组」题对的精确率 / 召回率 / F1 */
  precision: number
  recall: number
  f1: number
  pairs: number
}

/** 两种分组的两两比较；a、b 按同一顺序给每道题的组标签 */
export function comparePartitions(a: string[], b: string[]): PairStats {
  if (a.length !== b.length) throw new Error('两组标签长度不同')
  const n = a.length
  let ss = 0 // 都同组
  let sd = 0 // a 同 b 不同
  let ds = 0 // a 不同 b 同
  let dd = 0
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const sa = a[i] === a[j]
      const sb = b[i] === b[j]
      if (sa && sb) ss++
      else if (sa) sd++
      else if (sb) ds++
      else dd++
    }
  }
  const pairs = ss + sd + ds + dd
  const rand = pairs ? (ss + dd) / pairs : 1
  // ARI（Hubert & Arabie），用题对计数表示
  const sumA = ss + sd
  const sumB = ss + ds
  const expected = pairs ? (sumA * sumB) / pairs : 0
  const maxIdx = (sumA + sumB) / 2
  const ari = maxIdx - expected === 0 ? 1 : (ss - expected) / (maxIdx - expected)
  const precision = sumA ? ss / sumA : 1
  const recall = sumB ? ss / sumB : 1
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0
  return { rand, ari, precision, recall, f1, pairs }
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
export const pct = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`

/** M1-A 按卷面顺序只计每道题的第一次出现。 */
export function uniqueIds(papers: { questions: { id: string }[] }[]) {
  return [...new Set(papers.flatMap(p => p.questions.map(q => q.id)))]
}

/** M1-A 的金标准 ±25%，上下界都包含在内。 */
export function okRange(goldCount: number) {
  return [Math.ceil(goldCount * 0.75), Math.floor(goldCount * 1.25)] as const
}

/** 每次分析都按同一批题的顺序给标签。每两次只比较一次，重命名考点不影响结果。 */
export function pairwiseAgreement(partitions: string[][]) {
  if (partitions.length < 2 || !partitions[0].length) throw new Error('两两比较至少需要两次非空分组')
  const pairs = partitions.flatMap((a, i) => partitions.slice(i + 1).map((b, j) => {
    const { ari, f1 } = comparePartitions(a, b)
    return { first: i + 1, second: i + j + 2, ari, f1 }
  }))
  const aris = pairs.map(p => p.ari)
  const f1s = pairs.map(p => p.f1)
  return { pairs, meanAri: mean(aris), minAri: Math.min(...aris), meanF1: mean(f1s), minF1: Math.min(...f1s) }
}
