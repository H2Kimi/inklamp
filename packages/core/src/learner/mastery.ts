/**
 * 掌握度模型：初始化、作答更新、考试时记得的概率、预计卷面分、学习入口。
 *
 * 原则：只有作答（onAttempt）会改 FSRS 的 D/S；看讲解（onTaught）只记「已看过」。
 */
import type { Attempt, Base, MasteryPhase, MasteryState, ScoreForecast } from '../types.ts'
import {
  AGAIN,
  EASY,
  FSRS5_DEFAULT_W,
  GOOD,
  HARD,
  type Grade,
  type Memory,
  forgettingCurve,
  initDifficulty,
  nextMemory,
} from './fsrs.ts'
import { MINUTE_MS, dayKey, daysBetween, parseInstant, startOfNextDay } from './clock.ts'

/**
 * learner 在 MasteryState 之外需要的字段（全部可选）。
 * 这些字段还没进 types.ts（已在报告里提出契约变更）；存储时请把整个对象原样保存，否则「当天答错次数」
 * 「连对里是否隔过 2 小时」等信息会丢失。
 */
export interface LearnerExtra {
  /** 课堂里主动记成没掌握，次日起优先复测。完成到期的检索后清除。 */
  lessonRetestOn?: string
  /** 课堂中这个考点累计答错的次数，三次起在课堂标出。 */
  lessonWrong?: number
  /** 建课时选的基础 */
  base?: Base
  /** 还没有作答记忆时，「考试时会做」的先验概率 */
  prior?: number
  /** 上次接触（作答或看讲解）的时间 ISO */
  lastContactAt?: string
  /** 最近一次看讲解的时间 ISO */
  taughtAt?: string
  /** 本轮连对里是否至少有一次距上次接触 ≥ 2 小时 */
  spacedOk?: boolean
  /** wrongToday 对应的本地日期 YYYY-MM-DD */
  wrongDay?: string
  /** 当天答错次数（计算失误不算） */
  wrongToday?: number
  /** 计算失误（方法对）的累计次数，即「粗心」 */
  slips?: number
  /** 最近几次作答用时（秒），用来估「用时过长」和排程时长 */
  secLog?: number[]
  /**
   * 最近一次「新学」（看讲解进入学习，或冷做一题）的本地日期 YYYY-MM-DD。
   * planDay 用它数今天已经新学了几个考点，重排计划时不会突破每天新学上限。
   */
  newDay?: string
  /** touchesToday 对应的本地日期 YYYY-MM-DD */
  touchDay?: string
  /** 当天作答（检索）次数，含冷做；planDay 用它限制同一考点当天最多检索几次 */
  touchesToday?: number
  /**
   * 「考试时记得」的上限：答错的那次作答不能让它上升。
   * FSRS 答错（Again）后新建的记忆，按遗忘曲线算到考试那天，可能比答错前的先验还高（0 基础先验 5%，答错后约 20%）；
   * 这时把答错前的值记成上限，probAtExam 取两者较小的。下一次答对时去掉。
   */
  examCap?: number
}

export type LearnerState = MasteryState & LearnerExtra

export type FollowUp = { kind: 'retest_today' | 'check_prereq' | 'park'; at?: string }

export interface AttemptOptions {
  /** 这道题用时的 75 分位（秒）；超过算「用时过长」。不给就用本考点自己最近的用时估 */
  slowSec?: number
  /** FSRS 参数，默认 FSRS-5 */
  w?: readonly number[]
}

/**
 * 启发式常数（不是 FSRS 参数，是产品默认值，等有了作答日志再调）。
 * 改这里不影响 FSRS 公式本身。
 */
