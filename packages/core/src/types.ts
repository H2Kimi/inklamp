/**
 * 全项目共用的数据类型（模块之间的契约）。
 * 规则：已有字段不要改名、不要删；需要新字段就加可选字段，并在 docs/ARCH.md 的「契约变更」里记一笔。
 * 只用可擦除的 TS 语法（Node 24 直接运行 .ts）：不要 enum / namespace / 参数属性。
 */

/* ============================== 资料与文档 IR ============================== */

/** 资料在课程里的角色 */
export type SourceRole = 'past_paper' | 'outline' | 'slides' | 'notes' | 'exercises' | 'textbook'

export type AnalysisBasis = 'papers' | 'materials'

export type SourceKind = 'docx' | 'pptx' | 'pdf' | 'txt' | 'md' | 'image' | 'legacy_office' | 'unsupported'

export type BlockKind = 'heading' | 'paragraph' | 'formula' | 'table' | 'image' | 'list_item' | 'notes'

/** 文档里的一块内容。text 用 Markdown，公式写成 $...$（行内）或 $$...$$（独立） */
export interface Block {
  id: string // `${sourceId}:${page}:${order}`
  kind: BlockKind
  page: number // 从 1 开始；docx 没有分页时按段落估算或全为 1
  order: number // 在该页内的顺序
  text: string
  latex?: string // kind = 'formula' 时的 LaTeX（不带 $）
  from: 'text' | 'omml' | 'vision' | 'notes'
  confidence?: number // 0–1，视觉识别时填
}

export interface SourcePage {
  page: number
  text: string // 该页全文（Markdown + $LaTeX$）
  charCount: number
  /** 文字层看起来是乱码（私用区字符多、数学字体符号丢失等） */
  garbled: boolean
  /** 文字太少或乱码，需要送视觉模型 */
  needsVision: boolean
  /** PDF 文字层上的数学排版不可靠，建议识别。 */
  mathHeavy?: boolean
}

export interface VisionMatrixCell {
  matrix: number
  row: number
  column: number
  first: string | null
  second: string | null
}

export interface VisionDifference {
  /** 第一次转写中的 UTF-16 区间。 */
  start: number
  end: number
  kind: 'text' | 'formula' | 'matrix' | 'unreadable'
  alternative?: string
  cells?: VisionMatrixCell[]
}

export interface VisionPageState {
  hasImage: boolean
  recognized: boolean
  compared: boolean
  confirmed: boolean
  revision: number
  differences: VisionDifference[]
  /** 有学生改稿时，差异区间仍相对于这份底稿。 */
  baseText?: string
}

/** 往年卷卷头能读出来的信息（全部可选） */
export interface ExamHeader {
  school?: string
  term?: string
  title?: string
  form?: string // 例：闭卷笔试
  minutes?: number
  totalScore?: number
  paperCode?: string // 例：1-B
}

export interface SourceDoc {
  id: string // 原件 sha256（hex）
  fileName: string
  kind: SourceKind
  role?: SourceRole
  pages: SourcePage[]
  blocks: Block[]
  header?: ExamHeader
  warnings: string[] // 例：「MathType 公式无法解析，建议导出 PDF」
}

/* ============================== 题目 ============================== */

export type Stimulus = 'none' | 'case' | 'legal_case' | 'clinical_case' | 'source_text' | 'data_table' | 'figure' | 'audio'

export type ResponseType =
  | 'choice_single'
  | 'choice_multi'
  | 'true_false'
  | 'blank'
  | 'short_text'
  | 'essay'
  | 'math_steps'
  | 'proof'
  | 'code'
  | 'structure'
  | 'table'
  | 'translation'

export type GradingStrategy =
  | 'exact'
  | 'numeric'
  | 'symbolic'
  | 'case_split'
  | 'test_cases'
  | 'sql_result'
  | 'structure_match'
  | 'trace'
  | 'rubric_points'
  | 'step_rubric'
  | 'band'
  | 'self'

export type AnswerSource = 'teacher' | 'textbook' | 'code_verified' | 'ai_consensus' | 'ai_single' | 'none'

