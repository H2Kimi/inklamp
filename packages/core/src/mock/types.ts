/**
 * 模拟冲刺（M2-E）的共用类型：卷子结构、组卷的输入输出、判分结果、计时、成绩单。
 * 只在 mock 命名空间里用，不进 types.ts 的公共契约。
 */
import type { AnswerSpec, ResponseType, Tier } from '../types.ts'

/** 整套 / 半套 / 快速小测 */
export type MockLength = 'full' | 'half' | 'quick'

/** 答题方式（决定考场里用什么输入框、怎么判分） */
export type ItemKind = 'choice' | 'blank' | 'calc' | 'text'

/** 卷子的一个大题 */
export interface BlueprintSection {
  /** 大题名，例「一、单项选择题」 */
  title: string
  response: ResponseType
  /** 每道题的分值（题数 = scores.length） */
  scores: number[]
}

export interface Blueprint {
  length: MockLength
  minutes: number
  totalScore: number
  sections: BlueprintSection[]
  /** 照哪套往年卷出的结构；没有往年卷时为 null（用常见结构） */
  from: { year?: string; code?: string; paperId: string; totalScore: number } | null
}

/** 组卷时一个考点的信息 */
export interface AssemblePoint {
  id: string
  name: string
  tier: Tier
  /** 每卷期望分值 */
  w: number
  responseTypes: ResponseType[]
  /** 考试时还记得的概率（没有状态时不填，按还没学算） */
  pAtExam?: number
  /** 能换数出题的母题（只有计算题用） */
  families: string[]
  /** 往年考这个考点的题：题型和分值（挑分值相近的题位，15 分的大题落到往年考 15 分大题的考点上） */
  scores?: { response: ResponseType; score: number }[]
}

export type CandidateSource = 'past' | 'exercise' | 'ai'

/** 现成的题（往年原题、资料里的习题、以前 AI 出过的题） */
export interface AssembleCandidate {
  id: string
  pointId: string
  source: CandidateSource
  response: ResponseType
  /** 做过（练习或以前的模拟卷里答过） */
  done: boolean
  /** 最近一次用在模拟卷里或作答的时间（ISO），用来排先后 */
  lastUsedAt?: string
}

export interface AssembleInput {
  blueprint: Blueprint
  points: AssemblePoint[]
  candidates: AssembleCandidate[]
  /** 最近做过的题（近几套模拟卷和最近几天练过的）：这次不出 */
  recent: ReadonlySet<string>
  seed: number
}

/** 组卷结果的一道题 */
export interface AssembledItem {
  ord: number
  /** 第几个大题（从 0 开始） */
  section: number
  /** 大题内题号（从 1 开始） */
  no: number
  score: number
  response: ResponseType
  pointId: string
  /** variant：换数题；generate：要让 AI 新出 */
  source: 'variant' | CandidateSource | 'generate'
  questionId?: string
  family?: string
  seed?: number
}

export interface AssembleResult {
  items: AssembledItem[]
  /** 要 AI 新出的题：按考点和题型合并 */
  generate: { pointId: string; response: ResponseType; count: number; score: number }[]
}

/* ============================== 判分 ============================== */

/** 判分方式：program 程序核对（verifyAnswer）；match 直接比对；rubric 按要点（AI 判或自评） */
export type GradeBy = 'program' | 'match' | 'rubric'

export interface MatchKey {
  /** 选择题的正确选项（大写字母） */
  choice?: string[]
  /** 填空题的答案（第一个是标准写法，其余是等价写法） */
  blank?: string[]
}

export interface RubricItem {
  text: string
  score: number
}

/** 一道题的参考答案和判法（交卷前不下发给浏览器） */
export interface ItemKey {
  gradeBy: GradeBy
  spec?: AnswerSpec
  match?: MatchKey
  rubric?: RubricItem[]
  /** 参考答案（Markdown + $LaTeX$） */
  reference?: string
  /** 答案从哪来：program 程序算的；ai AI 给的；teacher 题目自带的 */
  keyFrom: 'program' | 'ai' | 'teacher'
}

/** 学生的作答（考场里自动保存的就是它） */
export interface MockAnswer {
  /** 选择题选的字母 */
  choice?: string[]
  /** 填空、计算、简答写的字 */
  text?: string
  /** 矩阵按格子填 */
  cells?: string[][]
  /** 在纸上做（交卷后对照参考答案自评） */
  paper?: boolean
}

export interface RubricAward {
  text: string
  max: number
  got: number
  /** 学生原文里的证据；没给分为 null */
  evidence: string | null
  note?: string
}

/**
 * 一道题的判分结果。
 * - final：定了（程序、直接比对、没答、学生打的分、学生确认过的 AI 分）
 * - pending_ai：等 AI 判
 * - pending_self：等学生对照参考答案自评（在纸上做的、选了自己打分的、没接 AI 的）
 * - ai：AI 判了分，学生还没确认（不动掌握度）
 */
export interface ItemGrade {
  status: 'final' | 'pending_ai' | 'pending_self' | 'ai'
  score: number
  max: number
  correct: boolean
  answered: boolean
  by: 'program' | 'match' | 'ai' | 'self' | 'none'
  /** 学生改过分（AI 判的） */
  changed?: true
  reason?: string
  /** 程序读到的规范写法 */
  normalized?: string
  points?: RubricAward[]
  comment?: string
  /** AI 原来给的分（学生改分后保留） */
  aiScore?: number
}

/* ============================== 计时 ============================== */

export interface ClockPause {
  from: string
  to?: string
  /** 页面关着、很久没收到保存（自动暂停） */
  auto?: true
}

export interface ExamClock {
  limitSec: number
  /** 已经用掉的秒数（不含正在跑的这一段） */
  usedSec: number
  /** 正在计时的这一段从什么时候开始；暂停或交卷后为 null */
  runningSince: string | null
  /** 最近一次收到浏览器的保存或心跳 */
  lastSeenAt: string | null
  pauses: ClockPause[]
}

/* ============================== 成绩单 ============================== */

export interface ReportItem {
  section: number
  pointId: string
  grade: ItemGrade
}

export interface MockReport {
  score: number
  total: number
  /** 有往年卷时的及格线（按这套卷的总分 × 0.6） */
  passLine: number | null
  questions: number
  answered: number
  /** 还没定分的：等 AI、等自评、AI 判了等确认 */
  pending: { ai: number; self: number; unconfirmed: number }
  sections: { title: string; score: number; total: number; count: number }[]
  points: { pointId: string; score: number; total: number; count: number }[]
  usedSec: number
  limitSec: number
  /** 暂停：全部的次数和时长；away 是其中页面关着（自动暂停）的 */
  pauses: { count: number; sec: number; awayCount: number; awaySec: number }
  /** 最该补的考点（丢分多、分层高的在前），最多 3 个 */
  weakest: { pointId: string; lost: number; total: number }[]
}