export const LEARNER_DEFAULTS = {
  /** 没有作答记忆时考试会做的先验概率（按基础） */
  prior: { zero: 0.05, some: 0.2, reviewed: 0.4 } as Record<Base, number>,
  /** 新学一个考点（讲解 + 跟练）预计分钟数（按基础），实测后由上层写回 costMin */
  teachMin: { zero: 30, some: 20, reviewed: 12 } as Record<Base, number>,
  /** 每门课每天新学考点数上限（按基础） */
  newCap: { zero: 4, some: 6, reviewed: 8 } as Record<Base, number>,
  /** 没有用时记录时，一次检索（做一题）的预计分钟数 */
  retrievalMin: 4,
  /** 用时估算加的余量（计划谬误） */
  timeMargin: 1.25,
  /** 很有把握却答错后，多久复测（分钟） */
  retestDelayMin: 60,
  /** 从 learning 进 review 要求的连对次数 */
  promoteStreak: 3,
  /** 连对里至少一次要隔这么久（分钟） */
  spacedGapMin: 120,
  /** 当天答错几次就暂停到次日 */
  parkAfterWrong: 2,
  /** secLog 保留的条数 */
  secLogSize: 9,
  /** 现在还能想起来的概率不低于它、最近一次答对：算「记得牢」（同排程的目标保持率） */
  solidRecall: 0.9,
  /** 连对几次才算「记得牢」（进了复习轮的不看这个） */
  solidStreak: 2,
}

/** 80% 双侧区间的 z 值（标准正态 0.9 分位） */
const Z80 = 1.2815515655446004

/* ============================== 小工具 ============================== */

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi)
}

function round1(x: number): number {
  return Math.round(x * 10) / 10
}

export function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return NaN
  const a = [...xs].sort((x, y) => x - y)
  const pos = (a.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return a[lo] + (a[hi] - a[lo]) * (pos - lo)
}

export function baseOf(s: MasteryState): Base {
  return (s as LearnerState).base ?? 'some'
}

export function priorOf(s: MasteryState): number {
  const x = s as LearnerState
  return x.prior ?? LEARNER_DEFAULTS.prior[baseOf(s)]
}

/** 是否已有作答形成的 FSRS 记忆 */
export function hasMemory(s: MasteryState): boolean {
  return !!s.lastReview && s.stability > 0
}

/** 暂停到期后视为 learning；其余原样 */
export function effectivePhase(s: MasteryState, at: Date): MasteryPhase {
  if (s.phase === 'parked') {
    if (!s.cooldownUntil || parseInstant(s.cooldownUntil).getTime() <= at.getTime()) return 'learning'
  }
  return s.phase
}

/** 一次检索（做一题）预计分钟数：本考点用时中位数 × 余量；没记录用默认值 */
export function retrievalMinutes(s: MasteryState): number {
  const log = (s as LearnerState).secLog ?? []
  if (log.length < 3) return LEARNER_DEFAULTS.retrievalMin
  const med = quantile(log, 0.5) / 60
  return clamp(Math.ceil(med * LEARNER_DEFAULTS.timeMargin), 2, 20)
}

/** 新学一个考点预计分钟数：costMin × 余量 */
export function teachMinutes(s: MasteryState): number {
  const base = s.costMin > 0 ? s.costMin : LEARNER_DEFAULTS.teachMin[baseOf(s)]
  return clamp(Math.ceil(base * LEARNER_DEFAULTS.timeMargin), 5, 50)
}

/* ============================== 入口与初始化 ============================== */

export function entryFor(base: Base): 'teach_first' | 'choose' | 'pretest_first' {
  if (base === 'zero') return 'teach_first'
  if (base === 'reviewed') return 'pretest_first'
  return 'choose'
}

export function initMastery(p: { pointId: string; courseId: string; w: number; examAt: string; base: Base }): LearnerState {
  return {
    pointId: p.pointId,
    courseId: p.courseId,
    w: p.w,
    examAt: p.examAt,
    // 还没有作答：S = 0 表示没有记忆；D 先填 FSRS-5 的 D0(Good)，第一次作答时按评分重新初始化
    difficulty: initDifficulty(GOOD),
    stability: 0,
    phase: 'unseen',
    streak: 0,
    fade: 0,
    novelOk: 0,
    costMin: LEARNER_DEFAULTS.teachMin[p.base],
    base: p.base,
    prior: LEARNER_DEFAULTS.prior[p.base],
    wrongToday: 0,
    slips: 0,
    spacedOk: false,
    secLog: [],
  }
}

/* ============================== 记忆 ============================== */

/** 在 at 时刻还能想起来的概率；没有作答记忆时返回先验 */
export function retrievability(s: MasteryState, at: Date): number {
  if (!hasMemory(s)) return priorOf(s)
  return forgettingCurve(daysBetween(parseInstant(s.lastReview as string), at), s.stability)
}