/** 有理数用字符串 "p/q" 或整数 "p"，避免浮点误差 */
export type Rational = string

/** 可以被代码核算的答案 */
export type AnswerSpec =
  | { type: 'scalar'; value: Rational }
  | { type: 'matrix'; rows: Rational[][] }
  | { type: 'vector_set'; vectors: Rational[][] } // 例：基础解系
  | { type: 'choice'; keys: string[] } // 例：["A"] 或 ["A","C"]
  | { type: 'text'; value: string }
  /**
   * 极大无关组 + 用它表示其余向量（2026-12 新增）。vectors 是题目里的向量 α1…αn；
   * 任意一组正确的极大无关组配上正确的表示式都算对。value 是一种标准写法（展示用，可省）
   */
  | { type: 'independent_set'; vectors: Rational[][]; value?: string }

export interface RubricPoint {
  text: string
  weight: number
  required?: boolean
  keywords?: string[]
}

export interface Answer {
  content: string // Markdown + LaTeX，给人看
  spec?: AnswerSpec // 给代码核算
  source: AnswerSource
  confidence: number // 0–1
}

export interface Question {
  id: string // 内容哈希：规范化题干后的 sha256 前 16 位
  paperId: string
  section: string // 原卷大题名，例「三、计算题」
  no: number // 大题内的题号，从 1 开始
  score: number
  displayType: string // 原卷题型名，只用来展示
  stimulus: Stimulus
  response: ResponseType
  stem: string // Markdown + $LaTeX$
  options?: string[] // 选择题选项（不含 A./B. 前缀）
  parts?: Question[] // 小问
  answer?: Answer
  grading: { strategy: GradingStrategy; points?: RubricPoint[] }
  familyId?: string // 母题
  templateFp?: string // 题型模板指纹：数字换占位符后的哈希
  srcBlockIds: string[]
  /** 题目来自尚未核对的视觉识别页。 */
  unreviewed?: true
}

export interface Paper {
  id: string
  sourceId: string
  year?: string // 例：2024-2025
  code?: string // 例：1-B
  kind: 'final' | 'makeup' | 'midterm' | 'mock' | 'unknown'
  header: ExamHeader
  questions: Question[]
  /** 各题分值之和是否等于卷面总分 */
  scoreCheck: { expected: number | null; actual: number; ok: boolean }
  /** 同一套入库逻辑也用于资料习题，习题不计入卷面统计。 */
  sourceRole?: 'exercises'
}

/* ============================== 考点与知识点 ============================== */

export type Tier = 'must' | 'key' | 'low' | 'none'

export interface ExamPointStats {
  papersHit: number // 出现在几套卷里
  papersTotal: number
  totalScore: number // 往年合计分值
  avgScorePerPaper: number // 每套卷平均分值（总分 ÷ 卷数）
  responseTypes: ResponseType[]
}

export interface MaterialRef {
  sourceId: string
  page: number
  role: Exclude<SourceRole, 'past_paper'>
  /** 这一页分给该知识点的正文长度估计，只有展开说明的内容才计。 */
  developedChars?: number
  /**
   * 资料里的说法：must 老师写了必考、大题；exclude 不考；emphasis 重点（课件标了重点、划重点写重点 / 选择填空）；
   * low 划重点写了了解、不单独出题（2026-12 M2 收尾新增）
   */
  signal?: 'must' | 'exclude' | 'emphasis' | 'low'
}

export interface ExamPoint {
  id: string // 稳定 ID：首次生成时由名字哈希，之后改名不变
  name: string
  aliases: string[]
  tier: Tier
  stats: ExamPointStats
  questionIds: string[]
  slideRefs: { sourceId: string; page: number }[]
  /** 划重点里的说法，优先于考频 */
  outlineFlag?: 'must' | 'exclude'
  origin: 'model' | 'student' | 'pack'
  description?: string
  materialRefs?: MaterialRef[]
  /** 仅按资料估计时使用的排程权重，单位不是分。 */
  priorityWeight?: number
  /** 首次由资料生成，可在切换依据时保留 id 和学习记录。 */
  fromMaterials?: true
}

