/**
 * 接口响应类型。共用的领域类型直接从 packages/core/src/types.ts 引（只引类型，不进打包产物），
 * 这里只写后端在它们之上包出来的形状（见 server/README.md）。
 */
import type {
  AnswerSpec, Attempt, Base, Block, Confidence, DayPlan, ErrorCause, ExamHeader, ExamPoint, MasteryPhase, MasteryState,
  Override, PackManifest, Paper, Question, ResponseType, ScoreForecast, SourceKind, SourcePage, SourceRole, VisionPageState,
} from '../../../packages/core/src/types.ts'
import type { TimedPlanItem } from '../../../packages/core/src/learner/plan.ts'

export type PlanItem = Pick<TimedPlanItem, 'courseId' | 'pointId' | 'action' | 'minutes' | 'gain'>
export type PlanAction = PlanItem['action']

export type {
  AnswerSpec, Attempt, Base, Block, Confidence, DayPlan, ErrorCause, ExamHeader, ExamPoint, ExamPointStats, MasteryPhase,
  MasteryState, Override, PackManifest, Paper, Question, Rational, ResponseType, ScoreForecast, SourceKind,
  SourcePage, SourceRole, Tier,
} from '../../../packages/core/src/types.ts'

/* ============================== 系统 ============================== */

export interface Health {
  ok: boolean
  schemaVersion: number
  llm: { configured: boolean; model: string; budgetYuan: number }
  soffice: boolean
  web: boolean
}

export interface LlmUsageSummary {
  calls: number
  cachedCalls: number
  failedCalls: number
  /** 真实请求的 tokens（不含缓存命中） */
  promptTokens: number
  completionTokens: number
  costYuan: number
  bySteps: { step: string; calls: number; costYuan: number }[]
}

/* ============================== 课程 ============================== */

export interface ExamInfo {
  form: string
  minutes: number | null
  totalScore: number
  school?: string
  /** 每项是从卷头读出来的（true）还是默认值 */
  inferred: { form: boolean; minutes: boolean; totalScore: boolean }
}

export interface Course {
  id: string
  name: string
  /** 'YYYY-MM-DD' 或 'YYYY-MM-DDTHH:MM'；null = 还不知道 */
  examAt: string | null
  base: Base
  passOnly: boolean
  weight: number
  origin: 'local' | 'pack'
  pack?: PackManifest
  createdAt: string
  updatedAt: string
  /** 排程实际用的考试时间（examAt 为空时按建课后两周） */
  examAtEffective: string
  /** 日期未定的补考只用估计日期排计划。 */
  makeup?: { examAt: string | null; known: boolean; finalExamAt: string | null } | null
  examInfo: ExamInfo
  counts: { sources: number; papers: number; questions: number; points: number; generated?: number }
  /** 正在跑的分析任务 */
  activeJobId: string | null
}

export interface CourseCreate {
  name: string
  examAt?: string | null
  base?: Base
  passOnly?: boolean
  weight?: number
}

export type CoursePatch = Partial<{ name: string; examAt: string | null; base: Base; passOnly: boolean; weight: number }>

/* ============================== 资料 ============================== */

export interface Source {
  /** 原件 sha256 */
  id: string
  courseId: string
  fileName: string
  kind: SourceKind
  role?: SourceRole
  size: number
  header?: ExamHeader
  warnings: string[]
  converted: boolean
  pageCount: number
  charCount: number
  /** 仍需视觉识别的页数。 */
  visionPages: number
  visionRecognized?: number
  visionDirty?: true
  visionTextOnly?: true
  createdAt: string
  /** 上传时：同一课程里已有同样内容的文件 */
  duplicate?: boolean
}

export interface UploadResult {
  sources: Source[]
  errors: { fileName: string; error: string }[]
}

export type SourcePageView = SourcePage & { blocks: Block[]; vision?: VisionPageState }

export interface SourceDetail {
  source: Source
  pages: SourcePageView[]
}

/* ============================== 分析任务 ============================== */

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled'
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export const JOB_TERMINAL: readonly JobStatus[] = ['done', 'failed', 'canceled']

