import type { MathNode } from 'mathjs'
import type { AnswerSpec } from '../types.ts'
import { type CalculusVariable, differentiateCalculus, parseCalculusExpression } from './calculus-expression.ts'
import { createRng } from './random.ts'
import type { VerifyResult } from './verify.ts'

export const CALCULUS_ABS_TOLERANCE = 5e-7
export const CALCULUS_REL_TOLERANCE = 1e-8

/** 省略时在全体实数上核对。分母有单个零点时分别在两侧取点。 */
export type CalculusDomain = { above: number } | { except: number }

const TITLES = {
  derivative: '导数',
  indefinite_integral: '不定积分',
  definite_integral: '定积分',
  limit: '极限',
  first_order_ode: '一阶微分方程',
  directional_derivative: '方向导数',
  double_integral: '二重积分',
} as const

type CalculusAnswer =
  | { kind: 'derivative'; formula: string; domain?: CalculusDomain }
  | { kind: 'indefinite_integral'; formula: string; integrand: string; domain?: CalculusDomain }
  | { kind: 'definite_integral' | 'limit' | 'directional_derivative' | 'double_integral'; formula: string }
  | { kind: 'first_order_ode'; formula: string; rhs: string; initial?: { x: number; y: number } }

export function calculusDomainLatex(domain: CalculusDomain): string {
  return 'above' in domain ? `x>${domain.above}` : `x\\ne ${domain.except}`
}

/** 沿用 text 传输可读的标准答案，附上核对所需的范围、方程与初值。 */
export function calculusAnswer(spec: CalculusAnswer): { answer: AnswerSpec; answerContent: string } {
  const answerContent = `$${spec.formula}$`
  const domain = 'domain' in spec && spec.domain ? `$${calculusDomainLatex(spec.domain)}$` : ''
  let details = domain
  if (spec.kind === 'indefinite_integral') {
    details = `被积函数 $${spec.integrand}$${domain ? '，' + domain : ''}`
  }
  if (spec.kind === 'first_order_ode') {
    const initial = spec.initial ? `，初值 $y(${spec.initial.x})=${spec.initial.y}$` : ''
    details = `方程 $y'=${spec.rhs}$${initial}`
  }
  const value = `${TITLES[spec.kind]}：${answerContent}${details ? '（' + details + '）' : ''}`
  return { answer: { type: 'text', value }, answerContent }
}

function answerParts(value: string) {
  return /^(导数|不定积分|定积分|极限|一阶微分方程|方向导数|二重积分)[:：]\s*\$([^$\n]+)\$(?:（([^\n]+)）)?$/.exec(value.trim())
}

function readDomain(details: string | undefined): CalculusDomain | undefined {
  if (details === undefined) return undefined
  const match = /^\$x(>|\\ne )(-?\d+)\$$/.exec(details)
  if (!match) throw new Error('高数标准答案的自变量范围格式不对')
  const boundary = Number(match[2])
  if (!Number.isSafeInteger(boundary)) throw new Error('高数标准答案的自变量范围过大')
  return match[1] === '>' ? { above: boundary } : { except: boundary }
}

function readIntegrand(details: string | undefined) {
  const match = /^被积函数 \$([^$]+)\$(?:，(.+))?$/.exec(details ?? '')
  if (!match) throw new Error('不定积分标准答案的被积函数格式不对')
  return { node: parseCalculusExpression(match[1], ['x']).node, domain: readDomain(match[2]) }
}

function readEquation(details: string | undefined) {
  const match = /^方程 \$y'=([^$]+)\$(?:，初值 \$y\((-?\d+)\)=(-?\d+)\$)?$/.exec(details ?? '')
  if (!match) throw new Error('一阶微分方程标准答案缺少方程或初值格式不对')
  return {
    rhs: parseCalculusExpression(match[1], ['x', 'y']).node,
    initial: match[2] === undefined ? undefined : { x: Number(match[2]), y: Number(match[3]) },
  }
}

export function close(actual: number, expected: number): boolean {
  return Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <=
    CALCULUS_ABS_TOLERANCE + CALCULUS_REL_TOLERANCE * Math.max(Math.abs(actual), Math.abs(expected))
}

type Scope = Partial<Record<CalculusVariable, number>>

export function realEvaluator(node: MathNode): (scope?: Scope) => number | undefined {
  const code = node.compile()
  return (scope) => {
    try {
      const value: unknown = code.evaluate(scope)
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    } catch {
      return undefined
    }
  }
}

function sampleGroups(seed: string, domain?: CalculusDomain): number[][] {
  const rng = createRng('calculus-check:' + seed)
  const boundary = domain ? ('above' in domain ? domain.above : domain.except) : 0
  const sides = domain && 'above' in domain ? [1] : [-1, 1]
  // 每侧分六段取点，避开端点和极点，同时兼顾靠近边界和较远的点。
  const edges = [0, 0.4, 0.9, 1.4, 2, 2.7, 3.4]
  return sides.map((side) => edges.slice(1).map((end, i) => {
    const distance = edges[i] + (end - edges[i]) * (0.2 + 0.6 * rng.next())
    return boundary + side * distance
  }))
}

