/**
 * 多门课程共用一条时间线。新内容按前置闭包的分值和用时取舍，复测沿用 FSRS。
 * 临近截止的任务优先，同一门连续 50 分钟后休息，睡前一小时和开考当天只做题。
 * 预估沿着「按计划做完且答对」的路径前进，不写入学生的作答记录。
 */
import type { Base, DayPlan, MasteryPhase, MasteryState, PlanAction, PlanItem } from '../types.ts'
import { examWindow, firstStepsMinutes } from './exam-eve.ts'
import { AGAIN, EASY, GOOD, type Memory, forgettingCurve, initDifficulty, initStability, intervalForRetention, nextMemory } from './fsrs.ts'
import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  addMinutes,
  atLocal,
  clockHour,
  clockOf,
  dayDiff,
  dayKey,
  daysBetween,
  parseInstant,
  startOfNextDay,
} from './clock.ts'
import {
  LEARNER_DEFAULTS,
  type LearnerState,
  baseOf,
  effectivePhase,
  entryFor,
  hasMemory,
  onAttempt,
  onTaught,
  priorOf,
  quantile,
  retrievalMinutes,
  teachMinutes,
} from './mastery.ts'

import { courseRoute, orderRoute, routeUnits, type CourseRoute, type PlanLesson, type RouteDay, type RankedUnit, type RouteUnit } from './route.ts'
export type { CourseRoute, PlanLesson } from './route.ts'

export type Horizon = 'long' | 'mid' | 'short' | 'over'

export interface PlanCourse {
  id: string
  examAt: string | null
  /** 已知生效必考点数时，考前收起新学并给速览留时间。旧调用可省略。 */
  mustCount?: number
  /** 「更重要」的加权，默认 1 */
  weight?: number
  /** 只求及格 */
  passOnly?: boolean
  /** 及格线（卷面分），默认 60。扩展字段 */
  passLine?: number
  /** 覆盖每天新学上限。扩展字段 */
  newCap?: number
  /** 课程表及真实前置。零基础整节学，已有基础按考点试学。 */
  lessons?: PlanLesson[]
  byPoint?: boolean
  /** 往年卷每卷平均分，和按资料估算的排程权重分开。 */
  paperScores?: Record<string, number>
  /**
   * 考点排序加权：pointId → 倍数（限制在 1–3，没列的按 1）。只影响先排谁，见文件头。扩展字段（M2-H 转补考）
   */
  boost?: Record<string, number>
  /**
   * 没东西可练的考点（没有往年题、习题，也不能换数出题）：不排练习、复习、先试一题，新学只排上课（讲）。
   * 扩展字段（M2 收尾）；不给时行为不变。
   */
  noPractice?: string[]
}

export interface PlanInput {
  date: string // YYYY-MM-DD
  budgetMin: number
  courses: PlanCourse[]
  states: MasteryState[]
  bedtime?: string // HH:MM；小于 06:00 视为过了零点
  /** 今天开始学习的时间 HH:MM，默认 08:00。扩展字段 */
  startTime?: string
  /** 当前时间 ISO；和 date 同一天且晚于开始时间时从现在排。扩展字段 */
  now?: string
  /**
   * 刚刚连续学的那一段（同一门课）：结束时间离开始排的时间不到一次休息（10 分钟）时，
   * 这段的分钟数计入「同一门课连续不超过 50 分钟」。扩展字段，重排时由调用方从作答记录算出。
   */
  recent?: { courseId: string; minutes: number; endAt: string }
}

type ScheduledCourse = PlanCourse & { examAt: string; undated: boolean }

function scheduleCourses(input: PlanInput): ScheduledCourse[] {
  // 未定日期的课也能今天学。遗忘模型需要参照时间，不能把这个估值当作截止日期。
  const anchor = atLocal(input.date, '12:00')
  anchor.setDate(anchor.getDate() + PLAN_DEFAULTS.longHorizonDays)
  return input.courses.map(c => ({ ...c, examAt: c.examAt ?? dayKey(anchor), undated: !c.examAt }))
}

/** 带开始时间的计划项（start 为本地 HH:MM） */
export interface TimedPlanItem extends Omit<PlanItem, 'action'> {
  action: PlanAction | 'first_steps'
  start: string
  /** 按课程表走时「上课」项是哪节课（pointId 是这节课的第一个考点，基础课为空串） */
  lessonId?: string
  /** 排程单元和所属课。非零基础试题、段复测也能定位到课。 */
  unitId?: string
  /** 长课中间休息，最后一段结束才把考点记入预估。 */
  continues?: true
  routeLessonId?: string
}

export interface DayPlanResult extends Omit<DayPlan, 'items'> {
  items: TimedPlanItem[]
  /** 每门课这天所处的尺度 */
  horizons: Record<string, Horizon>
}

/** 排程启发式常数（产品默认值，等有日志再调） */
export const PLAN_DEFAULTS = {
  startClock: '08:00',
  courseBlockMax: 50,
  breakMin: 10,
  noNewBeforeBedMin: 60,
  /** 考试当天复测最晚在开考前多少分钟结束 */
  examBufferMin: 30,
  /** learning 阶段同一考点两次检索的最小间隔（对应「至少隔 2 小时」） */
  learnGapMin: 120,
  /** H ≤ 3 天时同一考点当天两次检索的最小间隔 */
  shortGapMin: 90,
  maxRetrievalsPerDay: 3,
  longHorizonDays: 14,
  shortHorizonDays: 3,
  targetRetention: 0.9,
  dueBeforeExamDays: 2,
  midIntervalRatio: 1 / 3,
  /** H ≤ 3 天取舍时，能用来学新内容的预算比例（其余留给复测） */
  triageNewShare: 0.7,
  /** 取舍时每个新考点除讲解外还要的检索次数 */
  triageRetrievals: 2,
  defaultPassLine: 60,
  passSafety: 1.15,
  passDoneFactor: 0.1,
  finalCheckQuantile: 0.75,
  finalCheckHours: 48,
  /** 增益低于这个（期望分）就不排：四舍五入到 0.01 后是 0，属于噪声；终检不受限 */
  minGain: 0.005,
}

