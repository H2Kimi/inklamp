/**
 * 请求体校验（zod）。错误信息用中文。
 */
import { z } from 'zod'
import { extract, mock } from '@exam/core'
import { ApiError } from './errors.ts'

const zhError = z.locales.zhCN().localeError

export function parseOr400<T>(schema: z.ZodType<T>, data: unknown, what = '请求参数'): T {
  const r = schema.safeParse(data, { error: zhError })
  if (r.success) return r.data
  const msg = r.error.issues
    .slice(0, 5)
    .map((i) => (i.path.length ? `${i.path.join('.')}：${i.message}` : i.message))
    .join('；')
  throw new ApiError(400, `${what}不对：${msg}`)
}

export const Id = z.string().min(1).max(128)

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/

/** 考试时间：YYYY-MM-DD（按 09:00 算）或 ISO 时间 */
export const ExamAt = z
  .string()
  .trim()
  .refine((s) => (DATE_ONLY.test(s) || DATE_TIME.test(s)) && !Number.isNaN(new Date(DATE_ONLY.test(s) ? `${s}T00:00` : s).getTime()), {
    message: '考试时间要写成 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM',
  })

export const BaseSchema = z.enum(['zero', 'some', 'reviewed'])
/** 资料类型：和 core 的 extract.sourceRoleSchema 同一份（M2-D 加了 exercises、textbook；课程包、拍照上传都认） */
export const RoleSchema = extract.sourceRoleSchema

export const CourseCreate = z.object({
  name: z.string().trim().min(1).max(100),
  examAt: ExamAt.nullable().optional(),
  base: BaseSchema.default('zero'),
  passOnly: z.boolean().optional(),
  weight: z.number().min(0.1).max(10).optional(),
})

export const CoursePatch = z
  .object({
    name: z.string().trim().min(1).max(100),
    examAt: ExamAt.nullable(),
    base: BaseSchema,
    passOnly: z.boolean(),
    weight: z.number().min(0.1).max(10),
  })
  .partial()

export const SourcePatch = z.object({ role: RoleSchema })

export const AnalyzeBody = z.object({
  reextract: z.boolean().optional(),
  firstMergeSamples: z.union([z.literal(1), z.literal(3), z.literal(5)]).optional(),
  firstMergeStudy: z.boolean().optional(),
  unanimousConcepts: z.boolean().optional(),
  firstMergeFine: z.boolean().optional(),
}).default({})

const TierSchema = z.enum(['must', 'key', 'low', 'none'])

export const OverrideSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('rename'), pointId: Id, name: z.string().trim().min(1).max(60) }),
  z.object({ op: z.literal('merge'), from: z.array(Id).min(1).max(100), into: Id }),
  z.object({ op: z.literal('move_question'), questionId: Id, toPointId: Id }),
  z.object({ op: z.literal('set_tier'), pointId: Id, tier: TierSchema }),
  z.object({ op: z.literal('exclude'), pointId: Id }),
])

export const OverrideBody = z.union([OverrideSchema, z.object({ overrides: z.array(OverrideSchema).min(1).max(200) })])

export const AttemptBody = z.object({
  questionId: Id,
  pointId: Id.optional(),
  correct: z.boolean(),
  confidence: z.enum(['sure', 'maybe', 'guess']),
  hints: z.number().int().min(0).max(20).default(0),
  seconds: z.number().min(0).max(24 * 3600),
  novel: z.boolean().default(false),
  cause: z.enum(['concept_confusion', 'misunderstanding', 'memory_gap', 'transfer_fail', 'calc_slip', 'step_missing', 'method_wrong']).optional(),
  grader: z.enum(['exact', 'cas', 'llm', 'self']).default('self'),
  at: z.string().datetime({ offset: true }).optional(),
  /** 学生写的答案（错题本里显示「我的答案」），最多 2000 字 */
  input: z.string().max(2000, '答案最多 2000 字').optional(),
})

export const MistakesQuery = z.object({
  courseId: Id.optional(),
  status: z.enum(['pending', 'stuck', 'fixed', 'all']).default('all'),
})

