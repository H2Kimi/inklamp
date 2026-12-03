import type { ConstantNode, MathNode, OperatorNode, SymbolNode } from 'mathjs'
import { parseCalculusExpression } from './calculus-expression.ts'
import { expression } from '../plot/expression.ts'

// 九个互异整数（固定次序，重放结果相同）。两个至多八次的多项式在这些点相等即可判同。
const samples = [-3, 5, 0, -1, 4, -4, 2, -2, 1]
function polynomial(node: MathNode): { degree: number; bound: number } | undefined {
  if (node.type === 'ConstantNode') {
    const value = Number((node as ConstantNode).value)
    if (Number.isSafeInteger(value)) return { degree: 0, bound: Math.abs(value) }
  }
  if (node.type === 'SymbolNode' && (node as SymbolNode).name === 'x') return { degree: 1, bound: 5 }
  if (node.type !== 'OperatorNode') return
  const { op, args } = node as OperatorNode
  const a = polynomial(args[0])
  if (!a) return
  if (args.length === 1) return op === '-' ? a : undefined
  const b = polynomial(args[1])
  if (!b) return
  let degree: number, bound: number
  if (op === '^' && args[1].type === 'ConstantNode') {
    const n = Number((args[1] as ConstantNode).value)
    if (n < 0 || n > 8) return
    degree = a.degree * n; bound = a.bound ** n
  } else if (op === '*') {
    degree = a.degree + b.degree; bound = a.bound * b.bound
  } else if (op === '+' || op === '-') {
    degree = Math.max(a.degree, b.degree); bound = a.bound + b.bound
  } else return
  if (degree <= 8 && Number.isSafeInteger(bound)) return { degree, bound }
}

/** 不消去分母或扩大定义域。只在能保证整数精确、次数有界时用取点判等。 */
export function equivalentValue(a: string, b: string): boolean {
  const allowed = /^(?:[xy\d.\s{}()+^*/−×÷·-]|\\(?:[dt]?frac|times|cdot|div)(?![a-zA-Z]))+$/
  if (!allowed.test(a) || !allowed.test(b) || (a + ' ' + b).match(/[\d.]+/g)?.some(n => n.replace('.', '').length > 12)) return false
  try {
    const left = parseCalculusExpression(a, ['x', 'y']).node, right = parseCalculusExpression(b, ['x', 'y']).node
    const serialize = (n: MathNode) => n.toString({ implicit: 'show', parenthesis: 'all' })
    if (serialize(left) === serialize(right)) return true
    if (!polynomial(left) || !polynomial(right)) return false
    const f = expression(a, false).value, g = expression(b, false).value
    return samples.every(x => f(x, 0) === g(x, 0))
  } catch { return false }
}