interface CourseCtx {
  id: string
  examAt: Date
  examEnd: Date
  newContentEnd: number
  eve: ReturnType<typeof examWindow>
  daysLeft: number
  horizon: Horizon
  weight: number
  passOnly: boolean
  passLine: number
  newCap: number
  newCount: number
  finalCheckW: number
  course: ScheduledCourse
  pending: Map<string, RouteUnit>
  ordered: RankedUnit[]
  pressure: number
  urgent: number
  /** 考点排序加权（没给为 null） */
  boost: Record<string, number> | null
}

interface Sim {
  st: LearnerState
  c: CourseCtx
  w: number
  base: Base
  mem: Memory | null
  last: Date | null
  phase: MasteryPhase
  cooldown: Date | null
  today: number
  lastTouch: Date | null
  prior: number
  rMin: number
  tMin: number
  /** 先不排：学生已放弃，或取舍时放弃；只在没有别的可排时拉回 */
  held: boolean
  finalChecked: boolean
  scheduled: boolean
  /** 答错留下的「考试时记得」上限（模拟里排过一次检索、按答对算之后去掉） */
  cap: number | undefined
  /** 按课程表走、还没上过课：不单独排，等它那节课 */
  viaLesson: boolean
  /** 排序加权（PlanCourse.boost，默认 1） */
  boost: number
  /** 没东西可练（PlanCourse.noPractice）：只排上课 */
  noPractice: boolean
}

interface Cand {
  /** 考点项的模拟状态；按课程表走的「上课」项没有（基础课没有考点） */
  sim?: Sim
  c: CourseCtx
  /** 同分时的排序键 */
  key: string
  action: TimedPlanItem['action']
  minutes: number
  gain: number
  ratio: number
  must: boolean
  isNew: boolean
  unit?: RouteUnit
  priority?: number
}

/** 长课按连续学习上限分段，中间休息占钟表时间，不扣学习分钟。 */
function withBreaks(minutes: number) {
  return minutes + Math.floor((minutes - 1) / PLAN_DEFAULTS.courseBlockMax) * PLAN_DEFAULTS.breakMin
}

function round2(x: number): number {
  return Math.round(x * 100) / 100
}

function majorityBase(states: MasteryState[]): Base {
  const n: Record<Base, number> = { zero: 0, some: 0, reviewed: 0 }
  for (const s of states) n[baseOf(s)]++
  if (states.length === 0) return 'some'
  return (Object.keys(n) as Base[]).reduce((a, b) => (n[b] > n[a] ? b : a), 'some')
}

/** 考点排序加权：限制在 1–3，没给或不是数按 1 */
function boostOf(c: CourseCtx, pointId: string): number {
  const x = c.boost?.[pointId]
  return typeof x === 'number' && Number.isFinite(x) ? Math.min(3, Math.max(1, x)) : 1
}

function horizonOf(daysLeft: number, over: boolean): Horizon {
  if (over) return 'over'
  if (daysLeft >= PLAN_DEFAULTS.longHorizonDays) return 'long'
  if (daysLeft <= PLAN_DEFAULTS.shortHorizonDays) return 'short'
  return 'mid'
}

/** 模拟状态下考试时记得的概率 */
function pExam(sim: Sim): number {
  if (!sim.mem || !sim.last) return sim.prior
  const p = forgettingCurve(Math.max(0, daysBetween(sim.last, sim.c.examAt)), sim.mem.s)
  return sim.cap !== undefined ? Math.min(p, sim.cap) : p
}

/** 新学（讲解 / 先试一题 / 讲过后的第一次跟练）在 tEnd 结束后，考试时记得的概率提升 × w */
function newGain(sim: Sim, tEnd: Date, action: PlanAction): number {
  const td = Math.max(0, daysBetween(tEnd, sim.c.examAt))
  const pGood = forgettingCurve(td, initStability(GOOD))
  let after = pGood
  if (action === 'pretest') {
    // 先试一题：会的（概率≈先验）按 Easy 初始化，不会的讲完按 Good
    after = sim.prior * forgettingCurve(td, initStability(EASY)) + (1 - sim.prior) * pGood
  }
  return sim.w * (after - sim.prior)
}

/** 检索一次的期望增益：E[ΔP] = R·P(S成功) + (1−R)·P(S失败) − P(S) */
function retrievalGain(sim: Sim, t: Date, minutes: number): number {
  const mem = sim.mem as Memory
  const last = sim.last as Date
  const elapsed = Math.max(0, daysBetween(last, t))
  const r = forgettingCurve(elapsed, mem.s)
  const sameDay = dayKey(last) === dayKey(t)
  const sSucc = nextMemory(mem, elapsed, sameDay, GOOD).s
  const sFail = nextMemory(mem, elapsed, sameDay, AGAIN).s
  const td = Math.max(0, daysBetween(addMinutes(t, minutes), sim.c.examAt))
  const p0 = pExam(sim)
  return sim.w * (r * forgettingCurve(td, sSucc) + (1 - r) * forgettingCurve(td, sFail) - p0)
}