const RationalStr = z.union([z.string().trim().min(1).max(200), z.number().finite()]).transform((x) => String(x))

export const AnswerSpecSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('scalar'), value: RationalStr }),
  z.object({ type: z.literal('matrix'), rows: z.array(z.array(RationalStr).min(1).max(20)).min(1).max(20) }),
  z.object({ type: z.literal('vector_set'), vectors: z.array(z.array(RationalStr).min(1).max(20)).min(1).max(20) }),
  z.object({ type: z.literal('choice'), keys: z.array(z.string().trim().min(1).max(10)).min(1).max(26) }),
  z.object({ type: z.literal('text'), value: z.string().max(5000) }),
  z.object({
    type: z.literal('independent_set'),
    vectors: z.array(z.array(RationalStr).min(1).max(20)).min(1).max(20),
    value: z.string().max(5000).optional(),
  }),
])

export const VerifyBody = z.union([
  z.object({ spec: AnswerSpecSchema, input: z.string().max(20000) }),
  z.object({
    mode: z.literal('independent_set'),
    vectors: z.array(z.array(RationalStr).min(1).max(20)).min(1).max(20),
    input: z.string().max(20000),
  }),
])

const HHMM = /^([01]?\d|2[0-4]):[0-5]\d$/

export const PlanQuery = z.object({
  date: z.string().regex(DATE_ONLY, '日期要写成 YYYY-MM-DD').optional(),
  budgetMin: z.coerce.number().int().min(0).max(1440).default(180),
  bedtime: z.string().regex(HHMM, '时间要写成 HH:MM').optional(),
  startTime: z.string().regex(HHMM, '时间要写成 HH:MM').optional(),
  courseId: Id.optional(),
})

export const PackImportFields = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  examAt: ExamAt.optional(),
  base: BaseSchema.default('zero'),
})

/* ============================== 课程包内容 ============================== */

