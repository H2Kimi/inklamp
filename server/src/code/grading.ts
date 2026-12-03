import { CODE_LIMITS, fillTemplate, sameOutput, type CodeLanguage, type CodeVariant, type RunResult } from '@exam/core/code/index.ts'
import { ApiError } from '../errors.ts'
import { runCases } from './runner.ts'

export interface CodeCase { input: string; expected: string }
export type Submission = string | string[]

export function studentCode(variant: CodeVariant, answer: Submission): string {
  const { question } = variant
  let source: string
  if (question.kind === 'fill') {
    if (!Array.isArray(answer) || answer.length !== question.blanks || answer.some(x => !x.trim())) {
      throw new ApiError(400, `请按顺序填好 ${question.blanks} 个空。`)
    }
    source = fillTemplate(question.starter, answer)
  } else {
    if (typeof answer !== 'string' || !answer.trim()) throw new ApiError(400, '请先写下你的程序。')
    source = answer
  }
  if (variant.driver) source += '\n' + variant.driver
  if (Buffer.byteLength(source) > CODE_LIMITS.codeBytes) throw new ApiError(400, '程序太长了，请缩短后再试。')
  return source
}

function compare(cases: CodeCase[], results: RunResult[]) {
  const details = results.map((result, index) => ({
    ...result, index: index + 1, passed: result.status === 'ok' && sameOutput(cases[index].expected, result.stdout),
  }))
  const first = details.find(d => !d.passed)
  return { correct: !first, passed: details.filter(d => d.passed).length, total: cases.length, results: details,
    firstFailure: first ? { ...first, ...cases[first.index - 1] } : null }
}

export async function gradeCases(language: CodeLanguage, code: string, cases: CodeCase[]) {
  return compare(cases, await runCases(language, code, cases.map(c => c.input)))
}

export async function gradeQuestion(v: CodeVariant, answer: Submission) {
  const reading = v.question.kind === 'output'
  if (reading && typeof answer !== 'string') throw new ApiError(400, '请把程序的输出按行写下来。')
  const code = reading ? '' : studentCode(v, answer)
  const references = await runCases(v.question.language, v.reference, v.inputs)
  if (references.some(r => r.status !== 'ok')) throw new ApiError(503, '这道题的参考程序暂时无法完成，稍后再试。')
  const cases = references.map((r, i) => ({ input: v.inputs[i], expected: r.stdout }))
  return reading ? compare(cases, [{ status: 'ok', stdout: answer as string }]) : gradeCases(v.question.language, code, cases)
}
