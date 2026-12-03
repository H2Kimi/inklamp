import { all, create } from 'mathjs'
import type { MathNode } from 'mathjs'
import { normalizeMathChars } from './rational.ts'

// 单独使用实数模式，让定义域外的运算得到非有限值。
const { ConstantNode, FunctionNode, OperatorNode, SymbolNode, derivative } = create(all, { predictable: true })

const FUNCTIONS: ReadonlyMap<string, string> = new Map([
  ['sin', 'sin'], ['cos', 'cos'], ['tan', 'tan'],
  ['cot', 'cot'], ['sec', 'sec'], ['csc', 'csc'],
  ['arcsin', 'asin'], ['arccos', 'acos'], ['arctan', 'atan'],
  ['asin', 'asin'], ['acos', 'acos'], ['atan', 'atan'],
  ['ln', 'log'], ['log', 'log'], ['sqrt', 'sqrt'], ['abs', 'abs'], ['exp', 'exp'],
])
const OPERATORS = { '+': 'add', '-': 'subtract', '*': 'multiply', '/': 'divide', '^': 'pow' } as const
const GROUP_END: ReadonlyMap<string, string> = new Map([['(', ')'], ['[', ']'], ['{', '}'], ['lvert', 'rvert']])
const END_GROUP = new Set(GROUP_END.values())
const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const PARAMETER = /^(?:c(?:_(?:\{\d+\}|\d+)|\d+)?|k|a)$/i
const SECOND_ORDER_PARAMETER = /^(?:b|k(?:_(?:\{\d+\}|\d+)|\d+))$/i
const ATOM = /^(?:x|y|dx|dy|e|pi|π)$/i
const TOKEN = /\\[a-zA-Z]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|arccos|arcsin|arctan|asin|acos|atan|sqrt|sin|cos|tan|cot|sec|csc|log|ln|abs|exp|pi|dx|dy|[ck](?:_(?:\{\d+\}|\d+)|\d+)?|\S/gi
const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺'
const MAX_LENGTH = 2000
const MAX_TOKENS = 160

export function normalizeCalculusNotation(input: string): string {
  return normalizeMathChars(input
    .trim()
    .replace(/[。．]$/, '')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, (s) => '^(' + [...s].map((c) => '0123456789-+'[SUPERSCRIPT.indexOf(c)]).join('') + ')')
    .replace(/^\\\(([\s\S]*)\\\)$|^\\\[([\s\S]*)\\\]$/, '$1$2'))
    .replace(/^\s*(?:答案|答)\s*:\s*/, '')
    .replace(/[。．]\s*$/, '')
    .replace(/[【〔]/g, '[')
    .replace(/[】〕]/g, ']')
    .replace(/[′’]/g, "'")
    .replace(/″/g, "''")
    .replace(/\\(?:mathrm|operatorname)\s*\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}/g, ' $1')
    .replace(/(?<![a-zA-Z])(\\?)(sin|cos|tan)\s*\^\s*(?:\{\s*-\s*1\s*\}|\(\s*-\s*1\s*\)|-\s*1(?![\d.]))/g, '$1arc$2 ')
    .replace(/\\(?:quad|qquad|displaystyle|textstyle)(?![a-zA-Z])|~/g, ' ')
    .trim()
}

