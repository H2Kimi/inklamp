/**
 * 候选片段排序：相关度为主，整套课、播放量（取对数）、时长合理、UP 主效果、和同门课已选老师一致、定位精度为辅。
 * 权重全部可配；UP 主效果（看完片段后复测做对 / 做错）由调用方从作答记录现算后传进来。
 */

export type ClipPrecision = 'subtitle' | 'chapter' | 'page'

export interface RankWeights {
  relevance: number
  series: number
  popularity: number
  duration: number
  /** 看过这位 UP 主的片段后复测的效果（-1..1） */
  upEffect: number
  /** 这门课里其他段已经用了这位老师（前后讲法一致） */
  teacher: number
  precision: number
}

export const DEFAULT_RANK_WEIGHTS: RankWeights = {
  relevance: 0.6,
  series: 0.08,
  popularity: 0.1,
  duration: 0.07,
  upEffect: 0.12,
  teacher: 0.05,
  precision: 0.05,
}

export interface RankCandidate {
  /** 0–1 */
  relevance: number
  /** 整门课的系列（分 P 多或属于合集） */
  series: boolean
  playCount: number | null
  /** 片段时长（秒）：定位到时间时是窗口长度，只到集时是这一集的时长 */
  clipSec: number | null
  precision: ClipPrecision
  upMid: number | null
  bvid: string
}

export interface RankOptions {
  weights?: Partial<RankWeights>
  /** UP 主 mid → 效果分（-1..1），见 upEffectScores */
  upEffect?: ReadonlyMap<number, number>
  /** UP 主 mid → 一致性分（0..1），例如这门课里有几段已经选了这位老师 */
  teacher?: ReadonlyMap<number, number>
  /** 相关度低于它的直接丢掉（默认 0.2） */
  minRelevance?: number
}

export interface RankBreakdown {
  relevance: number
  series: number
  popularity: number
  duration: number
  upEffect: number
  teacher: number
  precision: number
}

export type Ranked<T> = T & { rankScore: number; breakdown: RankBreakdown }

/** 播放量取对数：1000 万播放 ≈ 1 */
export function popularityScore(play: number | null): number {
  if (!play || play <= 0) return 0
  return Math.min(1, Math.log10(play + 1) / 7)
}

/**
 * 时长是否合理：定位到时间的窗口 2–10 分钟最好；只到集的，3–30 分钟最好，太长（一集一个半小时）扣分，不到 1 分钟的短视频也扣分。
 */
export function durationFit(sec: number | null, precision: ClipPrecision): number {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return 0.5
  const m = sec / 60
  if (precision !== 'page') {
    if (m < 1) return 0.3
    if (m < 2) return 0.7
    if (m <= 10) return 1
    if (m <= 20) return 0.7
    return 0.4
  }
  if (m < 1) return 0.1
  if (m < 3) return 0.6
  if (m <= 30) return 1
  if (m <= 60) return 0.75
  if (m <= 100) return 0.5
  return 0.3
}

const PRECISION_SCORE: Record<ClipPrecision, number> = { subtitle: 1, chapter: 0.7, page: 0 }

/** 打分并从高到低排（分数相同保持原顺序） */
export function rankCandidates<T extends RankCandidate>(items: readonly T[], opts: RankOptions = {}): Ranked<T>[] {
  const w = { ...DEFAULT_RANK_WEIGHTS, ...(opts.weights ?? {}) }
  const minRel = opts.minRelevance ?? 0.2
  const scored = items
    .filter((c) => c.relevance >= minRel)
    .map((c, idx) => {
      const b: RankBreakdown = {
        relevance: clamp01(c.relevance),
        series: c.series ? 1 : 0,
        popularity: popularityScore(c.playCount),
        duration: durationFit(c.clipSec, c.precision),
        upEffect: c.upMid !== null ? clamp(opts.upEffect?.get(c.upMid) ?? 0, -1, 1) : 0,
        teacher: c.upMid !== null ? clamp01(opts.teacher?.get(c.upMid) ?? 0) : 0,
        precision: PRECISION_SCORE[c.precision],
      }
      const rankScore =
        w.relevance * b.relevance +
        w.series * b.series +
        w.popularity * b.popularity +
        w.duration * b.duration +
        w.upEffect * b.upEffect +
        w.teacher * b.teacher +
        w.precision * b.precision
      return { ...c, rankScore: Math.round(rankScore * 1000) / 1000, breakdown: b, idx }
    })
  scored.sort((a, b) => b.rankScore - a.rankScore || a.idx - b.idx)
  return scored.map(({ idx: _idx, ...rest }) => rest as unknown as Ranked<T>)
}

export interface PickOptions {
  /** 取几个（默认 3） */
  n?: number
  /** 同一个视频最多几个（默认 1：「换一个」应该换到别的视频） */
  maxPerVideo?: number
  /** 同一位 UP 主最多几个（默认 2） */
  maxPerUp?: number
}

/** 按顺序挑前 n 个，同一视频、同一 UP 主有上限（排好序的输入） */
export function pickTop<T extends { bvid: string; upMid: number | null }>(sorted: readonly T[], opts: PickOptions = {}): T[] {
  const n = opts.n ?? 3
  const maxV = opts.maxPerVideo ?? 1
  const maxU = opts.maxPerUp ?? 2
  const byV = new Map<string, number>()
  const byU = new Map<number, number>()
  const out: T[] = []
  for (const c of sorted) {
    if (out.length >= n) break
    if ((byV.get(c.bvid) ?? 0) >= maxV) continue
    if (c.upMid !== null && (byU.get(c.upMid) ?? 0) >= maxU) continue
    out.push(c)
    byV.set(c.bvid, (byV.get(c.bvid) ?? 0) + 1)
    if (c.upMid !== null) byU.set(c.upMid, (byU.get(c.upMid) ?? 0) + 1)
  }
  return out
}

export interface UpEffectInput {
  mid: number
  /** 看完片段后 2 小时内相关考点做对的次数 */
  correct: number
  wrong: number
}

/**
 * UP 主效果分：(对 − 错) / (对 + 错 + 1)，落在 (-1, 1)。看完还错的老师得负分，排序时往后放。
 */
export function upEffectScores(items: readonly UpEffectInput[]): Map<number, number> {
  const acc = new Map<number, { c: number; w: number }>()
  for (const x of items) {
    const a = acc.get(x.mid) ?? { c: 0, w: 0 }
    a.c += Math.max(0, x.correct)
    a.w += Math.max(0, x.wrong)
    acc.set(x.mid, a)
  }
  const out = new Map<number, number>()
  for (const [mid, a] of acc) out.set(mid, Math.round(((a.c - a.w) / (a.c + a.w + 1)) * 1000) / 1000)
  return out
}

function clamp(x: number, lo: number, hi: number): number {
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : 0
}

function clamp01(x: number): number {
  return clamp(x, 0, 1)
}