/** 从现在起不再复习，考试时还记得的概率（答错留下的上限见 LearnerExtra.examCap） */
export function probAtExam(s: MasteryState): number {
  const p = retrievability(s, parseInstant(s.examAt))
  const cap = (s as LearnerState).examCap
  return cap !== undefined && Number.isFinite(cap) ? Math.min(p, cap) : p
}

/**
 * 答错不让「考试时记得」上升：算出这次作答后的值，比作答前高就把作答前的值记成上限；答对去掉上限。
 * 计算失误（方法对）也算答错：学生选的是「做错了」。
 */
function capAfter(prev: LearnerState, next: LearnerState, a: Attempt): LearnerState {
  const out: LearnerState = { ...next }
  delete out.examCap
  if (a.correct) return out
  const before = probAtExam(prev)
  const after = probAtExam(out)
  if (after > before) out.examCap = before
  return out
}

/* ============================== 给学生看的记忆状态 ============================== */

/** 还没学 / 记得牢 / 快忘了（练习页、考点列表显示用） */
export type MemoryStatus = 'unlearned' | 'solid' | 'fading'

export const MEMORY_STATUS_TEXT: Record<MemoryStatus, string> = { unlearned: '还没学', solid: '记得牢', fading: '快忘了' }

/**
 * 这个考点现在记得怎么样：
 * - 还没学：没听过讲，也没做对过（冷做没做出来、放弃的也算）；
 * - 记得牢：最近一次答对（连对 ≥ 1 或已进入复习），没有答错留下的上限，而且现在还能想起来的概率 ≥ 0.9；
 * - 快忘了：其余学过的（听完课还没练、最近答错了、隔太久没练）。
 */
export function memoryStatus(s: MasteryState, now: Date): MemoryStatus {
  const x = s as LearnerState
  const ph = effectivePhase(s, now)
  const learned = !!x.taughtAt || (hasMemory(s) && ph !== 'unseen' && ph !== 'pretested')
  if (!learned) return 'unlearned'
  // 「记得牢」要连对至少 2 次（或已经进了复习轮）：只答对 1 道题说明不了记住了
  const lastOk = hasMemory(s) && x.examCap === undefined && (s.streak >= LEARNER_DEFAULTS.solidStreak || ph === 'review')
  return lastOk && retrievability(s, now) >= LEARNER_DEFAULTS.solidRecall ? 'solid' : 'fading'
}

/**
 * 作答 → FSRS 评分。
 * 答错 = Again；计算失误且方法对 = Hard（不重置）；把握为 guess/maybe、用了提示、用时过长 = Hard；
 * 答对没见过的变体且把握为 sure = Easy；其余 Good。
 */
export function ratingFor(a: Attempt, slow: boolean): Grade {
  if (!a.correct) return a.cause === 'calc_slip' ? HARD : AGAIN
  if (a.confidence !== 'sure' || a.hints > 0 || slow) return HARD
  if (a.novel) return EASY
  return GOOD
}

function isSlow(a: Attempt, s: LearnerState, opts?: AttemptOptions): boolean {
  if (opts?.slowSec != null) return a.seconds > opts.slowSec
  const log = s.secLog ?? []
  if (log.length < 3) return false
  return a.seconds > quantile(log, 0.75)
}

function pushSec(log: number[] | undefined, sec: number): number[] {
  const next = [...(log ?? []), Math.max(0, sec)]
  return next.slice(-LEARNER_DEFAULTS.secLogSize)
}

function memOf(s: MasteryState): Memory | null {
  return hasMemory(s) ? { d: s.difficulty, s: s.stability } : null
}

/** 很有把握却答错：当天晚些复测，默认 1 小时后，不跨过当天结束（离零点太近时至少 10 分钟后） */
function retestAt(now: Date): Date {
  const want = now.getTime() + LEARNER_DEFAULTS.retestDelayMin * MINUTE_MS
  const dayEnd = startOfNextDay(now).getTime() - MINUTE_MS
  return new Date(Math.max(now.getTime() + 10 * MINUTE_MS, Math.min(want, dayEnd)))
}

/**
 * 看讲解：只记「已看过」，不动 D/S（只有作答更新记忆）。
 * 未学的考点进入 learning；之后的作答按学习轮处理（不再当预测试）。
 */
