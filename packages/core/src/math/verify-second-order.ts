import { isConstantNode, isFunctionNode, isOperatorNode, isSymbolNode, type MathNode } from 'mathjs'
import { differentiateCalculus, normalizeCalculusNotation, parseCalculusExpression } from './calculus-expression.ts'
import { createRng } from './random.ts'
import { close, realEvaluator } from './verify-calculus.ts'
import type { VerifyResult } from './verify.ts'

/** 对两个任意常数的次数。通解允许常数的平移、缩放或换基。 */
function parameterDegree(node: MathNode): number {
  if (isSymbolNode(node)) return Number(node.name === 'C1' || node.name === 'C2')
  if (isFunctionNode(node)) return node.args.some((arg) => parameterDegree(arg) > 0) ? Infinity : 0
  if (!isOperatorNode(node)) return 0
  const [a, b = 0] = node.args.map(parameterDegree)
  switch (node.op) {
    case '+': case '-': return Math.max(a, b)
    case '*': return a + b
    case '/': return b > 0 ? Infinity : a
    case '^':
      if (isConstantNode(node.args[1]) && node.args[1].value === 1) return a
      if (isConstantNode(node.args[1]) && node.args[1].value === 0) return 0
      return a > 0 || b > 0 ? Infinity : 0
    default: return Infinity
  }
}

export function checkSecondOrder(details: string, source: string): VerifyResult {
  const data = normalizeCalculusNotation(details).replace(/\s/g, '')
  const eq = /^方程y''([+-]\d*)y'([+-]\d*)y=(.+?)(?:,初值y\(0\)=(-?\d+),y'\(0\)=(-?\d+))?$/.exec(data)
  if (!eq) throw new Error('标准答案里缺少方程或初值')
  const coefficient = (s: string) => s === '+' ? 1 : s === '-' ? -1 : Number(s)
  const p = coefficient(eq[1])
  const q = coefficient(eq[2])
  const forcing = realEvaluator(parseCalculusExpression(eq[3], ['x']).node)
  const initial = eq[4] !== undefined
  const rhs = source.replace(/^y(?:\(x\))?\s*=\s*/i, '')
  if (rhs.includes('=')) throw new Error('请写成 y 等于一个关于 x 的式子')
  const { node, normalized } = parseCalculusExpression(rhs, initial ? ['x'] : ['x', 'C1', 'C2'])
  const wrong = (reason: string): VerifyResult => ({ ok: false, normalized, reason })
  if (!initial && parameterDegree(node) !== 1) return wrong('通解要含两个独立的任意常数，请把常数写成一次式')
  const y = realEvaluator(node)
  const slope = differentiateCalculus(node, false)
  const dy = realEvaluator(slope)
  const ddy = realEvaluator(differentiateCalculus(slope, false))
  const constants = [[0, 0]]
  const origin = { x: 0, C1: 0, C2: 0 }
  const v0 = y(origin)
  const d0 = dy(origin)
  if (v0 === undefined || d0 === undefined) return wrong('函数或一阶导数在初始点无定义')
  if (initial) {
    if (!close(v0, Number(eq[4])) || !close(d0, Number(eq[5]))) return wrong('请同时检查函数值和一阶导数的初值')
  } else {
    // 在初始点将两个基解各自单位化，避免把很小的错误项当作满足方程。
    const directions = []
    for (const [C1, C2] of [[1, 0], [0, 1]]) {
      const scope = { x: 0, C1, C2 }
      const v = y(scope)
      const d = dy(scope)
      if (v === undefined || d === undefined) return wrong('通解在初始点无定义')
      const norm = Math.hypot(v - v0, d - d0)
      if (!Number.isFinite(norm) || norm === 0) return wrong('两个任意常数必须对应线性无关的解')
      directions.push([(v - v0) / norm, (d - d0) / norm])
      constants.push([C1 / norm, C2 / norm])
    }
    const [[a, b], [c, d]] = directions
    if (Math.abs(a * d - b * c) < 1e-12) return wrong('两个任意常数必须对应线性无关的解')
  }
  const rng = createRng('second-order-check:' + details)
  const xs = [0, ...Array.from({ length: 12 }, (_, i) => (i + rng.next() - 6) / 4)]
  for (const [C1, C2] of constants) {
    for (const x of xs) {
      const scope = { x, C1, C2 }
      const v = y(scope)
      const d = dy(scope)
      const dd = ddy(scope)
      const target = forcing({ x })
      if (v === undefined || d === undefined || dd === undefined || target === undefined) return wrong('式子或导数在题设范围内没有有限实数值')
      if (!close(dd + p * d + q * v, target)) return wrong('代回后不满足原二阶微分方程')
    }
  }
  return { ok: true, normalized }
}