/** H > 3 天时复习是否今天到期（目标保持率 0.9；中尺度收紧间隔；不晚于考前 2 天） */
function dueToday(sim: Sim, dayEnd: Date): boolean {
  const mem = sim.mem as Memory
  let interval = intervalForRetention(mem.s, PLAN_DEFAULTS.targetRetention)
  if (sim.c.horizon === 'mid') interval = Math.min(interval, Math.max(1, sim.c.daysLeft * PLAN_DEFAULTS.midIntervalRatio))
  let due = (sim.last as Date).getTime() + interval * DAY_MS
  const latest = sim.c.examAt.getTime() - PLAN_DEFAULTS.dueBeforeExamDays * DAY_MS
  if (due > latest) due = latest
  return due < dayEnd.getTime()
}

function newAction(sim: Sim, phase: MasteryPhase): PlanAction {
  if (sim.noPractice) return 'teach' // 没题可练：只能听讲（讲过了的在 evaluate 里不再排）
  if (phase === 'learning') return 'practice' // 讲过、还没做过题：跟练
  if (phase === 'pretested') return 'teach' // 预测试没做出来：讲
  return entryFor(sim.base) === 'pretest_first' ? 'pretest' : 'teach' // 学过一点默认先听讲
}

function newMinutes(sim: Sim, action: PlanAction): number {
  let m: number
  if (action === 'teach') m = sim.tMin
  else if (action === 'pretest') m = Math.ceil(sim.rMin + (1 - sim.prior) * sim.tMin)
  else m = Math.ceil(sim.rMin * 1.5)
  return Math.max(1, Math.min(m, PLAN_DEFAULTS.courseBlockMax))
}

function phaseAt(sim: Sim, t: Date): MasteryPhase {
  if (sim.cooldown && t.getTime() < sim.cooldown.getTime()) return 'parked'
  let ph = sim.phase
  if (ph === 'parked') ph = 'learning'
  if (ph === 'dropped') ph = sim.mem ? 'learning' : 'unseen'
  if (ph === 'unseen' && sim.mem) ph = 'learning'
  return ph
}

