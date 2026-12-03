/**
 * 公共课包的文件格式。
 *
 * 一个公共课包就是一个课程包（.cpack，zip），公开层的文件照旧（manifest、papers、questions、points、syllabus、
 * lesson_plans，见 ../pack.ts），另外多一个 public-course.json，放课程包格式装不下的东西：
 *   - 章节和每个知识点的分层（必考 / 重点 / 了解，按常见考法估计）、一句话说明；
 *   - 每道题的「答案和思路」（导入后存进 meta，没有 Key 也能看着自评）；
 *   - 简答、论述和答案不是一个值的计算题的参考答案和评分要点（导入后存进 qgen_keys，模拟冲刺判分用，不再花钱配答案）；
 *   - 每道题怎么核对的（程序核对的带上核对用的数据，测试里重算一遍）；
 *   - 两套模拟卷是哪两套。
 * 包里的题都是练习题（导入后按资料习题存，不算往年卷），课程的依据记为 materials（「没有往年卷」）。
 * 普通课程包的预览和导入遇到这个文件会提示从公共课入口导入。
 */
import { z } from 'zod'

export const PUBLIC_COURSE_FILE = 'public-course.json'
/** 存进解答和评分要点的来源。 */
export const PUBLIC_SOURCE = 'public-course'

/** public-course.json 解压后的上限（包是项目自己的，这只是防坏文件） */
export const PUBLIC_FILE_MAX_BYTES = 8 * 1024 * 1024

const Id = z.string().min(1).max(128).regex(/^[\w:#.\-]+$/)
const Text = (max: number) => z.string().max(max)

export const PublicTierSchema = z.enum(['must', 'key', 'low'])
export type PublicTier = z.infer<typeof PublicTierSchema>

const RubricItemSchema = z.object({ text: z.string().trim().min(1).max(200), score: z.number().positive().max(100) })

/** 一道题是怎么核对的 */
export const CheckSchema = z.discriminatedUnion('by', [
  /** 母题生成：答案由程序算（换数题同一套代码），测试里按 family + seed 重算 */
  z.object({ by: z.literal('family'), family: Text(64), seed: z.number().int().min(1).max(2 ** 31 - 1) }),
  /** 模型出题，代码按 check 里的矩阵自己算一遍（core mock.runCheck），对上才收 */
  z.object({
    by: z.literal('matrix'),
    kind: Text(20),
    A: z.array(z.array(z.union([z.string().max(40), z.number()])).max(6)).max(6),
    B: z.array(z.array(z.union([z.string().max(40), z.number()])).max(6)).max(6).optional(),
    claim: Text(400),
    vote: z.literal(true).optional(),
  }),
  /** 模型出题，代码按表达式数值核对（求导、积分、极限、算式），对上才收 */
  z.object({
    by: z.literal('numeric'),
    kind: z.enum(['derivative', 'antiderivative', 'definite', 'limit', 'value']),
    f: Text(300),
    a: Text(60).optional(),
    b: Text(60).optional(),
    at: Text(60).optional(),
    to: Text(60).optional(),
    order: z.number().int().min(1).max(12).optional(),
    claim: Text(300),
    /** 另一次独立作答也对得上（没有时是投票：三份里两份一致） */
    vote: z.literal(true).optional(),
  }),
  /** 模型起草，另一次独立作答的答案和它一致（选择题、能比的数值、或模型判一致） */
  /** also：怎么比的（exact 选择题字母、numeric 数值、judge 模型判断写法不同的是不是同一个结果、facts 史实逐条核对）；
   *  vote：头两份答案对不上，第三份独立作答和出题人一致（三份里两份一致） */
  z.object({ by: z.literal('cross'), also: z.enum(['facts', 'numeric', 'judge', 'exact']).optional(), vote: z.literal(true).optional() }),
  /** 简答、论述：另一次核对逐条查史实 / 要点，没有错才收 */
  z.object({ by: z.literal('review') }),
  /** 人工编写、逐题核对 */
  z.object({ by: z.literal('manual') }),
])
export type PublicCheck = z.infer<typeof CheckSchema>

export const PublicKeySchema = z.object({
  answer: Text(4000),
  reference: Text(8000).optional(),
  rubric: z.array(RubricItemSchema).min(1).max(8).optional(),
})
export type PublicKey = z.infer<typeof PublicKeySchema>

export const PublicCourseFileSchema = z.object({
  format: z.literal(1),
  /** 包的 id：文件名同名（linear-algebra.cpack ↔ linear-algebra） */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/),
  version: z.number().int().min(1).max(1000),
  name: z.string().trim().min(1).max(60),
  /** 一句话简介（列表里显示） */
  intro: Text(200),
  /** 「按常见考法估计，以你们的教材和老师为准」之类的说明 */
  note: Text(200),
  chapters: z.array(z.object({ title: z.string().trim().min(1).max(60), pointIds: z.array(Id).min(1).max(60) })).min(1).max(40),
  points: z.record(Id, z.object({ tier: PublicTierSchema, description: Text(300) })),
  /** 题目 id → 答案和思路（Markdown + $LaTeX$） */
  solutions: z.record(Id, Text(8000)),
  /** 题目 id → 参考答案和评分要点（判分要按要点的题） */
  keys: z.record(Id, PublicKeySchema),
  /** 题目 id → 怎么核对的 */
  checks: z.record(Id, CheckSchema),
  /** 两套模拟卷的试卷 id（模拟冲刺照最后一套的结构出卷） */
  mockPaperIds: z.array(Id).min(1).max(4),
})
export type PublicCourseFile = z.infer<typeof PublicCourseFileSchema>

/** 与分段计划逐条对应。拿不准的稿留给人工复核，上课只使用通过的稿。 */
export const SCRIPT_FILE = 'lesson-scripts.json'
const ScriptBody = z.string().trim().min(1).max(3000)
export const ScriptTextSchema = z.object({ conclusion: ScriptBody, example: ScriptBody, misconception: ScriptBody })
export const ScriptFileSchema = z.strictObject({
  format: z.literal(1), courseId: Id, reviewer: z.literal('gpt-6.2-astra'), auditVersion: Id,
  segments: z.array(ScriptTextSchema.extend({
    lessonId: Id, segmentKey: Id, target: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.enum(['ok', 'uncertain']),
    program: z.object({ family: z.string().min(1).max(64), seed: z.number().int().positive().max(2147483647), digest: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  })).min(1).max(2000),
})
export type ScriptFile = z.infer<typeof ScriptFileSchema>