export interface JobStep {
  /** extract:<sourceId> | merge | stats */
  key: string
  label: string
  status: StepStatus
  result?: unknown
  error?: string
  /** 失败原因是花费到上限（M2 合并后补，前端给「调高上限」） */
  budget?: true
  runs: number
  startedAt?: string
  finishedAt?: string
}

export interface Job {
  id: string
  courseId: string
  kind: 'analyze' | 'vision'
  status: JobStatus
  error?: string
  /** 失败原因是花费到上限 */
  budget?: true
  options: { reextract?: boolean; vision?: { sourceId: string; double: boolean } }
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  progress: { done: number; total: number }
  steps: JobStep[]
}

/** SSE 事件 data（snapshot 事件的 data 就是 Job） */
export interface JobStepEvent {
  jobId: string
  key: string
  label: string
  status: StepStatus
  index: number
  total: number
  result?: unknown
  error?: string
  budget?: true
}
export interface JobLogEvent {
  jobId: string
  level: 'info' | 'warn'
  message: string
}
export interface JobStatusEvent {
  jobId: string
  status: JobStatus
  error?: string
  budget?: true
}

/* ============================== 考点 ============================== */

/** 题目出处（同一道题出现在几套卷里就有几条） */
export interface QuestionRef {
  id: string
  paperId: string
  year?: string
  code?: string
  section: string
  no: number
  score: number
  response: ResponseType
  displayType: string
  stem: string
  options?: string[]
  unreviewed?: true
}

export type PointView = ExamPoint & { questions: QuestionRef[] }

export interface PointsPayload {
  papersTotal: number
  questionsTotal: number
  unassignedQuestions: number
  /** 「70% 的分集中在这 8 个考点」 */
  coverage: { share: number; points: number; pointIds: string[]; totalScore: number }
  examInfo: ExamInfo
  /** 修正条数 */
  overrides: number
  /** 按分层（must → key → low → none）再按每卷平均分值排序 */
  points: PointView[]
}

export interface OverrideRow {
  seq: number
  op: Override
  createdAt: string
}

/* ============================== 试卷与题目 ============================== */

export type PaperSummary = Omit<Paper, 'questions'> & { questionCount: number; sections: string[] }

export type QuestionRow = Question & {
  year: string | null
  code: string | null
  pointId: string | null
  pointName: string | null
  /** 这道题在几套卷里出现过 */
  occurrences: number
}

/* ============================== 学习 ============================== */

/**
 * 掌握度状态：MasteryState 加 learner 的扩展字段（定义在 packages/core/src/learner/mastery.ts 的 LearnerExtra，
 * 没进 types.ts；这里只列前端可能用到的，全部可选）。
 */
export type LearnerState = MasteryState & {
  base?: Base
  prior?: number
  lastContactAt?: string
  taughtAt?: string
  spacedOk?: boolean
  wrongDay?: string
  wrongToday?: number
  slips?: number
  secLog?: number[]
  newDay?: string
  touchDay?: string
  touchesToday?: number
}

export type Entry = 'teach_first' | 'choose' | 'pretest_first'

export interface AttemptInput {
  /** 往年题 id，或变式题 id（"variant:<family>:<seed>"） */
  questionId: string
  /** 可省：按题目归属补上；变式题必须给 */
  pointId?: string
  correct: boolean
  confidence: Confidence
  seconds: number
  hints?: number
  novel?: boolean
  cause?: ErrorCause
  /** 默认 self */
  grader?: Attempt['grader']
  /** 离线作答补交时用，不能晚于现在 */
  at?: string
  /** 学生写的答案，≤ 2000 字（M1A 4.3） */
  input?: string
}

export interface FollowUp {
  kind: 'retest_today' | 'check_prereq' | 'park'
  at?: string
}

export interface AttemptResult {
  attempt: Attempt & { input?: string }
  state: LearnerState
  followUps: FollowUp[]
  forecast: ScoreForecast
}

export interface MasteryPayload {
  entry: Entry
  states: (LearnerState & { effectivePhase: MasteryPhase })[]
}

