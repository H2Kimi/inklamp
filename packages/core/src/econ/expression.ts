import type { ConstantNode, MathNode, OperatorNode, SymbolNode } from 'mathjs'
import { normalizeCalculusNotation, parseCalculusExpression } from '../math/calculus-expression.ts'
import { ONE, ZERO, q, qAdd, qMul, qNeg, qDiv, type Q } from '../math/rational.ts'

// 单项式的键是排好序的变量串。分式交叉相乘后按每个单项式精确比较系数。
type Polynomial = Map<string, Q>
interface Fraction { n: Polynomial; d: Polynomial }
const constant = (v: Q): Polynomial => v.n === 0n ? new Map() : new Map([['', v]])
const one = constant(ONE)

function add(a: Polynomial, b: Polynomial, subtract = false): Polynomial {
  const result = new Map(a)
  for (const [key, value] of b) {
    const sum = qAdd(result.get(key) ?? ZERO, subtract ? qNeg(value) : value)
    if (sum.n) result.set(key, sum)
    else result.delete(key)
  }
  return result
}

function multiply(a: Polynomial, b: Polynomial): Polynomial {
  if (a === one) return b
  if (b === one) return a
  const result: Polynomial = new Map()
  for (const [x, u] of a) for (const [y, v] of b) {
    if (x.length + y.length > 32 || result.size >= 96) throw new Error('请先化简式子')
    const key = [...x, ...y].sort().join('')
    const sum = qAdd(result.get(key) ?? ZERO, qMul(u, v))
    if (sum.n) result.set(key, sum)
    else result.delete(key)
  }
  return result
}

function power(poly: Polynomial, exponent: number): Polynomial {
  let result = one
  for (let i = 0; i < exponent; i++) result = multiply(result, poly)
  return result
}

function fraction(node: MathNode): Fraction {
  if (node.type === 'ConstantNode') {
    const value = Number((node as ConstantNode).value)
    if (!Number.isFinite(value) || Math.abs(value) > 1e12) throw new Error('数值太大')
    return { n: constant(q(value)), d: one }
  }
  if (node.type === 'SymbolNode') return { n: new Map([[(node as SymbolNode).name === 'dx' ? 'z' : (node as SymbolNode).name, ONE]]), d: one }
  if (node.type !== 'OperatorNode') throw new Error('请填写分式或多项式')
  const { op, args } = node as OperatorNode
  const a = fraction(args[0])
  if (args.length === 1) return op === '-' ? { n: add(new Map(), a.n, true), d: a.d } : a
  const b = fraction(args[1])
  if (op === '+' || op === '-') return { n: add(multiply(a.n, b.d), multiply(b.n, a.d), op === '-'), d: multiply(a.d, b.d) }
  if (op === '*') return { n: multiply(a.n, b.n), d: multiply(a.d, b.d) }
  if (op === '/') {
    if (!b.n.size) throw new Error('分母不能为零')
    return { n: multiply(a.n, b.d), d: multiply(a.d, b.n) }
  }
  const base = b.n.size === 0 ? ZERO : b.n.get('')
  const divisor = b.d.get('')
  if (op !== '^' || b.n.size > 1 || b.d.size !== 1 || !base || !divisor) throw new Error('请用整数次幂')
  const e = qDiv(base, divisor)
  if (e.d !== 1n || e.n < -16n || e.n > 16n || (e.n < 0 && !a.n.size)) throw new Error('请先化简幂次')
  const k = Number(e.n)
  return k < 0 ? { n: power(a.d, -k), d: power(a.n, -k) } : { n: power(a.n, k), d: power(a.d, k) }
}

type Variables = 'demand' | 'output' | 'labor'
const variables: Record<Variables, Record<string, string>> = {
  demand: { m: 'x', i: 'x', px: 'y', p1: 'y', py: 'dx', p2: 'dx' },
  output: { q: 'x' }, labor: { l: 'x' },
}

function parse(source: string, domain: Variables): Fraction {
  const adapted = normalizeCalculusNotation(source).toLowerCase().replace(/\\[a-z]+|p_?\{[xy12]\}|p_?[xy12]|[a-z]/g, token => {
    if (/^\\[dt]?frac$/.test(token)) return token
    const replacement = variables[domain][token.replace(/[_{}]/g, '')]
    if (!replacement) throw new Error('请使用题干给出的字母')
    return replacement
  })
  return fraction(parseCalculusExpression(adapted, ['x', 'y', 'dx']).node)
}

export function equivalentFormula(expected: string, input: string, domain: Variables): boolean {
  const a = parse(expected, domain), b = parse(input, domain)
  return add(multiply(a.n, b.d), multiply(b.n, a.d), true).size === 0
}
