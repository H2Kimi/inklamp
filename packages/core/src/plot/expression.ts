import type { MathNode, ConstantNode, SymbolNode, OperatorNode, FunctionNode } from 'mathjs'
import { parseCalculusExpression } from '../math/calculus-expression.ts'

type Expr = (x: number, y: number) => number
const unary: Record<string, (n: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, cot: n => 1 / Math.tan(n), sec: n => 1 / Math.cos(n),
  csc: n => 1 / Math.sin(n), asin: Math.asin, acos: Math.acos, atan: Math.atan, log: Math.log,
  sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp,
}
const binary: Record<string, (a: number, b: number) => number> = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '^': Math.pow,
}

/** M2-K 已按变量和记号白名单构树。只在这几种节点上做实数运算，不编译字符串。 */
export function expression(source: string, implicit: boolean) {
  if (/[\w)\]]\s*\[/.test(source)) throw new Error('函数不能访问下标')
  const { node, normalized } = parseCalculusExpression(source, implicit ? ['x', 'y'] : ['x'])
  const guards: Expr[] = []
  function read(n: MathNode): Expr {
    switch (n.type) {
      case 'ConstantNode': {
        const value = Number((n as ConstantNode).value)
        return () => value
      }
      case 'SymbolNode': {
        const name = (n as SymbolNode).name
        if (name === 'x') return x => x
        if (name === 'y') return (_, y) => y
        if (name === 'e') return () => Math.E
        if (name === 'pi') return () => Math.PI
        break
      }
      case 'FunctionNode': {
        const fn = n as FunctionNode
        const op = unary[fn.fn.name], arg = read(fn.args[0])
        if (!op) break
        if (['tan', 'sec', 'cot', 'csc'].includes(fn.fn.name)) {
          const denominator = fn.fn.name === 'tan' || fn.fn.name === 'sec' ? Math.cos : Math.sin
          guards.push((x, y) => denominator(arg(x, y)))
        }
        return (x, y) => op(arg(x, y))
      }
      case 'OperatorNode': {
        const { op, args } = n as OperatorNode
        const a = read(args[0])
        if (args.length === 1 && op === '-') return (x, y) => -a(x, y)
        const b = read(args[1]), operation = binary[op]
        if (!operation) break
        if (op === '/') guards.push(b)
        return (x, y) => operation(a(x, y), b(x, y))
      }
    }
    throw new Error('函数里有不支持的运算')
  }
  const value = read(node)
  // 乘号：数字和字母、括号相邻直接连写（3x、2(x+1)），两个单字母变量连写（xy），其余才用「·」
  const juxtaposed = normalized
    .replace(/(\^\s)?(\d+(?:\.\d+)?)\s\*\s(?=[a-zA-Zπ(])/g, (m, caret: string | undefined, num: string) => caret ? m : num)
    .replace(/(?<![a-zA-Z])([a-zA-Z])\s\*\s(?=[a-zA-Z](?![a-zA-Z(]))/g, '$1')
  const pretty = juxtaposed.replaceAll(' * ', '·').replace(/\s*\^\s*([23])(?!\d)/g, (_, n) => n === '2' ? '²' : '³')
    .replaceAll(' ^ ', '^').replaceAll(' - ', ' − ').replaceAll('pi', 'π')
  return { value, pretty, guards }
}
