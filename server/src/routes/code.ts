import { randomInt } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { CODE_FAMILIES, CODE_LIMITS, makeCodeVariant, resolveCodeQuestion } from '@exam/core/code/index.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { gradeCases, gradeQuestion, studentCode } from '../code/grading.ts'
import { recordGrade } from '../code/record.ts'
import { runCases } from '../code/runner.ts'

const language = z.enum(['c', 'python'])
const bounded = (max: number) => z.string().refine(s => !s.includes('\0') && Buffer.byteLength(s) <= max)
const code = bounded(CODE_LIMITS.codeBytes).refine(s => s.trim().length > 0)
const input = bounded(CODE_LIMITS.inputBytes)
const answer = z.union([bounded(CODE_LIMITS.codeBytes), z.array(bounded(CODE_LIMITS.codeBytes)).min(1).max(8)])
const id = z.string().min(1).max(128)
const variant = z.strictObject({ language, family: id, seed: z.number().int().min(0).max(0x7fffffff).optional() })
const run = z.union([z.strictObject({ language, code, input: input.default('') }),
  z.strictObject({ questionId: id, answer: answer.optional(), input: input.optional() })])
const record = z.strictObject({ courseId: id, pointId: id, submissionId: z.uuid(), seconds: z.number().min(0).max(86400),
  confidence: z.enum(['sure', 'maybe', 'guess']).optional() })
const grade = z.union([z.strictObject({ questionId: id, answer, record: record.optional() }),
  z.strictObject({ language, code, cases: z.array(z.strictObject({ input, expected: bounded(CODE_LIMITS.outputBytes) })).min(1).max(CODE_LIMITS.cases) })])

async function read<T>(c: Context, schema: z.ZodType<T>) {
  let data: unknown
  try { data = await c.req.json() } catch { throw new ApiError(400, '提交内容读不出来，请重新提交。') }
  const result = schema.safeParse(data)
  if (!result.success) throw new ApiError(400, '提交内容不合要求，请检查语言、程序、输入和用例数量。')
  return result.data
}

function question(id: string) {
  const v = resolveCodeQuestion(id)
  if (!v) throw new ApiError(404, '找不到这道程序题。')
  return v
}

export function codeRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  let active = 0
  async function limited<T>(fn: () => Promise<T>) {
    if (active >= 2) throw new ApiError(429, '已有两份程序在运行，请稍后再试。')
    active++
    try { return await fn() } catch (err) {
      if (err instanceof ApiError) throw err
      throw new ApiError(503, '练习运行环境暂时无法完成，请重试。')
    } finally { active-- }
  }

  r.get('/code/families', c => c.json({ families: CODE_FAMILIES.map(({ id, label, kind }) => ({ id, label, kind })) }))
  r.post('/code/variant', async c => {
    const b = await read(c, variant)
    const v = makeCodeVariant(b.language, b.family, b.seed ?? randomInt(0x80000000))
    if (!v) throw new ApiError(404, '找不到这类程序题。')
    return c.json(v.question)
  })
  r.post('/code/run', async c => {
    const b = await read(c, run)
    if ('code' in b) return c.json((await limited(() => runCases(b.language, b.code, [b.input])))[0])
    const v = question(b.questionId)
    const source = v.question.kind === 'output' ? v.reference : studentCode(v, b.answer ?? '')
    return c.json((await limited(() => runCases(v.question.language, source, [b.input ?? v.question.sampleInput])))[0])
  })
  r.post('/code/grade', async c => {
    const b = await read(c, grade)
    if ('cases' in b) return c.json(await limited(() => gradeCases(b.language, b.code, b.cases)))
    const v = question(b.questionId)
    const result = await limited(() => gradeQuestion(v, b.answer))
    if (b.record && result.results.some(r => r.status === 'unsupported')) return c.json({ ...result, recorded: false })
    const saved = b.record ? recordGrade(ctx, b.record, b.questionId, b.answer, result.correct) : {}
    return c.json({ ...result, ...saved })
  })
  return r
}
