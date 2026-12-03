/**
 * FSRS-5 记忆模型（纯函数，不依赖时钟）。
 *
 * 来源与版本：公式和默认参数取自 open-spaced-repetition/ts-fsrs v4.7.1（包内标注 `FSRS-5.0`）。
 * 2026-12-01 从 unpkg 的 ts-fsrs@4.7.1/dist/index.mjs 逐项核对过：
 *   - default_w（19 个参数，见 FSRS5_DEFAULT_W）
 *   - 遗忘曲线 R(t,S) = (1 + FACTOR·t/S)^DECAY，DECAY = -0.5，FACTOR = 19/81（t = S 时 R = 0.9）
 *   - 初始稳定性 S0(G) = max(w[G-1], 0.1)；初始难度 D0(G) = clamp(w4 − e^{w5·(G−1)} + 1, 1, 10)
 *   - 难度更新：ΔD = −w6·(G−3)，线性阻尼 D' = D + ΔD·(10−D)/9，再向 D0(Easy) 均值回归 w7·D0(4) + (1−w7)·D'
 *   - 记住后的稳定性 S·(1 + e^{w8}·(11−D)·S^{−w9}·(e^{w10·(1−R)}−1)·[Hard: w15]·[Easy: w16])
 *   - 遗忘后的稳定性 w11·D^{−w12}·((S+1)^{w13}−1)·e^{w14·(1−R)}，再取 min(它, S / e^{w17·w18})
 *   - 同一天复习（elapsed_days = 0 且开启短期）：S·e^{w17·(G−3+w18)}
 *   - 稳定性下限 0.01、上限 36500；稳定性更新用的是更新前的难度
 *
 * 和 ts-fsrs 的差别（有意为之）：
 *   - 间隔用小数天（ts-fsrs 的调度器按整天取整）；「同一天」由调用方按本地日期判断后传入。
 *   - 不做间隔模糊（fuzz）、最大间隔、学习步（learning steps）。
 */

/** 评分：1 Again / 2 Hard / 3 Good / 4 Easy */
export type Grade = 1 | 2 | 3 | 4

export const AGAIN: Grade = 1
export const HARD: Grade = 2
export const GOOD: Grade = 3
export const EASY: Grade = 4

/** FSRS-5 默认参数（ts-fsrs v4.7.1 default_w） */
export const FSRS5_DEFAULT_W: readonly number[] = Object.freeze([
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605,
  2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
])

export const DECAY = -0.5
export const FACTOR = 19 / 81
export const S_MIN = 0.01
export const S_MAX = 36500

/** 一份 FSRS 记忆：难度 D（1–10）、稳定性 S（天） */
export interface Memory {
  d: number
  s: number
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi)
}

/** 可提取性：距上次复习 elapsedDays 天、稳定性为 s 时还能想起来的概率 */
export function forgettingCurve(elapsedDays: number, s: number): number {
  const t = Math.max(0, elapsedDays)
  if (s <= 0) return 0
  return Math.pow(1 + (FACTOR * t) / s, DECAY)
}

/** 达到目标保持率 r 的间隔（天）。r = 0.9 时正好等于 S */
export function intervalForRetention(s: number, r = 0.9): number {
  return (s / FACTOR) * (Math.pow(r, 1 / DECAY) - 1)
}

/** 初始难度（未截断），用作均值回归的目标 */
function rawInitDifficulty(g: Grade, w: readonly number[]): number {
  return w[4] - Math.exp((g - 1) * w[5]) + 1
}

export function initDifficulty(g: Grade, w: readonly number[] = FSRS5_DEFAULT_W): number {
  return clamp(rawInitDifficulty(g, w), 1, 10)
}

export function initStability(g: Grade, w: readonly number[] = FSRS5_DEFAULT_W): number {
  return Math.max(w[g - 1], 0.1)
}

export function nextDifficulty(d: number, g: Grade, w: readonly number[] = FSRS5_DEFAULT_W): number {
  const delta = -w[6] * (g - 3)
  const damped = d + (delta * (10 - d)) / 9
  // ts-fsrs v4.7.1 里均值回归的目标也经过 constrain_difficulty；D0(4) 本身在 1–10 内，这里同样截断
  const target = initDifficulty(EASY, w)
  return clamp(w[7] * target + (1 - w[7]) * damped, 1, 10)
}

export function nextRecallStability(d: number, s: number, r: number, g: Grade, w: readonly number[] = FSRS5_DEFAULT_W): number {
  const hardPenalty = g === HARD ? w[15] : 1
  const easyBonus = g === EASY ? w[16] : 1
  const next =
    s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hardPenalty * easyBonus)
  return clamp(next, S_MIN, S_MAX)
}

/** 遗忘后的长期稳定性（未与短期上限比较） */
export function nextForgetStability(d: number, s: number, r: number, w: readonly number[] = FSRS5_DEFAULT_W): number {
  const next = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14])
  return clamp(next, S_MIN, S_MAX)
}

export function nextShortTermStability(s: number, g: Grade, w: readonly number[] = FSRS5_DEFAULT_W): number {
  return clamp(s * Math.exp(w[17] * (g - 3 + w[18])), S_MIN, S_MAX)
}

/**
 * 一次作答后的记忆（对应 ts-fsrs v4.7.1 的 FSRSAlgorithm.next_state，enable_short_term = true）。
 * @param mem 之前的记忆；null 表示第一次作答，按评分初始化
 * @param elapsedDays 距上次复习的天数（小数）
 * @param sameDay 是否和上次复习在同一个本地日期（是则用短期稳定性公式）
 */
export function nextMemory(
  mem: Memory | null,
  elapsedDays: number,
  sameDay: boolean,
  g: Grade,
  w: readonly number[] = FSRS5_DEFAULT_W,
): Memory {
  if (!mem) return { d: initDifficulty(g, w), s: initStability(g, w) }
  const { d, s } = mem
  const r = forgettingCurve(elapsedDays, s)
  let next: number
  if (sameDay) {
    next = nextShortTermStability(s, g, w)
  } else if (g === AGAIN) {
    const shortCap = s / Math.exp(w[17] * w[18])
    next = clamp(shortCap, S_MIN, nextForgetStability(d, s, r, w))
  } else {
    next = nextRecallStability(d, s, r, g, w)
  }
  return { d: nextDifficulty(d, g, w), s: next }
}