export function onTaught(s: MasteryState, now: Date): LearnerState {
  const x: LearnerState = { ...(s as LearnerState), taughtAt: now.toISOString(), lastContactAt: now.toISOString() }
  const ph = effectivePhase(s, now)
  if (ph === 'unseen' || ph === 'pretested' || ph === 'dropped') {
    x.phase = 'learning'
    x.newDay = dayKey(now)
  } else if (s.phase === 'parked' && ph === 'learning') {
    x.phase = 'learning'
    x.cooldownUntil = undefined
  }
  return x
}

/**
 * 只看了往年题的考法（练习页「看完了，开始练」）：和 onTaught 一样进入学习轮（之后的作答不当预测试），
 * 但不记 taughtAt——没听过课、也没做过题，「还没学」照旧（memoryStatus），按课程表走的 0 基础课也照旧等它那节课。
 * 已经听过课的（有 taughtAt）保留原来的 taughtAt。
 */
export function onViewed(s: MasteryState, now: Date): LearnerState {
  const x = onTaught(s, now)
  const before = (s as LearnerState).taughtAt
  if (before) x.taughtAt = before
  else delete x.taughtAt
  return x
}

/** 课堂自评没掌握。沿用次日复测与顽固点的暂停状态。 */
export function deferLessonPoint(s: MasteryState, now: Date, wrong: number): LearnerState {
  const tomorrow = startOfNextDay(now)
  const parked = wrong >= 3 || effectivePhase(s, now) === 'parked'
  return {
    ...s, phase: parked ? 'parked' : 'learning', streak: 0, spacedOk: false,
    cooldownUntil: parked ? tomorrow.toISOString() : undefined,
    lessonRetestOn: dayKey(tomorrow),
  }
}

/**
 * 一次作答。
 * - 预测试（还没讲过、没有作答记忆）：答对且有把握（sure、没用提示）→ 跳过讲解，直接进 learning 且连对记 1，
 *   之后照常走「连对 3 次且至少隔 2 小时」才进复习（PLAN 3.7 说的是跳过讲解，不是跳过学习轮）；
 *   答对但没把握 → learning（猜对连对记 0）；
 *   答错 → pretested，不扣分（不动 D/S、不计当天答错），先验降到 0 基础水平；
 *   很有把握却答错照样发当天复测（超矫正效应，复测排在讲解之后）。
 * - 学习/复习轮：按评分更新 FSRS；很有把握却答错 → 当天复测；当天答错 2 次 → 暂停到次日并检查前置；
 *   计算失误（方法对）记 Hard、另记粗心，不重置连对；猜对不计入连对（未稳）；
 *   连对 3 次且至少一次距上次接触 ≥ 2 小时 → 从 learning 进 review；复习轮答错 → 回到 learning。
 */