function formula(input: string): string {
  let source = normalizeCalculusNotation(input)
  if (/\\sqrt\s*\[/.test(source)) throw new Error('根号只支持平方根，其他次幂可用 ^ 表示')
  const equals = source.search(/[=≈]/)
  if (equals >= 0) {
    const lhs = source.slice(0, equals).replace(/\s/g, '')
    if (!/^(?:[fy]'{0,2}(?:\(x\))?|[il]|d[fy]\/dx)$/i.test(lhs)) {
      throw new Error('请直接填写等号右边的式子')
    }
    source = source.slice(equals + 1).trim()
  }
  return source
}

function tokens(source: string): string[] {
  let openBar = false
  return (source.match(TOKEN) ?? []).map((part) => {
    if (part === '|') {
      openBar = !openBar
      return openBar ? 'lvert' : 'rvert'
    }
    if (part === '√') return 'sqrt'
    if (!part.startsWith('\\')) return part
    const name = part.slice(1)
    if (FUNCTIONS.has(name) || ['pi', 'lvert', 'rvert'].includes(name)) return name
    if (['frac', 'dfrac', 'tfrac'].includes(name)) return '\\frac'
    throw new Error('不认识记号「' + part + '」')
  })
}

export type CalculusVariable = 'x' | 'y' | 'dx' | 'dy' | 'C' | 'C1' | 'C2'

export interface CalculusExpression {
  node: MathNode
  normalized: string
  hasConstant: boolean
}

/** 只构造实数算术节点。由题型指定自变量、微分和允许的任意常数。 */
export function parseCalculusExpression(input: string, variables: readonly CalculusVariable[] = ['x', 'C']): CalculusExpression {
  if (input.length > MAX_LENGTH) throw new Error('式子太长，请先整理后再填写')
  const items = tokens(formula(input))
  if (items.length > MAX_TOKENS) throw new Error('式子太复杂，请先整理后再填写')
  if (!items.length) throw new Error('没有填写式子')
  let index = 0
  const parameters: string[] = []
  const twoConstants = variables.includes('C1') && variables.includes('C2')
  const isParameter = (token: string) => PARAMETER.test(token) || (twoConstants && SECOND_ORDER_PARAMETER.test(token))
  const peek = () => items[index] ?? ''
  const take = (token: string): boolean => {
    if (peek() !== token) return false
    index++
    return true
  }
  const binary = (op: keyof typeof OPERATORS, left: MathNode, right: MathNode, implicit = false): MathNode =>
    new OperatorNode(op, OPERATORS[op], [left, right], implicit)

  function sum(): MathNode {
    let node = product()
    while (peek() === '+' || peek() === '-') {
      const op = items[index++] as '+' | '-'
      node = binary(op, node, product())
    }
    return node
  }

  function startsFactor(token: string): boolean {
    return GROUP_END.has(token) || FUNCTIONS.has(token.toLowerCase()) || token === '\\frac' || ATOM.test(token) || isParameter(token)
  }

  function product(): MathNode {
    let node = signed()
    for (;;) {
      if (take('*')) node = binary('*', node, signed())
      else if (take('/')) node = binary('/', node, signed())
      else if (startsFactor(peek())) node = binary('*', node, power(), true)
      else return node
    }
  }

  function signed(): MathNode {
    if (take('+')) return signed()
    if (take('-')) return new OperatorNode('-', 'unaryMinus', [signed()])
    return power()
  }

  function power(): MathNode {
    const node = primary()
    return take('^') ? binary('^', node, signed()) : node
  }

  function group(): MathNode {
    const start = items[index++]
    const end = GROUP_END.get(start)!
    if (peek() === end) throw new Error('括号或绝对值符号里缺少式子')
    const node = sum()
    if (peek() === ',') throw new Error('这里只能填写一个式子，函数只接受一个参数')
    if (!take(end)) throw new Error('括号没配对')
    return start === 'lvert' ? new FunctionNode('abs', [node]) : node
  }

  function fractionPart(): MathNode {
    if (peek() !== '{') throw new Error('\\frac 后面要写 {分子}{分母}')
    return group()
  }

  function call(name: string): MathNode {
    let exponent: MathNode | undefined
    if (take('^')) {
      if (!GROUP_END.has(peek()) && !NUMBER.test(peek())) throw new Error('函数的指数请用括号括起来')
      exponent = primary()
    }
    let argument: MathNode
    if (GROUP_END.has(peek())) {
      argument = group()
    } else {
      if (!peek() || END_GROUP.has(peek())) throw new Error('函数缺少自变量')
      argument = signed()
      // sin 2x 表示 sin(2x)，sin x cos x 表示两个三角函数相乘。
      while (ATOM.test(peek()) || isParameter(peek())) argument = binary('*', argument, power(), true)
    }
    const node = new FunctionNode(name, [argument])
    return exponent ? binary('^', node, exponent) : node
  }

  function primary(): MathNode {
    const token = peek()
    if (GROUP_END.has(token)) return group()
    if (take('\\frac')) return binary('/', fractionPart(), fractionPart())
    if (END_GROUP.has(token)) throw new Error('括号没配对')
    if (!token) throw new Error('式子没写完整')
    index++
    if (NUMBER.test(token)) {
      const value = Number(token)
      if (!Number.isFinite(value)) throw new Error('数字太大了')
      return new ConstantNode(value)
    }
    const name = token.toLowerCase()
    const fn = FUNCTIONS.get(name)
    if (fn) return call(fn)
    if (name === 'pi' || name === 'π' || name === 'e') return new SymbolNode(name === 'π' ? 'pi' : name)
    if (name === 'x' || name === 'y' || name === 'dx' || name === 'dy') {
      if (!variables.includes(name)) throw new Error('这个答案里不能含 ' + name)
      return new SymbolNode(name)
    }
    if (isParameter(token)) {
      const constantName = name.replace(/[_{}]/g, '')
      if (!parameters.includes(constantName)) parameters.push(constantName)
      if (twoConstants) {
        if (parameters.length > 2) throw new Error('请只使用两个任意常数')
        return new SymbolNode(parameters.indexOf(constantName) === 0 ? 'C1' : 'C2')
      }
      if (!variables.includes('C')) throw new Error('这个答案里不能含 C')
      if (parameters.length > 1) throw new Error('请只使用一个任意常数')
      return new SymbolNode('C')
    }
    throw new Error('「' + token + '」附近的写法不对')
  }

  const node = sum()
  if (END_GROUP.has(peek())) throw new Error('括号没配对')
  if (peek()) throw new Error('「' + peek() + '」附近的写法不对，乘法可以明确写成 *')
  return { node, normalized: node.toString({ implicit: 'show' }), hasConstant: parameters.length > 0 }
}

export function coefficientTerm(coefficient: number, body: string): string {
  return coefficient === 1 ? body : coefficient === -1 ? '-' + body : coefficient + body
}

export function withConstant(body: string, constant: number): string {
  return body + (constant === 0 ? '' : (constant > 0 ? '+' : '-') + Math.abs(constant))
}

export function differentiateCalculus(node: MathNode, simplify = true): MathNode {
  return derivative(node, 'x', { simplify })
}