export interface ForecastPayload {
  examAt: string
  forecast: ScoreForecast
  points: { pointId: string; name: string; w: number; pAtExam: number; phase: MasteryPhase }[]
}

/** 这门课这天所处的尺度 */
export type Horizon = 'long' | 'mid' | 'short' | 'over'

export interface PlanQuery {
  /** YYYY-MM-DD，默认今天 */
  date?: string
  /** 默认 180 */
  budgetMin?: number
  /** HH:MM */
  bedtime?: string
  /** HH:MM */
  startTime?: string
  /** 只排这一门 */
  courseId?: string
}

export type PlanItemView = PlanItem & { start: string; courseName: string; pointName: string }
export interface DroppedView {
  courseId: string
  pointId: string
  expectedLoss: number
  courseName: string
  pointName: string
}
export type DayPlanView = Omit<DayPlan, 'items' | 'dropped'> & {
  items: PlanItemView[]
  dropped: DroppedView[]
  horizons: Record<string, Horizon>
}

/* ---------- 某个考点的练习数据（M1A 4.1） ---------- */

/** 同一道题只列一次（出处取年份最新的一套），年份新的在前 */
export interface PracticeQuestion extends QuestionRef {
  /** 往年题一般没有 */
  answer?: Question['answer']
  /** 这道题在几套卷里出现过 */
  occurrences: number
  attempts: { total: number; wrong: number; lastAt?: string; lastCorrect?: boolean }
}

export interface PracticePayload {
  point: Pick<ExamPoint, 'id' | 'name' | 'aliases' | 'tier' | 'stats'>
  entry: Entry
  state: (LearnerState & { effectivePhase: MasteryPhase; pAtExam: number }) | null
  questions: PracticeQuestion[]
  /** 能给这个考点出换数题的母题，可为空 */
  variants: { family: string; label: string }[]
}

/** 考点被学生合并掉时，练习接口 404 的 ApiError.data 里带 mergedInto（现在的考点 id），可以跳过去 */
export interface MergedPointError {
  error: string
  mergedInto?: string
}

/* ---------- 错题本（M1A 4.2） ---------- */

export type MistakeStatus = 'pending' | 'stuck' | 'fixed'

export interface MistakeAttempt {
  at: string
  correct: boolean
  confidence: Confidence
  /** 学生没选过把握（课堂检查题、课堂上判错的题），confidence 是后端补的默认值：界面不显示把握 */
  confidenceDefault?: true
  cause?: ErrorCause
  input?: string
  grader: Attempt['grader']
}

export interface MistakeItem {
  questionId: string
  courseId: string
  courseName: string
  pointId: string
  pointName: string
  stem: string
  options?: string[]
  year?: string
  code?: string
  score?: number
  variant?: { family: string; seed: number }
  status: MistakeStatus
  wrongCount: number
  lastAt: string
  lastCause?: ErrorCause
  /** 新的在前 */
  attempts: MistakeAttempt[]
}

export interface MistakesPayload {
  /** 按最近一次作答从新到旧 */
  items: MistakeItem[]
  /** 不受 status 过滤影响 */
  counts: Record<MistakeStatus, number>
}

/* ============================== 答案核算与变式 ============================== */

export interface VerifyResult {
  ok: boolean
  normalized: string
  reason?: string
}

export interface VariantFamily {
  id: string
  label: string
}

export interface VariantQuestion {
  family: string
  seed: number
  stem: string
  answer: AnswerSpec
  params: Record<string, string | number>
}

/* ============================== 课程包 ============================== */

export interface PackCounts {
  generated?: number
  papers: number
  questions: number
  /** 包里基础层的考点条数（修正之前） */
  points: number
  /** 按包里的修正重放之后的考点数，和导入后考点页一致；旧后端没有这个字段 */
  effectivePoints?: number
  overrides: number
}

export interface PackInspect {
  manifest: PackManifest
  counts: PackCounts
}

export interface PackImportFields {
  name?: string
  examAt?: string
  base?: Base
}

export interface PackImportResult {
  course: Course
  counts: PackCounts
}