function scheduleDay(input: Omit<PlanInput, 'courses'> & { courses: ScheduledCourse[] }, pending: Map<string, Map<string, RouteUnit>>): DayPlanResult {
  const date = input.date
  const budget = Math.max(0, Math.floor(input.budgetMin))

  // ---------- 时间窗 ----------
  let start = atLocal(date, input.startTime ?? PLAN_DEFAULTS.startClock)
  if (input.now) {
    const now = parseInstant(input.now)
    if (dayKey(now) === date && now.getTime() > start.getTime()) start = now
  }
  let dayLimit = startOfNextDay(start)
  let newLimit = dayLimit
  if (input.bedtime) {
    let bed = atLocal(date, input.bedtime)
    if (clockHour(input.bedtime) < 6) bed = new Date(bed.getTime() + DAY_MS)
    dayLimit = bed
    newLimit = addMinutes(bed, -PLAN_DEFAULTS.noNewBeforeBedMin)
  }

  // ---------- 课程 ----------
  const byCourse = new Map<string, MasteryState[]>()
  for (const s of input.states) {
    const arr = byCourse.get(s.courseId)
    if (arr) arr.push(s)
    else byCourse.set(s.courseId, [s])
  }
  const courses = new Map<string, CourseCtx>()
  const horizons: Record<string, Horizon> = {}
  for (const c of input.courses) {
    const eve = !c.undated && c.mustCount !== undefined ? examWindow(c.examAt) : null
    const examAt = eve?.dateOnly ? new Date(eve.end - 1) : parseInstant(c.examAt)
    const daysLeft = dayDiff(date, dayKey(examAt))
    const over = (eve?.end ?? examAt.getTime()) <= start.getTime()
    const states = byCourse.get(c.id) ?? []
    const base = majorityBase(states)
    const units = pending.get(c.id) ?? new Map<string, RouteUnit>()
    const cap = c.newCap ?? LEARNER_DEFAULTS.newCap[base]
    const newPoints = new Set(states.filter(s => (s as LearnerState).newDay === date).map(s => s.pointId))
    const newCount = c.lessons && !c.byPoint ? c.lessons.filter(l => l.pointIds.some(id => newPoints.has(id))).length : newPoints.size
    const newMinutesToday = Math.min(budget, Math.max(0, (newLimit.getTime() - start.getTime()) / MINUTE_MS))
    const fullDay = Math.min(budget, Math.max(0, (newLimit.getTime() - atLocal(date, input.startTime ?? PLAN_DEFAULTS.startClock).getTime()) / MINUTE_MS))
    const teachCapacity = daysLeft > 0 ? newMinutesToday + (daysLeft - 1) * fullDay : 0
    const demandMin = units.size ? [...units.values()].reduce((n, u) => n + u.minutes, 0) :
      states.reduce((n, s) => n + (hasMemory(s) ? retrievalMinutes(s) : teachMinutes(s)), 0)
    const pressure = c.undated ? 0 : demandMin / Math.max(budget, teachCapacity, 1)
    const ctx: CourseCtx = {
      id: c.id,
      examAt,
      examEnd: eve?.dateOnly ? new Date(eve.end) : addMinutes(examAt, -PLAN_DEFAULTS.examBufferMin),
      newContentEnd: eve?.start ?? atLocal(dayKey(examAt)).getTime(),
      eve,
      daysLeft,
      horizon: horizonOf(daysLeft, over),
      weight: c.weight ?? 1,
      passOnly: !!c.passOnly,
      passLine: c.passLine ?? PLAN_DEFAULTS.defaultPassLine,
      newCap: cap, newCount,
      finalCheckW: states.length ? quantile(states.map((s) => s.w), PLAN_DEFAULTS.finalCheckQuantile) : Infinity,
      course: c, pending: units,
      ordered: orderRoute([...units.values()], c.undated ? Infinity : teachCapacity, c.undated ? Infinity : Math.max(0, daysLeft * cap - newCount)),
      pressure, urgent: !c.undated && (daysLeft <= PLAN_DEFAULTS.shortHorizonDays || pressure >= 1) ? examAt.getTime() : Infinity,
      boost: c.boost ?? null,
    }
    courses.set(c.id, ctx)
    horizons[c.id] = ctx.horizon
  }

  // ---------- 模拟状态 ----------
  const noPractice = new Map(input.courses.map((c) => [c.id, new Set(c.noPractice ?? [])]))
  const sims: Sim[] = []
  for (const s0 of input.states) {
    const c = courses.get(s0.courseId)
    if (!c || c.horizon === 'over') continue // 没有考试信息或已经考完：不排
    const st = s0 as LearnerState
    const mem = hasMemory(st) ? { d: st.difficulty, s: st.stability } : null
    const last = mem ? parseInstant(st.lastReview as string) : null
    let lastTouch: Date | null = last
    if (st.lastContactAt) {
      const lc = parseInstant(st.lastContactAt)
      if (!lastTouch || lc.getTime() > lastTouch.getTime()) lastTouch = lc
    }
    const taught = c.course.lessons?.some(l => l.status === 'done' && l.pointIds.includes(st.pointId))
    const phase0 = taught && !mem ? 'learning' : effectivePhase(st, start)
    sims.push({
      st,
      c,
      w: st.w,
      base: baseOf(st),
      mem,
      last,
      phase: phase0,
      cooldown: phase0 === 'parked' && st.cooldownUntil ? parseInstant(st.cooldownUntil) : null,
      // 今天已作答次数：优先用状态里记的；老数据没有这个字段时，至少按「上次作答在今天」算 1 次
      today: Math.max(st.touchDay === date ? st.touchesToday ?? 0 : 0, last && dayKey(last) === date ? 1 : 0),
      lastTouch: lastTouch && dayKey(lastTouch) === date ? lastTouch : null,
      prior: priorOf(st),
      rMin: retrievalMinutes(st),
      tMin: teachMinutes(st),
      held: st.phase === 'dropped',
      finalChecked: false,
      scheduled: false,
      cap: st.examCap,
      // 编入课程表的新考点等前置轮到它；课程表过期时，未编入的新考点仍能单独安排。
      viaLesson: !mem && !st.taughtAt && !taught && !!c.course.lessons?.some(l => l.pointIds.includes(st.pointId) || l.probePoint === st.pointId),
      boost: boostOf(c, st.pointId),
      noPractice: !!noPractice.get(c.id)?.has(st.pointId),
    })
  }
  const simOf = new Map(sims.map((x) => [`${x.c.id}\u0000${x.st.pointId}`, x]))

  /** 只求及格：预计分够了及格线（含余量）就大幅降权。每一步开始时重算 */
  const passFactors = (): Map<CourseCtx, number> => {
    const projected = new Map<CourseCtx, number>()
    for (const s of sims) if (s.c.passOnly) projected.set(s.c, (projected.get(s.c) ?? 0) + s.w * pExam(s))
    const f = new Map<CourseCtx, number>()
    for (const [c, p] of projected) f.set(c, p >= c.passLine * PLAN_DEFAULTS.passSafety ? PLAN_DEFAULTS.passDoneFactor : 1)
    return f
  }

  // ---------- H ≤ 3 天：先取舍 ----------
  const dropped = new Map<string, { courseId: string; pointId: string; expectedLoss: number }>()
  const keyOf = (s: Sim) => `${s.c.id}\u0000${s.st.pointId}`
  {
    const newValue = (s: Sim) => {
      const action = newAction(s, phaseAt(s, start))
      const minutes = newMinutes(s, action)
      return { minutes, value: newGain(s, addMinutes(start, minutes), action) }
    }
    const demand = new Map<CourseCtx, number>()
    for (const s of sims) {
      if (s.mem) continue
      const v = Math.max(0, newValue(s).value)
      demand.set(s.c, (demand.get(s.c) ?? 0) + (s.c.weight * v) / Math.max(1, s.c.daysLeft))
    }

    for (const c of courses.values()) {
      if (c.horizon !== 'short' || c.course.undated) continue
      const learnDays = Math.max(0, c.daysLeft) // 考试当天只做题
      // 远期课程有后面的学习日，不得预先切走近考课程仅剩的时间。
      const dueDemand = [...demand].filter(([other]) => other.examAt <= c.examAt).reduce((n, [, v]) => n + v, 0)
      const share = dueDemand > 0 ? (demand.get(c) ?? 0) / dueDemand : 0
      let capLeft = budget * learnDays * share * PLAN_DEFAULTS.triageNewShare
      const cands = sims
        .filter((s) => s.c === c && !s.mem && !s.viaLesson)
        .map((s) => {
          const { minutes, value } = newValue(s)
          const cost = minutes + PLAN_DEFAULTS.triageRetrievals * s.rMin
          return { s, value, cost, ratio: (value * c.weight * s.boost) / cost }
        })
        .sort((a, b) => b.ratio - a.ratio || a.s.st.pointId.localeCompare(b.s.st.pointId))
      let projected = 0
      for (const s of sims) if (s.c === c) projected += s.w * pExam(s)
      for (const k of cands) {
        if (k.value <= PLAN_DEFAULTS.minGain) continue // 学了也不加分，谈不上放弃
        const passEnough = c.passOnly && projected >= c.passLine * PLAN_DEFAULTS.passSafety
        if (!passEnough && k.cost <= capLeft) {
          capLeft -= k.cost
          projected += k.value
          k.s.held = false // 取舍保留下来的（包括学生之前放弃、现在放得下的）
        } else {
          k.s.held = true
          dropped.set(keyOf(k.s), { courseId: c.id, pointId: k.s.st.pointId, expectedLoss: round2(k.value) })
        }
      }
    }
  }

  // ---------- 贪心排时间线 ----------
  const items: TimedPlanItem[] = []
  let clock = start
  let used = 0
  let lastCourse: string | null = null
  let cont = 0
  if (input.recent) {
    // 刚学完的那一段没休息够：接着算连续分钟数
    const end = parseInstant(input.recent.endAt)
    const gap = start.getTime() - end.getTime()
    if (gap >= 0 && gap < PLAN_DEFAULTS.breakMin * MINUTE_MS && input.recent.minutes > 0) {
      lastCourse = input.recent.courseId
      cont = input.recent.minutes
    }
  }
  const dateEnd = startOfNextDay(atLocal(date))

  /** 评估一个考点此刻能不能排；因间隔没到而暂时不能排的，返回何时可排、今天还要留多少分钟给它 */
  const tooSoon = (s: Sim) => s.lastTouch && addMinutes(s.lastTouch, PLAN_DEFAULTS.learnGapMin)

  const evaluate = (
    sim: Sim,
    t: Date,
    remaining: number,
    factor: number,
  ): { cand?: Cand; readyAt?: Date; reserveMin?: number } => {
    const c = sim.c
    const retest = sim.st.lessonRetestOn
    if (retest && date < retest) return {}
    // 有明确段落归属的复测从课程路线发出，避免同一个考点重复占时。
    if (c.ordered.some(u => u.action === 'practice' && c.pending.has(u.id) && u.pointIds.includes(sim.st.pointId))) {
      const readyAt = tooSoon(sim)
      return readyAt && readyAt > t && sim.today < PLAN_DEFAULTS.maxRetrievalsPerDay ? { readyAt, reserveMin: sim.rMin } : {}
    }
    if (retest && !sim.scheduled && phaseAt(sim, t) !== 'parked') {
      const minutes = sim.rMin
      const end = addMinutes(t, minutes)
      if (minutes > remaining || end > dayLimit || end > c.examEnd) return {}
      const gain = sim.mem ? retrievalGain(sim, t, minutes) : newGain(sim, end, 'practice')
      return { cand: { sim, c, key: sim.st.pointId, action: 'practice', minutes, gain, ratio: gain / minutes, must: true, isNew: false } }
    }
    const phase = phaseAt(sim, t)
    // 冷做答错也要能复测。进入考前窗口后，不必先上这节新课。
    const retryPretest = phase === 'pretested' && !sim.noPractice && c.eve && t.getTime() >= c.eve.start
    if (sim.viaLesson && !retryPretest) return {}
    if (phase === 'parked') return {}
    // 没题可练：讲过（有记忆、或听过讲进了学习轮）就不再排练习和复习
    if (sim.noPractice && (sim.mem || phase === 'learning' || phase === 'review')) return {}
    let action: PlanAction
    let minutes: number
    let gain: number
    let must = false
    let isNew = false
    if (!sim.mem) {
      action = retryPretest ? 'practice' : newAction(sim, phase)
      if (c.daysLeft <= 0 && action !== 'practice') return {}
      isNew = action !== 'practice'
      // 今天已经算过一次新学的（例如上午冷做没做出来、现在讲）不再占名额
      if (isNew && c.newCount >= c.newCap && sim.st.newDay !== date) return {}
      minutes = newMinutes(sim, action)
      const tEnd = addMinutes(t, minutes)
      if (tEnd > (isNew ? newLimit : dayLimit) || tEnd > c.examEnd || (isNew && tEnd.getTime() > c.newContentEnd)) return {}
      gain = newGain(sim, tEnd, action)
    } else {
      action = phase === 'review' ? 'review' : 'practice'
      const learning = action === 'practice'
      const maxToday = learning || c.horizon === 'short' ? PLAN_DEFAULTS.maxRetrievalsPerDay : 1
      if (sim.today >= maxToday) return {}
      const gap = learning ? PLAN_DEFAULTS.learnGapMin : PLAN_DEFAULTS.shortGapMin
      if (sim.lastTouch && t.getTime() - sim.lastTouch.getTime() < gap * MINUTE_MS) {
        return { readyAt: addMinutes(sim.lastTouch, gap), reserveMin: sim.rMin * (maxToday - sim.today) }
      }
      if (!learning && c.horizon !== 'short' && !dueToday(sim, dateEnd)) return {}
      minutes = sim.rMin
      const tEnd = addMinutes(t, minutes)
      if (tEnd > dayLimit || tEnd > c.examEnd) return {}
      gain = retrievalGain(sim, t, minutes)
      must =
        !sim.finalChecked &&
        sim.w >= c.finalCheckW &&
        c.examAt.getTime() - t.getTime() <= PLAN_DEFAULTS.finalCheckHours * HOUR_MS &&
        (sim.last as Date).getTime() < c.examAt.getTime() - PLAN_DEFAULTS.finalCheckHours * HOUR_MS
    }
    if (minutes > remaining) return {}
    if (gain <= PLAN_DEFAULTS.minGain && !must) return {}
    return { cand: { sim, c, key: sim.st.pointId, action, minutes, gain, ratio: ((1 + c.pressure) * gain * c.weight * factor * sim.boost) / minutes, must, isNew } }
  }

  /** 只有前置都已排上的单元才能占时间。前一项塞不进今天时，可以选较短的独立分支。 */
  function evaluateRoute(c: CourseCtx, t: Date, remaining: number, factor: number): Cand | undefined {
    for (const u of c.ordered) {
      if (!c.pending.has(u.id) || u.prereqs.some(id => c.pending.has(id))) continue
      const ss = u.pointIds.flatMap(id => simOf.get(`${c.id}\u0000${id}`) ?? [])
      if (ss.some(s => phaseAt(s, t) === 'parked' || (s.st.lessonRetestOn && date < s.st.lessonRetestOn))) continue
      const isNew = u.action !== 'practice'
      if (!isNew && ss.some(s => s.today >= PLAN_DEFAULTS.maxRetrievalsPerDay || (tooSoon(s)?.getTime() ?? 0) > t.getTime())) continue
      if (isNew && (c.daysLeft <= 0 || (factor < 1 && u.priority < 2))) continue
      if (isNew && c.newCount >= c.newCap && !ss.some(s => s.st.newDay === date)) continue
      const minutes = u.minutes
      const end = addMinutes(t, withBreaks(minutes))
      if (minutes > remaining || end > c.examEnd || end > (isNew ? newLimit : dayLimit)) continue
      if (isNew && end.getTime() > c.newContentEnd) continue
      const gain = ss.reduce((n, s) => n + Math.max(0, s.mem ? retrievalGain(s, t, minutes) : newGain(s, end, u.action)), 0)
      return {
        c, unit: u, key: u.id, minutes, gain, isNew, action: u.action, must: !isNew,
        priority: u.priority, ratio: Math.max(u.density, PLAN_DEFAULTS.minGain / minutes) * c.weight * factor * (1 + c.pressure),
      }
    }
  }

  const order = (a: Cand, b: Cand) => a.c.urgent - b.c.urgent || Number(b.must) - Number(a.must) ||
    Number(b.priority === 2) - Number(a.priority === 2) || b.ratio - a.ratio || a.key.localeCompare(b.key)

  const skimmed = new Set<string>()
  for (let guard = 0; guard < 2000; guard++) {
    const remaining = budget - used
    if (remaining <= 0 || clock >= dayLimit) break
    const main: Cand[] = []
    const pulled: Cand[] = []
    let readyAt: Date | null = null
    let reserve = 0
    let upcoming = Infinity
    let urgentReserve = 0
    let urgentReady: Date | undefined
    const factors = passFactors()
    for (const sim of sims) {
      const factor = factors.get(sim.c) ?? 1
      // 只求及格且已够及格线的课：放弃的不再拉回（宁可早点休息）
      if (sim.held && factor < 1) continue
      const r = evaluate(sim, clock, remaining, factor)
      if (r.cand) (sim.held ? pulled : main).push(r.cand)
      else if (r.readyAt) {
        if (!readyAt || r.readyAt < readyAt) readyAt = r.readyAt
        if (!sim.held && r.reserveMin && r.readyAt < dayLimit && addMinutes(r.readyAt, sim.rMin) <= sim.c.examEnd) {
          reserve += r.reserveMin
          if (sim.c.urgent !== Infinity && sim.c.urgent <= upcoming) {
            if (sim.c.urgent < upcoming) { urgentReserve = 0; urgentReady = undefined }
            upcoming = sim.c.urgent
            urgentReserve += sim.rMin
            if (!urgentReady || r.readyAt < urgentReady) urgentReady = r.readyAt
          }
        }
      }
    }
    // 每门课程提名一个前置已经满足的单元。
    for (const c of courses.values()) {
      if (c.eve && c.course.mustCount && !skimmed.has(c.id)) {
        if (clock.getTime() < c.eve.start) {
          if (c.eve.start < dayLimit.getTime() && (!readyAt || c.eve.start < readyAt.getTime())) readyAt = new Date(c.eve.start)
        } else {
          const available = Math.floor((Math.min(dayLimit.getTime(), c.examEnd.getTime()) - clock.getTime()) / MINUTE_MS)
          const minutes = Math.min(firstStepsMinutes(c.course.mustCount), 15, remaining, available)
          if (minutes > 0) main.push({ c, key: 'first_steps', action: 'first_steps', minutes, gain: 0, ratio: 0, must: false, isNew: false })
        }
      }
      if (!c.pending.size) continue
      const k = evaluateRoute(c, clock, remaining, factors.get(c) ?? 1)
      if (k) main.push(k)
    }
    // 先排没放弃的；排不了再按增益把放弃的拉回，但要给没放弃的考点今天稍后的检索留够时间
    const eligible = [...main, ...pulled.filter(k => remaining - k.minutes >= reserve)]
      .filter(k => k.c.urgent <= upcoming || (remaining - k.minutes >= urgentReserve &&
        (!urgentReady || addMinutes(clock, k.minutes) <= urgentReady)))
    const deadline = Math.min(...eligible.map(k => k.c.urgent))
    const due = eligible.filter(k => k.c.urgent === deadline)
    const preferred = due.filter(k => !k.sim?.held)
    const pool = preferred.length ? preferred : due
    if (pool.length === 0) {
      if (readyAt && readyAt < dayLimit) {
        clock = readyAt // 等到能再检索（中间是休息）
        lastCourse = null
        cont = 0
        continue
      }
      break
    }
    pool.sort(order)
    const pick = pool.find((k) => !(lastCourse === k.c.id && cont + k.minutes > PLAN_DEFAULTS.courseBlockMax))
    if (!pick) {
      // 只剩同一门课且已连续学满：插一段休息
      clock = addMinutes(clock, PLAN_DEFAULTS.breakMin)
      lastCourse = null
      cont = 0
      continue
    }
    const pc = pick.c
    const begin = clock
    const end = addMinutes(begin, withBreaks(pick.minutes))
    used += pick.minutes
    clock = end
    cont = lastCourse === pc.id ? cont + pick.minutes : pick.minutes
    lastCourse = pc.id

    if (pick.action === 'first_steps') {
      skimmed.add(pc.id)
      items.push({ courseId: pc.id, pointId: '', action: pick.action, minutes: pick.minutes, gain: 0, start: clockOf(begin) })
      continue
    }

    if (pick.unit) {
      const u = pick.unit
      pc.pending.delete(u.id)
      let partStart = begin
      for (let left = u.minutes; left > 0;) {
        const minutes = Math.min(left, PLAN_DEFAULTS.courseBlockMax)
        left -= minutes
        items.push({
          courseId: pc.id, pointId: u.pointIds[0] ?? '', action: u.action, minutes, gain: left ? 0 : round2(pick.gain),
          start: clockOf(partStart), unitId: u.id, routeLessonId: u.lessonId, ...(u.wholeLesson ? { lessonId: u.lessonId } : {}),
          ...(left ? { continues: true as const } : {}),
        })
        if (u.minutes > PLAN_DEFAULTS.courseBlockMax) cont = minutes
        partStart = addMinutes(partStart, minutes + PLAN_DEFAULTS.breakMin)
      }
      let alreadyCounted = false
      for (const id of u.pointIds) {
        const x = simOf.get(`${pc.id}\u0000${id}`)
        if (!x) continue
        alreadyCounted ||= x.st.newDay === date
        if (u.action === 'teach' && (x.mem || x.st.taughtAt)) continue
        const next = expected(x.st, u.action, end)
        x.mem = { d: next.difficulty, s: next.stability }
        x.last = end
        x.lastTouch = end
        x.today++
        x.phase = next.phase
        x.scheduled = true
        x.viaLesson = false
        x.held = false
        x.cap = undefined
      }
      if (pick.isNew && !alreadyCounted) pc.newCount++
      continue
    }

    const sim = pick.sim as Sim
    items.push({
      courseId: pc.id,
      pointId: sim.st.pointId,
      action: pick.action,
      minutes: pick.minutes,
      gain: round2(pick.gain),
      start: clockOf(begin),
    })

    // 按「答对」的期望路径更新模拟状态
    if (!sim.mem) {
      sim.mem = { d: initDifficulty(GOOD), s: initStability(GOOD) }
      if (pick.isNew && sim.st.newDay !== date) sim.c.newCount++
    } else {
      const last = sim.last as Date
      const elapsed = Math.max(0, daysBetween(last, begin))
      sim.mem = nextMemory(sim.mem, elapsed, dayKey(last) === dayKey(begin), GOOD)
      if (pick.must) sim.finalChecked = true
    }
    sim.cap = undefined
    sim.last = end
    sim.lastTouch = end
    sim.today++
    sim.phase = sim.phase === 'review' ? 'review' : 'learning'
    sim.scheduled = true
    if (sim.held) {
      sim.held = false
      dropped.delete(keyOf(sim))
    }
  }

  // ---------- 放弃清单 ----------
  for (const sim of sims) {
    if (!sim.held || sim.scheduled || sim.viaLesson || dropped.has(keyOf(sim))) continue
    // 学生之前放弃、今天也没拉回的：照样列出，写明预计少几分
    let loss: number
    if (!sim.mem) {
      const action = newAction(sim, phaseAt(sim, start))
      loss = newGain(sim, addMinutes(start, newMinutes(sim, action)), action)
    } else {
      loss = retrievalGain(sim, start, sim.rMin)
    }
    dropped.set(keyOf(sim), { courseId: sim.c.id, pointId: sim.st.pointId, expectedLoss: round2(Math.max(0, loss)) })
  }
  const droppedList = [...dropped.values()].sort(
    (a, b) => b.expectedLoss - a.expectedLoss || a.courseId.localeCompare(b.courseId) || a.pointId.localeCompare(b.pointId),
  )

  return { date, budgetMin: budget, items, dropped: droppedList, horizons }
}

