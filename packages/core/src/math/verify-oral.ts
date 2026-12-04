// 口答里的封闭算式只用课堂已有的实数运算白名单。术语、年份以外的文字仍走原有判据。
import { parseCalculusExpression } from './calculus-expression.ts'
import { realEvaluator } from './verify-calculus.ts'

export function oralNumber(expression: string): number | undefined {
  if (!expression || expression.length > 512 || /[=≈]/u.test(expression)) return
  try {
    // 只展开小非负整数字面量的阶乘，仍由同一个白名单解析整个式子。
    const expanded = expression.replace(/(?<![\w.!])\b(\d{1,2})!(?![!=])/g, (match, digits: string) => {
      const n = Number(digits)
      if (n > 18) return match
      let value = 1
      for (let i = 2; i <= n; i++) value *= i
      return String(value)
    })
    const rounded = expanded.replace(/\bfloor\(([\d\s.+*/^-]{1,100})\)/g, (match, inner: string) => {
      const n = realEvaluator(parseCalculusExpression(inner, []).node)()
      return n === undefined ? match : '(' + Math.floor(n) + ')'
    })
    return realEvaluator(parseCalculusExpression(rounded, []).node)()
  } catch { return }
}

/** 交集先于并集，结合的同类节点摊平；不跨括号交换两种运算。仅接完整事件式。 */
export function eventForm(input: string): string | undefined {
  const s = input.normalize('NFKC').replace(/\\(?:cap|cup)(?![a-z])/g, op => op === '\\cap' ? '∩' : '∪').replace(/[\s$]/g, '')
  if (!s || s.length > 160 || !/^[A-Z∩∪()]+$/.test(s)) return
  type Term = string | { op: '∪' | '∩'; values: Term[] }
  function canonical(t: Term): string {
    if (typeof t === 'string') return t
    return '(' + [...new Set(t.values.map(canonical))].sort().join(t.op) + ')'
  }
  function group(op: '∩' | '∪', values: Term[]): Term {
    if (values.length === 1) return values[0]
    return { op, values: values.flatMap(t => typeof t !== 'string' && t.op === op ? t.values : [t]) }
  }
  let i = 0
  function atom(): Term {
    if (s[i] === '(') {
      i++
      const inside = union()
      if (s[i++] !== ')') throw new Error()
      return inside
    }
    if (!s[i] || !/[A-Z]/.test(s[i])) throw new Error()
    return s[i++]
  }
  function intersection(): Term {
    const terms = [atom()]
    while (s[i] === '∩' || (s[i] && /[A-Z(]/.test(s[i]))) {
      if (s[i] === '∩') i++
      terms.push(atom())
    }
    return group('∩', terms)
  }
  function union(): Term {
    const terms = [intersection()]
    while (s[i] === '∪') { i++; terms.push(intersection()) }
    return group('∪', terms)
  }
  try {
    const result = union()
    return i === s.length ? canonical(result) : undefined
  } catch { return }
}