const Str = (max: number) => z.string().max(max)
const PackId = z.string().min(1).max(128).regex(/^[\w:#.\-]+$/, '只能含字母、数字和 _ : # . -')

const ResponseTypeSchema = z.enum([
  'choice_single', 'choice_multi', 'true_false', 'blank', 'short_text', 'essay', 'math_steps', 'proof', 'code', 'structure',
  'table', 'translation',
])
export const PackGeneratedSchema = z.object({
  v: z.literal(1),
  source: z.literal('ai'),
  id: z.string().regex(/^gen:[0-9a-f]{16}$/),
  pointId: PackId,
  response: ResponseTypeSchema,
  score: z.number().positive().max(1000),
  stem: z.string().min(6).max(2000),
  answer: z.string().min(1).max(1500),
  solution: Str(1500),
  options: z.array(Str(400)).max(6).optional(),
  alternatives: z.array(Str(120)).max(5).optional(),
  reference: Str(4000).optional(),
  rubric: z.array(z.object({ text: z.string().min(1).max(200), score: z.number().nonnegative().max(1000) })).max(6).optional(),
  verifiedKind: z.enum(mock.CHECK_KINDS).optional(),
})

const StimulusSchema = z.enum(['none', 'case', 'legal_case', 'clinical_case', 'source_text', 'data_table', 'figure', 'audio'])
const GradingStrategySchema = z.enum([
  'exact', 'numeric', 'symbolic', 'case_split', 'test_cases', 'sql_result', 'structure_match', 'trace', 'rubric_points',
  'step_rubric', 'band', 'self',
])

export const HeaderSchema = z.object({
  school: Str(200).optional(),
  term: Str(200).optional(),
  title: Str(300).optional(),
  form: Str(100).optional(),
  minutes: z.number().min(0).max(10000).optional(),
  totalScore: z.number().min(0).max(10000).optional(),
  paperCode: Str(50).optional(),
})

export const PackPaperSchema = z.object({
  id: PackId,
  sourceId: PackId,
  year: Str(50).optional(),
  code: Str(50).optional(),
  /** exercises：资料里的习题（M2-D；没有年份和分值，不计入考频） */
  kind: z.enum(['final', 'makeup', 'midterm', 'mock', 'unknown', 'exercises']),
  header: HeaderSchema,
  scoreCheck: z.object({ expected: z.number().nullable(), actual: z.number(), ok: z.boolean() }),
})

const RubricPointSchema = z.object({
  text: Str(2000),
  weight: z.number().min(0).max(1000),
  required: z.boolean().optional(),
  keywords: z.array(Str(200)).max(50).optional(),
})

const AnswerSchema = z.object({
  content: Str(50000),
  spec: AnswerSpecSchema.optional(),
  source: z.enum(['teacher', 'textbook', 'code_verified', 'ai_consensus', 'ai_single', 'none']),
  confidence: z.number().min(0).max(1),
})

interface PackQuestionShape {
  id: string
  paperId: string
  section: string
  no: number
  score: number
  displayType: string
  stimulus: z.infer<typeof StimulusSchema>
  response: z.infer<typeof ResponseTypeSchema>
  stem: string
  options?: string[]
  parts?: PackQuestionShape[]
  answer?: z.infer<typeof AnswerSchema>
  grading: { strategy: z.infer<typeof GradingStrategySchema>; points?: z.infer<typeof RubricPointSchema>[] }
  familyId?: string
  templateFp?: string
  srcBlockIds: string[]
}

export const PackQuestionSchema: z.ZodType<PackQuestionShape> = z.lazy(() =>
  z.object({
    id: PackId,
    paperId: PackId,
    section: Str(300),
    no: z.number().int().min(0).max(10000),
    score: z.number().min(0).max(10000),
    displayType: Str(100),
    stimulus: StimulusSchema,
    response: ResponseTypeSchema,
    stem: Str(50000),
    options: z.array(Str(5000)).max(26).optional(),
    parts: z.array(PackQuestionSchema).max(50).optional(),
    answer: AnswerSchema.optional(),
    grading: z.object({ strategy: GradingStrategySchema, points: z.array(RubricPointSchema).max(100).optional() }),
    familyId: Str(128).optional(),
    templateFp: Str(128).optional(),
    srcBlockIds: z.array(Str(300)).max(1000).default([]),
    unreviewed: z.literal(true).optional(),
  }),
)

export const PackPointSchema = z.object({
  id: PackId,
  name: z.string().trim().min(1).max(100),
  aliases: z.array(Str(100)).max(100).default([]),
  tier: TierSchema,
  stats: z.object({
    papersHit: z.number().min(0),
    papersTotal: z.number().min(0),
    totalScore: z.number().min(0),
    avgScorePerPaper: z.number().min(0),
    responseTypes: z.array(ResponseTypeSchema).max(20),
  }),
  questionIds: z.array(PackId).max(10000),
  slideRefs: z.array(z.object({ sourceId: PackId, page: z.number().int().min(1) })).max(1000).default([]),
  outlineFlag: z.enum(['must', 'exclude']).optional(),
  origin: z.enum(['model', 'student', 'pack']),
  /** M2-D：按资料分析时的说明、资料出处（含划重点的说法）、是不是资料里来的点；排程权重由代码现算，不进包 */
  description: Str(400).optional(),
  materialRefs: z.array(z.object({
    sourceId: PackId,
    page: z.number().int().min(0).max(100000),
    role: z.enum(['outline', 'slides', 'notes', 'exercises', 'textbook']),
    developedChars: z.number().int().min(0).max(1_000_000).optional(),
    signal: z.enum(['must', 'exclude', 'emphasis', 'low']).optional(),
  })).max(300).optional(),
  fromMaterials: z.literal(true).optional(),
})

export const PackSourceSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{64}$/, '原件指纹应为 sha256'),
  kind: Str(30),
  role: RoleSchema.optional(),
  size: z.number().int().min(0),
  pages: z.number().int().min(0),
})

