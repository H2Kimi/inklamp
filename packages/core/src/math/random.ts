/**
 * 确定性随机数：同一个 seed 永远得到同一串数（变式题要可复现，不能用 Math.random）。
 * 种子先做 FNV-1a 哈希，再用 mulberry32 生成。
 */

export interface Rng {
  /** [0, 1) 之间的数 */
  next(): number
  /** [lo, hi] 之间的整数（含两端） */
  int(lo: number, hi: number): number
  /** 以概率 p 返回 true */
  chance(p: number): boolean
  pick<T>(arr: readonly T[]): T
  /** 返回打乱后的新数组 */
  shuffle<T>(arr: readonly T[]): T[]
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export function createRng(seed: number | string): Rng {
  if (typeof seed === 'number' && !Number.isFinite(seed)) throw new RangeError('seed 必须是有限数')
  let state = fnv1a(String(seed))
  const next = (): number => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number): number => {
    if (hi < lo) throw new RangeError(`区间不对：[${lo}, ${hi}]`)
    return lo + Math.floor(next() * (hi - lo + 1))
  }
  return {
    next,
    int,
    chance: (p) => next() < p,
    pick: (arr) => {
      if (arr.length === 0) throw new RangeError('不能从空数组里取')
      return arr[int(0, arr.length - 1)]
    },
    shuffle: (arr) => {
      const a = arr.slice()
      for (let i = a.length - 1; i > 0; i--) {
        const j = int(0, i)
        const t = a[i]
        a[i] = a[j]
        a[j] = t
      }
      return a
    },
  }
}