export function onAttempt(
  s: MasteryState,
  a: Attempt,
  now: Date,
  opts?: AttemptOptions,
): { state: LearnerState; followUps: FollowUp[] } {
  const prev = s as LearnerState
  const w = opts?.w ?? FSRS5_DEFAULT_W
  const slow = isSlow(a, prev, opts)
  const grade = ratingFor(a, slow)
  const careless = !a.correct && a.cause === 'calc_slip'
  const nowIso = now.toISOString()
  const today = dayKey(now)
  const followUps: FollowUp[] = []
  const x: LearnerState = { ...prev, secLog: pushSec(prev.secLog, a.seconds) }
  if (x.lessonRetestOn && today >= x.lessonRetestOn) delete x.lessonRetestOn
  const phaseIn = effectivePhase(prev, now)
  const lastContact = prev.lastContactAt ?? prev.lastReview
  x.touchDay = today
  x.touchesToday = (prev.touchDay === today ? prev.touchesToday ?? 0 : 0) + 1
  const gapOk = !!lastContact && now.getTime() - parseInstant(lastContact).getTime() >= LEARNER_DEFAULTS.spacedGapMin * MINUTE_MS

  // ---------- 预测试（冷做） ----------
  const cold = !hasMemory(prev) && (phaseIn === 'unseen' || phaseIn === 'pretested' || phaseIn === 'dropped')
  if (cold) {
    x.lastContactAt = nowIso
    x.newDay = today
    if (a.correct || careless) {
      const m = nextMemory(null, 0, false, grade, w)
      x.difficulty = m.d
      x.stability = m.s
      x.lastReview = nowIso
      x.spacedOk = false
      if (careless) {
        x.slips = (prev.slips ?? 0) + 1
        x.streak = 0
        x.phase = 'learning'
      } else {
        x.streak = a.confidence === 'guess' || a.hints > 0 ? 0 : 1
        const solid = a.confidence === 'sure' && a.hints === 0
        // 跳过讲解，但不跳过学习轮：一次冷做答对可能是侥幸或过度自信
        x.phase = 'learning'
        if (a.novel && solid) x.novelOk = prev.novelOk + 1
      }
    } else {
      x.phase = 'pretested'
      x.prior = Math.min(priorOf(prev), LEARNER_DEFAULTS.prior.zero)
      // 很有把握却答错：讲解之后当天再测一次（超矫正效应）；不计当天答错、不暂停
      if (a.confidence === 'sure') followUps.push({ kind: 'retest_today', at: retestAt(now).toISOString() })
    }
    return { state: capAfter(prev, x, a), followUps }
  }

  // ---------- 学习 / 复习轮：更新 FSRS ----------
  const mem = memOf(prev)
  const last = prev.lastReview ? parseInstant(prev.lastReview) : null
  const elapsed = last ? Math.max(0, daysBetween(last, now)) : 0
  const sameDay = !!last && dayKey(last) === today
  const m = nextMemory(mem, elapsed, sameDay, grade, w)
  x.difficulty = m.d
  x.stability = m.s
  x.lastReview = nowIso
  x.lastContactAt = nowIso

  let phase: MasteryPhase = phaseIn === 'unseen' || phaseIn === 'pretested' || phaseIn === 'dropped' ? 'learning' : phaseIn
  if (phase === 'learning' && prev.phase === 'parked') x.cooldownUntil = undefined

  if (careless) {
    // 计算失误不重置概念记忆：连对不清零也不加，另记粗心
    x.slips = (prev.slips ?? 0) + 1
  } else if (a.correct) {
    if (a.confidence !== 'guess' && a.hints === 0) {
      x.streak = prev.streak + 1
      x.spacedOk = (prev.spacedOk ?? false) || gapOk
    }
    if (a.novel && a.confidence === 'sure' && a.hints === 0) x.novelOk = prev.novelOk + 1
  } else {
    x.streak = 0
    x.spacedOk = false
    const wrongToday = (prev.wrongDay === today ? prev.wrongToday ?? 0 : 0) + 1
    x.wrongDay = today
    x.wrongToday = wrongToday
    if (phase === 'review') phase = 'learning'
    if (wrongToday >= LEARNER_DEFAULTS.parkAfterWrong) {
      if (phase !== 'parked') {
        const until = startOfNextDay(now)
        phase = 'parked'
        x.cooldownUntil = until.toISOString()
        followUps.push({ kind: 'park', at: until.toISOString() }, { kind: 'check_prereq', at: nowIso })
      }
    } else if (a.confidence === 'sure') {
      followUps.push({ kind: 'retest_today', at: retestAt(now).toISOString() })
    }
  }

  if (phase === 'learning' && x.streak >= LEARNER_DEFAULTS.promoteStreak && x.spacedOk) phase = 'review'
  x.phase = phase
  return { state: capAfter(prev, x, a), followUps }
}

/* ============================== 预计卷面分 ============================== */

/**
 * 预计卷面分：期望 = Σ w × 考试时记得的概率；80% 区间用伯努利方差近似
 * （各考点独立，Var = Σ w² p(1−p)，正态近似），保留 1 位小数。
 * 结果限制在 0 到卷面总分之间：传了 opts.totalScore 就用它（卷头读出的总分，可能是 150），
 * 不传就用这门课各考点 w 之和（全部做对能拿的分）。
 */
export function forecast(courseId: string, states: MasteryState[], opts: { totalScore?: number } = {}): ScoreForecast {
  let mean = 0
  let variance = 0
  let sumW = 0
  for (const s of states) {
    if (s.courseId !== courseId) continue
    const p = clamp(probAtExam(s), 0, 1)
    mean += s.w * p
    variance += s.w * s.w * p * (1 - p)
    sumW += Math.max(0, s.w)
  }
  const cap = opts.totalScore !== undefined && opts.totalScore > 0 ? opts.totalScore : sumW
  const sd = Math.sqrt(variance)
  return {
    courseId,
    low: round1(clamp(mean - Z80 * sd, 0, cap)),
    high: round1(clamp(mean + Z80 * sd, 0, cap)),
    expected: round1(clamp(mean, 0, cap)),
  }
}