/* ============================== 到考试前每天的安排（预估） ============================== */

export interface OutlookDay {
  /** YYYY-MM-DD */
  date: string
  minutes: number
  courses: {
    courseId: string
    /** 按课程表上的课（按顺序） */
    lessonIds: string[]
    /** 不按课程表时单独新学的考点数 */
    newPoints: number
    pretests: number
    /** 练习、复习的次数 */
    retrievals: number
  }[]
}

/** 照计划做完、做对之后的状态（和排程的期望路径一样：讲完按 Good 开始记忆，检索按答对） */
function expected(s: LearnerState, action: PlanAction, end: Date): LearnerState {
  if (action === 'teach' || action === 'pretest' || action === 'prereq' || !hasMemory(s)) {
    const t = onTaught(s, end)
    const out: LearnerState = { ...t, difficulty: initDifficulty(GOOD), stability: initStability(GOOD), lastReview: end.toISOString(), phase: 'learning', streak: 1 }
    delete out.examCap
    if (action === 'practice' || action === 'review') delete out.lessonRetestOn
    return out
  }
  return onAttempt(
    s,
    { id: 'outlook', pointId: s.pointId, questionId: 'outlook', at: end.toISOString(), correct: true, confidence: 'sure', hints: 0, seconds: 0, novel: false, grader: 'exact' },
    end,
  ).state
}

