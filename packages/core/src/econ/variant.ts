import { variantWithSteps } from '../math/variants.ts'
import { ratio } from '../steps/input.ts'
import { econFields, econPrefix, type EconPart, type EconEntry } from './answers.ts'

export { ratio }

interface Problem {
  stem: string
  answers: EconEntry[]
  facts: [string, string][]
  steps: string[]
}

export function econVariant<F extends string, P extends object>(family: F, seed: number, params: P, problem: Problem) {
  const { stem, answers, facts, steps } = problem
  const answerParts: EconPart[] = answers.map(([key, value]) => ({
    key, label: econFields[key][0], kind: econFields[key][1], value: String(value),
  }))
  const answerContent = answerParts.map(p => p.label + '=' + p.value).join('；')
  return variantWithSteps(family, seed, { ...params, answerParts }, {
    stem, answer: { type: 'text', value: econPrefix + answerContent }, answerContent,
    facts: facts.map(([name, value]) => ({ name, value, text: true })), steps,
  })
}

/** 省去单项式的单位系数和指数 1，方便按教材记号排版。 */
export function term(coefficient: number, variable: string, power = 1): string {
  return (coefficient === 1 ? '' : coefficient === -1 ? '-' : String(coefficient)) + variable + (power === 1 ? '' : '^' + power)
}

export function proportional(n: number, d: number, symbol: string): string {
  const [top, bottom] = ratio(n, d).split('/')
  return (top === '1' ? '' : top) + symbol + (bottom ? '/' + bottom : '')
}