export const PackManifestSchema = z.object({
  formatVersion: z.literal(1),
  course: z.object({
    name: z.string().trim().min(1).max(100),
    school: Str(200).optional(),
    code: Str(100).optional(),
    textbook: Str(300).optional(),
  }),
  years: z.array(Str(50)).max(100),
  contributors: z.array(Str(100)).max(100),
  license: Str(100),
  createdAt: Str(50),
  promptVersions: z.record(z.string().max(100), z.string().max(100)),
  includesOriginals: z.boolean(),
  basis: z.enum(['papers', 'materials']).optional(),
})

/* ============================== 课程包：课程表、分段计划、B 站片段（M1-B 公开层） ============================== */

/** 课 id：代码生成的 les_ + 12 位十六进制；包里只认字母、数字、_ 和 -（会进 URL 路径） */
const PackLessonId = z.string().regex(/^[\w-]{1,64}$/, '课的编号只能含字母、数字、_ 和 -')
const ShortText = (max: number) => z.string().trim().min(1).max(max)
const Keywords = z.array(z.string().trim().min(1).max(30)).max(12)

export const PackLessonSchema = z.object({
  id: PackLessonId,
  no: z.number().int().min(1).max(300),
  title: ShortText(60),
  kind: z.enum(['basic', 'exam']),
  pointIds: z.array(PackId).max(30),
  prereqs: z.array(PackLessonId).max(30),
  goal: Str(200),
  keywords: Keywords,
})

/** syllabus.json：课程表 + 排课时生效考点的指纹（导入时指纹对得上才用） */
export const PackSyllabusSchema = z.object({
  version: z.literal(1),
  pointsHash: z.string().regex(/^[0-9a-f]{16,64}$/, '考点指纹格式不对'),
  chapters: z
    .array(z.object({ title: ShortText(60), lessons: z.array(PackLessonSchema).min(1).max(100) }))
    .min(1)
    .max(60),
})

export const PackSegmentSchema = z.object({
  key: z.string().regex(/^[\w-]{1,32}$/, '段的编号只能含字母、数字、_ 和 -'),
  title: ShortText(80),
  goal: Str(200),
  kind: z.enum(['concept', 'steps', 'memorize']),
  keywords: Keywords,
  pointIds: z.array(PackId).max(30),
  /** 母题导入时由代码重新判断，包里的只做格式检查 */
  family: z.string().max(64).nullable().optional(),
})

/** lesson_plans.jsonl：每行一节课的分段计划 */
export const PackLessonPlanSchema = z.object({
  version: z.literal(1),
  lessonId: PackLessonId,
  segments: z.array(PackSegmentSchema).min(1).max(8),
})

const BVID = /^BV1[1-9A-HJ-NP-Za-km-z]{9}$/
const Sec = z.number().int().min(0).max(86400)

/** clips.jsonl：每行一个片段的位置、标题、命中词和理由（不含隐藏、观看、字幕摘录） */
export const PackClipSchema = z
  .object({
    lessonId: PackLessonId,
    segmentKey: z.string().regex(/^[\w-]{1,32}$/, '段的编号只能含字母、数字、_ 和 -'),
    segmentTitle: Str(80),
    rank: z.number().int().min(1).max(20),
    bvid: z.string().regex(BVID, '视频编号应为 BV1 加 9 位'),
    page: z.number().int().min(1).max(9999),
    cid: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
    startSec: Sec.nullable(),
    endSec: Sec.nullable(),
    precision: z.enum(['subtitle', 'chapter', 'page']),
    title: Str(200),
    upName: Str(100),
    upMid: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
    partTitle: Str(200).nullable(),
    pageCount: z.number().int().min(1).max(9999),
    durationSec: z.number().int().min(0).max(172800).nullable(),
    hits: z.array(z.string().max(40)).max(10),
    reason: Str(200),
  })
  .refine((c) => c.startSec === null || c.endSec === null || c.endSec >= c.startSec, { message: '结束时间早于开始时间', path: ['endSec'] })
  .refine((c) => c.precision === 'page' || c.startSec !== null, { message: '定位到时间的片段要有开始时间', path: ['startSec'] })