/** 学生对分析结果的修正（覆盖层，重跑分析不会冲掉） */
export type Override =
  | { op: 'rename'; pointId: string; name: string }
  | { op: 'merge'; from: string[]; into: string }
  | { op: 'move_question'; questionId: string; toPointId: string }
  | { op: 'set_tier'; pointId: string; tier: Tier }
  | { op: 'exclude'; pointId: string }

/* ============================== 学习者模型 ============================== */

export type Base = 'zero' | 'some' | 'reviewed' // 0 基础 / 学过一点 / 复习过

export type Confidence = 'sure' | 'maybe' | 'guess'

export type ErrorCause =
  | 'concept_confusion'
  | 'misunderstanding'
  | 'memory_gap'
  | 'transfer_fail'
  | 'calc_slip'
  | 'step_missing'
  | 'method_wrong'

export interface Attempt {
  id: string
  pointId: string
  questionId: string
  at: string // ISO 时间
  correct: boolean
  confidence: Confidence
  /** 学生没选把握，confidence 是程序补的默认值（课堂检查题、模型判的课堂题）。掌握度照常按 confidence 算，界面不显示把握 */
  confidenceDefault?: true
  hints: number
  seconds: number
  /** 这道题（或这个变体）学生以前没见过 */
  novel: boolean
  cause?: ErrorCause
  grader: 'exact' | 'cas' | 'llm' | 'self'
}

export type MasteryPhase = 'unseen' | 'pretested' | 'learning' | 'review' | 'parked' | 'dropped'

/** 每个考点一份 */
export interface MasteryState {
  pointId: string
  courseId: string
  w: number // 期望分值（每套卷平均分值，样本少时向均值收缩）
  examAt: string // 考试时间 ISO
  difficulty: number // FSRS D，1–10
  stability: number // FSRS S，天
  lastReview?: string
  phase: MasteryPhase
  streak: number
  fade: 0 | 1 | 2 | 3 | 4 // 样例撤除等级
  novelOk: number
  costMin: number // 实测再升一级需要的分钟数
  cooldownUntil?: string
}

export type PlanAction = 'pretest' | 'teach' | 'practice' | 'review' | 'interleave' | 'prereq' | 'mock'

export interface PlanItem {
  courseId: string
  pointId: string
  action: PlanAction
  minutes: number
  gain: number // 预计增加的期望分
}

export interface DayPlan {
  date: string // YYYY-MM-DD
  budgetMin: number
  items: PlanItem[]
  dropped: { courseId: string; pointId: string; expectedLoss: number }[]
}

/** 预计卷面分区间 */
export interface ScoreForecast {
  courseId: string
  low: number
  high: number
  expected: number
}

/* ============================== 模型调用 ============================== */

export interface LlmUsage {
  promptTokens: number
  completionTokens: number
  cachedPromptTokens?: number
  model: string
}

export interface LlmJsonRequest<T> {
  step: string // 例：extract_paper；进入缓存键
  promptVersion: string // 提示词版本；改提示词就改版本，缓存自动失效
  system: string
  user: string | LlmContentPart[]
  /** 校验模型输出，失败时抛出带原因的 Error；客户端会带着原因重试 */
  validate: (raw: unknown) => T
  model?: string
  temperature?: number
  maxTokens?: number
}

export type LlmContentPart = { type: 'text'; text: string } | { type: 'image'; mime: string; base64: string }

export interface LlmJsonResult<T> {
  data: T
  usage: LlmUsage
  cached: boolean
  costYuan: number
}

export interface LlmClient {
  chatJson<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResult<T>>
}

/* ============================== 课程包 ============================== */

export interface PackManifest {
  formatVersion: 1
  course: { name: string; school?: string; code?: string; textbook?: string }
  years: string[]
  contributors: string[]
  license: string
  createdAt: string
  promptVersions: Record<string, string>
  includesOriginals: boolean
  /** 分析依据（2026-12 M2 收尾新增；旧包没有，导入时按有没有往年卷判断） */
  basis?: AnalysisBasis
}