/**
 * 到考试前每天的安排（预估，计划页折叠的那一块）：第一天按 input 排（和今天的计划一样），之后假设每一项都照计划做完、做对，
 * 把状态推到第二天再排，直到所有课都考完或排满 maxDays 天。只说明大致节奏（哪天上哪几节课、做几次题），学生实际进度会让它变。
 */
export function studySchedule(input: PlanInput, maxDays = 60) {
  let states = input.states.map(s => ({ ...(s as LearnerState) }))
  const courses = scheduleCourses(input)
  const units = new Map(courses.map(c => [c.id, routeUnits(c, states.filter(s => s.courseId === c.id))]))
  const pending = new Map([...units].map(([id, us]) => [id, new Map(us.map(u => [u.id, u]))]))
  const lastExam = courses.reduce((last, c) => {
    const k = c.undated ? input.date : dayKey(parseInstant(c.examAt))
    return k > last ? k : last
  }, '')
  const out: OutlookDay[] = []
  const timeline: RouteDay[] = []
  let today: DayPlanResult | undefined
  let date = input.date
  for (let d = 0; d === 0 || (d < maxDays && date <= lastExam); d++) {
    const first = d === 0
    const plan = scheduleDay({
      ...input, date, states, courses: first ? courses : courses.filter(c => !c.undated),
      now: first ? input.now : undefined, recent: first ? input.recent : undefined,
    }, pending)
    today ??= plan
    // 逐日预估和课程表只列上课、作答。速览在当天的任务里单列，不计做题次数和掌握度。
    const learningItems = plan.items.filter((it): it is TimedPlanItem & { action: PlanAction } => it.action !== 'first_steps')
    timeline.push({ date, items: learningItems })
    const byKey = new Map(states.map((s) => [`${s.courseId}\u0000${s.pointId}`, s]))
    const per = new Map<string, OutlookDay['courses'][number]>()
    let prev = -1
    let offset = 0
    for (const it of learningItems) {
      // 过了零点的项（就寝时间在零点以后）算在次日的时刻上
      const m = Number(it.start.slice(0, 2)) * 60 + Number(it.start.slice(3))
      if (m < prev) offset += 1440
      prev = m
      const end = addMinutes(atLocal(date, it.start), offset + it.minutes)
      const row = per.get(it.courseId) ?? { courseId: it.courseId, lessonIds: [], newPoints: 0, pretests: 0, retrievals: 0 }
      per.set(it.courseId, row)
      const course = courses.find((c) => c.id === it.courseId)
      const pids: string[] = []
      if (it.lessonId) {
        if (!row.lessonIds.includes(it.lessonId)) row.lessonIds.push(it.lessonId)
        const l = course?.lessons?.find(x => x.id === it.lessonId)
        if (l && !it.continues) pids.push(...l.pointIds)
      } else {
        if (it.action === 'practice' || it.action === 'review') row.retrievals++
        else {
          row.newPoints++
          if (it.action === 'pretest') row.pretests++
        }
        pids.push(it.pointId)
      }
      for (const pid of pids) {
        const k = `${it.courseId}\u0000${pid}`
        const s = byKey.get(k)
        if (!s) continue
        // 课里的考点：只有还没学过的才按「讲完」推；学过的不动
        if (it.lessonId && (hasMemory(s) || s.taughtAt)) continue
        byKey.set(k, expected(s, it.lessonId ? 'teach' : it.action, end))
      }
    }
    states = [...byKey.values()]
    if (d < maxDays && date <= lastExam) out.push({ date, minutes: learningItems.reduce((a, x) => a + x.minutes, 0), courses: [...per.values()] })
    date = dayKey(startOfNextDay(atLocal(date, '12:00')))
  }
  const first = today!
  const routes = new Map<string, CourseRoute>()
  for (const c of courses) {
    if (!c.lessons) continue
    const ss = input.states.filter(s => s.courseId === c.id)
    const now = input.now && dayKey(parseInstant(input.now)) === input.date ? parseInstant(input.now) : atLocal(input.date)
    const examDate = c.undated ? null : dayKey(parseInstant(c.examAt))
    const time = classroomTime(c.examAt, now, input.budgetMin, input.startTime, input.bedtime ?? '00:00')
    const route = courseRoute(c, ss, units.get(c.id)!, timeline, input.date, examDate, time)
    routes.set(c.id, route)
    if (!examDate || first.horizons[c.id] === 'over' || date <= examDate) continue
    const remaining = pending.get(c.id)!
    const selected = new Set(units.get(c.id)!.filter(u => !remaining.has(u.id)).flatMap(u => u.pointIds))
    const held = new Set([...remaining.values()].filter(u => u.action !== 'practice').flatMap(u => u.pointIds))
    for (const s of ss) {
      if (!held.has(s.pointId) || selected.has(s.pointId) || hasMemory(s) || (s as LearnerState).taughtAt) continue
      const after = forgettingCurve(Math.max(0, daysBetween(now, parseInstant(c.examAt))), initStability(GOOD))
      first.dropped.push({ courseId: c.id, pointId: s.pointId, expectedLoss: round2(Math.max(0, s.w * (after - priorOf(s)))) })
    }
  }
  first.dropped.sort((a, b) => b.expectedLoss - a.expectedLoss || a.courseId.localeCompare(b.courseId) || a.pointId.localeCompare(b.pointId))
  return { today: first, days: out, routes }
}

