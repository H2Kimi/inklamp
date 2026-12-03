/**
 * AI 出题服务（M2-E）：出新题、给往年原题配参考答案、按评分要点判分。都走 JSON 调用（记进 llm_calls，走本地缓存），
 * 出的题和配的答案存下来，下次同一考点、同一道题直接复用，不再花钱。
 *
 * - 出题：能程序核对的计算题、填空题核对后才收；其余标「AI 出题」。每道题顺带存一份「答案和思路」到 meta 表
 *   （solutions.ts 的格式），练习页、错题本的「看答案和思路」直接读，不再让模型写一遍。
 * - 判分：只给 AI 判过的分，不动掌握度（掌握度等学生确认，见 mock/grading.ts）。
 */
import { extract, llm, mock, tutor } from '@exam/core'
import type { ExamPoint, ResponseType } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { effectiveView } from '../analysis.ts'
import { currentModelSettings } from '../model-key.ts'
import type { Course } from '../repo.ts'
import { jsonLlm, slideSnippets, withModel } from '../lessons/common.ts'
import { GRADE_SYSTEM, KEY_SYSTEM, QGEN_SYSTEM, buildGenUser, buildGradeUser, buildKeyUser, cleanStudentText, responseText } from './prompts.ts'
import { getKey, insertGen, listGen, upsertKey } from './store.ts'
import { type GenKey, type GenQuestion, type GradeOutput, makeGenValidator, makeGradeValidator, makeKeyValidator, stemKey } from './validate.ts'

const PROMPT_VERSIONS = extract.PROMPT_VERSIONS

export const QGEN_STEP = 'mock_question'
export const KEY_STEP = 'mock_key'
export const GRADE_STEP = 'mock_grade'

/** 一次最多给几道题配答案 */
export const KEY_BATCH = 6

/* ============================== 报价 ============================== */

/** 现在的单价（按服务商和型号；还没接上 AI 时按 DeepSeek 默认型号估） */
export function currentPrice(ctx: AppContext): (input: number) => llm.ModelPrice {
  const m = currentModelSettings(ctx)
  if (m) return (input) => llm.modelPrice(m.provider, m.model, input)
  const p = llm.DEFAULT_PRICES[ctx.llmInfo.model] ?? llm.DEFAULT_PRICES[llm.PROVIDERS.deepseek.model]
  return () => p
}

// 估算系数（2026-12 用 deepseek-flash、思考 low 实测后偏高估）：出题时一道小题约 700 token 输出（含思考）、大题约 2500；
// 配答案时选择填空几道一批、每道约 250，大题一道一次、约 4000（含思考，含参数方程组这类要算很久）；判一道大题输入约 1500、输出约 600
const OUT_PER_GEN: Record<string, number> = { choice: 700, blank: 700, calc: 2500, text: 1800 }
const OUT_PER_KEY: Record<string, number> = { choice: 250, blank: 250, calc: 4000, text: 3000 }
/** 选择填空几道一批配答案 */
export const KEY_SMALL_BATCH = 5

export interface Quote {
  generate: number
  keys: number
  /** 交卷后要 AI 判分的题（估算，学生写了字的大题才判） */
  grade: number
  yuan: number
}

export function quoteFor(
  price: (input: number) => llm.ModelPrice,
  gen: { response: ResponseType; count: number }[],
  keys: { response: ResponseType }[],
  graded: number,
): Quote {
  let yuan = 0
  const call = (input: number, output: number) => {
    yuan += llm.costYuan({ promptTokens: input, completionTokens: output }, price(input))
  }
  for (const g of gen) call(1600, 300 + g.count * (OUT_PER_GEN[mock.kindOf(g.response)] ?? 1500))
  const small = keys.filter((k) => ['choice', 'blank'].includes(mock.kindOf(k.response)))
  for (let i = 0; i < small.length; i += KEY_SMALL_BATCH) {
    const batch = small.slice(i, i + KEY_SMALL_BATCH)
    call(900 + batch.length * 250, 200 + batch.reduce((n, k) => n + (OUT_PER_KEY[mock.kindOf(k.response)] ?? 250), 0))
  }
  for (const k of keys.filter((x) => !small.includes(x))) call(1000, OUT_PER_KEY[mock.kindOf(k.response)] ?? 3000)
  for (let i = 0; i < graded; i++) call(1500, 600)
  return { generate: gen.reduce((n, g) => n + g.count, 0), keys: keys.length, grade: graded, yuan: Math.round(yuan * 10000) / 10000 }
}

/* ============================== 出题 ============================== */

export interface GenRequest {
  pointId: string
  response: ResponseType
  count: number
  score: number
}

/**
 * 按考点和题型出 count 道新题，存下来并返回（可能少于 count：核对不过的不收）。
 * 往年题和已经出过的题放进提示词当参考、要求不重复；已经出过的题变了，缓存键也跟着变，所以不会拿回同一批。
 */
