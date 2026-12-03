import { variantWithSteps } from '../math/variants.ts'
import type { StepRule } from './verify.ts'

interface StepProblem {
  stem: string
  rule: StepRule
  solution: string
  context?: string
  facts: [string, string][]
  steps: string[]
}

/** 标准写法供学生查看；有多解时把核对所需的题设随答案传输。 */
export function stepVariant<F extends string, P extends object>(family: F, seed: number, params: P, problem: StepProblem) {
  const { stem, rule, solution, context, facts, steps } = problem
  const value = `步骤题·${rule}：${solution}${context ? '\n题设：' + context : ''}`
  return variantWithSteps(family, seed, params, {
    stem, answer: { type: 'text', value }, answerContent: solution,
    facts: facts.map(([name, value]) => ({ name, value, text: true })), steps,
  })
}