export function planDay(input: PlanInput): DayPlanResult {
  return input.courses.some(c => c.lessons) ? studySchedule(input).today : scheduleDay({ ...input, courses: scheduleCourses(input) }, new Map())
}

export function planOutlook(input: PlanInput, maxDays = 60): OutlookDay[] {
  return studySchedule(input, maxDays).days
}


/** 按排程的本地作息计算考前还装得下多少分钟，首日和考试日分别截到当前时间和开考前。 */
export function classroomTime(examAt: string, now: Date, budgetMin: number, startTime = PLAN_DEFAULTS.startClock, bedtime = '23:00') {
  const exam = parseInstant(examAt)
  const today = dayKey(now)
  const days = Math.max(0, dayDiff(today, dayKey(exam)))
  const end = addMinutes(exam, -PLAN_DEFAULTS.examBufferMin).getTime()
  const window = (date: string, from: number, until: number) => {
    const begin = atLocal(date, startTime).getTime()
    const bed = atLocal(date, bedtime)
    if (clockHour(bedtime) < 6) bed.setDate(bed.getDate() + 1)
    return Math.min(budgetMin, Math.max(0, Math.floor((Math.min(until, bed.getTime()) - Math.max(from, begin)) / MINUTE_MS)))
  }
  const first = window(today, now.getTime(), end)
  const between = Math.max(0, days - 1) * window(today, 0, Infinity)
  const last = days ? window(dayKey(exam), 0, end) : 0
  return { days, availableMin: first + between + last }
}