export async function generateQuestions(ctx: AppContext, course: Course, req: GenRequest, point?: ExamPoint): Promise<GenQuestion[]> {
  const view = effectiveView(ctx.db, course.id)
  const p = point ?? view.points.find((x) => x.id === req.pointId)
  if (!p) throw new ApiError(404, '考点不存在')
  const want = new Set(p.questionIds)
  const examples = view.papers.flatMap((paper) => paper.questions.filter((q) => want.has(q.id)).map((q) => q.stem))
  const stored = listGen(ctx.db, course.id, p.id)
  const existing = new Set([...view.papers.flatMap((x) => x.questions.map((q) => stemKey(q.stem))), ...stored.map((s) => stemKey(s.q.stem))])
  const slides = slideSnippets(ctx, course.id, [p.name, ...p.aliases].filter((k) => k.length >= 2), 2)
  const user = buildGenUser({
    courseName: course.name,
    point: { name: p.name, aliases: p.aliases, tier: p.tier },
    response: req.response,
    count: req.count,
    score: req.score,
    examples: [...new Set(examples)],
    existing: stored.filter((s) => s.q.response === req.response).map((s) => s.q.stem),
    slides,
  })
  const client = jsonLlm(ctx, course.id)
  const request: llm.ChatJsonRequest<GenQuestion[]> = {
    step: QGEN_STEP,
    promptVersion: PROMPT_VERSIONS.mock_question,
    system: QGEN_SYSTEM,
    user,
    validate: makeGenValidator({ pointId: p.id, response: req.response, count: req.count, score: req.score, existing }),
    temperature: 0.7,
    maxTokens: 6000,
    thinking: 'low',
  }
  const r = await withModel(() => client.chatJson(request), ctx)
  const at = ctx.now().toISOString()
  const per = r.costYuan / Math.max(1, r.data.length)
  const out: GenQuestion[] = []
  for (const q of r.data) {
    // 缓存命中时同一批题已经存过：照样返回（调用方按「这套卷里没用过」再挑）
    insertGen(ctx.db, course.id, q, { model: r.usage.model, promptVersion: PROMPT_VERSIONS.mock_question, costYuan: per, at })
    out.push(q)
  }
  return out
}

/* ============================== 配答案 ============================== */

export interface KeyRequest {
  questionId: string
  response: ResponseType
  score: number
  stem: string
  options?: string[]
}

/** 给还没有答案的往年原题、习题配参考答案（存过的直接用），每批最多 KEY_BATCH 道 */
export async function ensureKeys(ctx: AppContext, course: Course, qs: KeyRequest[], onBatch?: (done: number) => void): Promise<Map<string, GenKey>> {
  const out = new Map<string, GenKey>()
  const todo: KeyRequest[] = []
  for (const q of qs) {
    const k = getKey(ctx.db, course.id, q.questionId)
    if (k) out.set(q.questionId, k)
    else if (!todo.some((x) => x.questionId === q.questionId)) todo.push(q)
  }
  if (!todo.length) return out
  const client = jsonLlm(ctx, course.id)
  for (let i = 0; i < todo.length; i += KEY_BATCH) {
    const batch = todo.slice(i, i + KEY_BATCH).map((q, j) => ({ ...q, ref: `Q${j + 1}` }))
    const request: llm.ChatJsonRequest<GenKey[]> = {
      step: KEY_STEP,
      promptVersion: PROMPT_VERSIONS.mock_key,
      system: KEY_SYSTEM,
      user: buildKeyUser(course.name, batch),
      validate: makeKeyValidator(batch),
      temperature: 0.1,
      maxTokens: 6000,
      thinking: 'low',
    }
    const r = await withModel(() => client.chatJson(request), ctx)
    const at = ctx.now().toISOString()
    const per = r.costYuan / batch.length
    for (const k of r.data) {
      upsertKey(ctx.db, course.id, k, { model: r.usage.model, promptVersion: PROMPT_VERSIONS.mock_key, costYuan: per, at })
      out.set(k.questionId, k)
    }
    onBatch?.(Math.min(todo.length, i + KEY_BATCH))
  }
  return out
}

/* ============================== 判分 ============================== */

export interface AiGradeInput {
  response: ResponseType
  score: number
  stem: string
  reference: string
  rubric: mock.RubricItem[]
  student: string
}

/** 按评分要点判一道题：返回每条要点的得分和证据（证据对不上学生原文的那一条归零）、总分、一句话评语 */
export async function aiGrade(ctx: AppContext, course: Course, x: AiGradeInput): Promise<{ points: mock.RubricAward[]; score: number; comment: string; costYuan: number }> {
  const client = jsonLlm(ctx, course.id)
  const student = cleanStudentText(x.student)
  const request: llm.ChatJsonRequest<GradeOutput> = {
    step: GRADE_STEP,
    promptVersion: PROMPT_VERSIONS.mock_grade,
    system: GRADE_SYSTEM,
    user: buildGradeUser({ courseName: course.name, response: x.response, score: x.score, stem: x.stem, reference: x.reference, rubric: x.rubric, student }),
    validate: makeGradeValidator(x.rubric.length),
    temperature: 0,
    maxTokens: 2000,
    thinking: 'disabled',
  }
  const r = await withModel(() => client.chatJson(request), ctx)
  const data = r.data
  const settled = mock.settleRubric(x.rubric, data.awards, x.student, x.score)
  return { ...settled, comment: data.comment, costYuan: r.costYuan }
}

/** 给学生看的题型名（报价和进度里用） */
export const typeLabel = (r: ResponseType) => responseText(r)

/** 资料文字清洗（给 mock 模块拼来源说明用） */
export const cleanText = (s: string, max: number) => tutor.sanitizeMaterial(s, max)