const DOMAIN_ERROR = '式子在题设范围内有取不到有限实数的地方，请检查分母、根号和对数'

function compareFunctions(
  groups: number[][], expected: MathNode, submitted: MathNode, constants: number[], primitive?: MathNode,
): string | undefined {
  const reference = realEvaluator(expected)
  const actual = realEvaluator(submitted)
  const original = primitive && realEvaluator(primitive)
  for (const xs of groups) {
    let checked = 0
    for (const x of xs) {
      const want = reference({ x, C: 0 })
      if (want === undefined) continue
      for (const C of constants) {
        if (original && original({ x, C }) === undefined) return DOMAIN_ERROR
        const got = actual({ x, C })
        if (got === undefined) return DOMAIN_ERROR
        if (!close(got, want)) return primitive ? '你写的原函数求导后和被积函数不一致' : '导数与标准结果不一致'
      }
      checked++
    }
    if (checked < 4) return '题设范围内可用于核对的点太少'
  }
  return undefined
}

function compareOde(
  groups: number[][], submitted: MathNode, slope: MathNode, constants: number[], equation: ReturnType<typeof readEquation>,
): string | undefined {
  const solution = realEvaluator(submitted)
  const dy = realEvaluator(slope)
  const rhs = realEvaluator(equation.rhs)
  for (const x of groups.flat()) {
    for (const C of constants) {
      const scope = { x, C }
      const y = solution(scope)
      const actual = dy(scope)
      const expected = y === undefined ? undefined : rhs({ x, y })
      if (actual === undefined || expected === undefined) return DOMAIN_ERROR
      if (!close(actual, expected)) return '代回后不满足原微分方程'
    }
  }
  const initial = equation.initial
  if (initial) {
    const matches = constants.every((C) => {
      const actual = solution({ x: initial.x, C })
      return actual !== undefined && close(actual, initial.y)
    })
    return matches ? undefined : '代入后不满足初值条件，请先用初值确定常数'
  }

  // 题设方程在 x=0 处允许任何实数初值。检查常数确实能取遍这些初值。
  const origin = solution({ x: 0, C: 0 })
  const unit = constants.length > 1 ? solution({ x: 0, C: 1 }) : undefined
  if (origin === undefined || unit === undefined) return '通解应含一个任意常数，例如 C'
  const scale = unit - origin
  if (!Number.isFinite(scale) || scale === 0) return '通解应含一个能改变解的任意常数'
  if (!constants.every((C) => {
    const value = solution({ x: 0, C })
    return value !== undefined && close((value - origin) / scale, C)
  })) return '请把通解写成含一个任意常数 C 的一次式'
  return undefined
}

/** 高数答案经数值取点核对，原有文字答案继续使用各自的核对规则。 */
export function verifyCalculusText(value: string, input: string): VerifyResult | null {
  const parts = answerParts(value)
  if (!parts) return null
  const [, title, standard, details] = parts
  const numeric = title === TITLES.definite_integral || title === TITLES.limit ||
    title === TITLES.directional_derivative || title === TITLES.double_integral
  const ode = title === TITLES.first_order_ode
  const integrate = title === TITLES.indefinite_integral
  if ((ode && !details?.startsWith('方程 $')) || (integrate && !details?.startsWith('被积函数 $'))) return null
  const source = answerParts(input)?.[2] ?? input
  let student: ReturnType<typeof parseCalculusExpression>
  try {
    student = parseCalculusExpression(source, numeric ? [] : integrate || ode ? ['x', 'C'] : ['x'])
  } catch (error) {
    const message = error instanceof Error ? error.message : '请检查式子的写法'
    return { ok: false, normalized: input.trim(), reason: '看不懂你写的式子：' + message }
  }
  const { node, normalized, hasConstant } = student
  const result = (reason?: string): VerifyResult => reason ? { ok: false, normalized, reason } : { ok: true, normalized }
  if (numeric) {
    const expected = realEvaluator(parseCalculusExpression(standard, []).node)()
    if (expected === undefined) throw new Error('高数标准答案应为有限实数')
    const actual = realEvaluator(node)()
    if (actual === undefined) return result('这个式子没有算出有限实数，请检查分母、根号或对数')
    return result(close(actual, expected) ? undefined : '数值与标准结果不一致')
  }

  if (!integrate && !ode) {
    const reference = parseCalculusExpression(standard, ['x']).node
    return result(compareFunctions(sampleGroups(value, readDomain(details)), reference, node, [0]))
  }

  const rng = createRng('calculus-constant:' + value)
  const constants = hasConstant ? [-2 - rng.next(), -0.5, 0, 1, 2 + rng.next()] : [0]
  let slope: MathNode
  try {
    // 学生输入只需求导后代值，省掉符号化简。
    slope = differentiateCalculus(node, false)
  } catch {
    return result('这个式子暂时求不了导数，请先整理式子')
  }
  if (ode) return result(compareOde(sampleGroups(value), node, slope, constants, readEquation(details)))

  const integrand = readIntegrand(details)
  const reason = compareFunctions(sampleGroups(value, integrand.domain), integrand.node, slope, constants, node)
  if (reason) return result(reason)
  return hasConstant ? result() : { ok: true, normalized, reason: '别忘了 +C' }
}
