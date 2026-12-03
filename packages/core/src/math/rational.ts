/**
 * 有理数内核：分子分母都用 bigint，任何时候都已约分、分母为正。
 * 另含一个小的有理数表达式解析器（整数、小数、a/b、\frac、括号、乘方），
 * 供答案核算和矩阵输入解析使用。
 */
import type { Rational } from '../types.ts'

/** 约分后的有理数，d > 0 */
export type Q = { n: bigint; d: bigint }

const absB = (x: bigint): bigint => (x < 0n ? -x : x)

export function gcd(a: bigint, b: bigint): bigint {
  a = absB(a)
  b = absB(b)
  while (b !== 0n) {
    const t = a % b
    a = b
    b = t
  }
  return a
}

export function lcm(a: bigint, b: bigint): bigint {
  if (a === 0n || b === 0n) return 0n
  return absB((a / gcd(a, b)) * b)
}

/**
 * 分子、分母的位数上限（约 2466 位十进制）。课程里的线代计算远到不了；
 * 用户输入或课程包里的答案串可以嵌套乘方、连乘造出天文数字，同步计算会卡住整个服务。
 */
export const MAX_BITS = 8192
const LIMIT = 1n << BigInt(MAX_BITS)

function tooBig(): RangeError {
  return new RangeError('数太大，超出可核算的范围')
}

/** bigint 的二进制位数（绝对值） */
function bitLength(x: bigint): number {
  return x === 0n ? 0 : absB(x).toString(2).length
}

/** 由分子分母构造有理数（自动约分、分母转正）。分子或分母超过 MAX_BITS 位时抛 RangeError */
export function frac(n: bigint, d: bigint = 1n): Q {
  if (d === 0n) throw new RangeError('分母不能为 0')
  // 先查大小再约分：对天文数字做 gcd 本身就很慢
  if (n > LIMIT || n < -LIMIT || d > LIMIT || d < -LIMIT) throw tooBig()
  if (d < 0n) {
    n = -n
    d = -d
  }
  const g = gcd(n, d) // n = 0 时 g = d，结果为 0/1
  return g === 1n ? { n, d } : { n: n / g, d: d / g }
}

export const ZERO: Q = { n: 0n, d: 1n }
export const ONE: Q = { n: 1n, d: 1n }

function isQ(x: unknown): x is Q {
  return typeof x === 'object' && x !== null && typeof (x as Q).n === 'bigint' && typeof (x as Q).d === 'bigint'
}

/** 把十进制字面量（可带指数，如 "1.5e-7"）精确转成有理数 */
function parseDecimalLiteral(s: string): Q {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(s.trim())
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) throw new Error(`不是合法的数：${s}`)
  const sign = m[1] === '-' ? -1n : 1n
  const intPart = m[2] || '0'
  const fracPart = m[3] ?? ''
  const exp = m[4] ? Number(m[4]) : 0
  let n = BigInt(intPart + fracPart) * sign
  let d = 10n ** BigInt(fracPart.length)
  if (exp > 0) n *= 10n ** BigInt(exp)
  else if (exp < 0) d *= 10n ** BigInt(-exp)
  return frac(n, d)
}

/**
 * 转成有理数。接受：
 * - Rational 字符串："3"、"-1/2"、"0.25"，也接受表达式（"\frac{1}{2}"、"−3"、"2^3"）
 * - number：整数或有限小数（按十进制字面量精确转换，0.1 → 1/10）
 * - bigint
 * - 已经是 Q 时原样约分返回
 */
export function q(x: Rational | number | bigint | Q): Q {
  if (typeof x === 'bigint') return { n: x, d: 1n }
  if (typeof x === 'number') {
    if (!Number.isFinite(x)) throw new RangeError(`无法转成有理数：${x}`)
    if (Number.isInteger(x)) return { n: BigInt(x), d: 1n }
    return parseDecimalLiteral(String(x))
  }
  if (typeof x === 'string') return parseRational(x)
  if (isQ(x)) return frac(x.n, x.d)
  throw new TypeError('无法转成有理数')
}

/** 有理数 → Rational 字符串（"p" 或 "p/q"） */
export function qs(x: Q): Rational {
  return x.d === 1n ? x.n.toString() : `${x.n}/${x.d}`
}

export function qAdd(a: Q, b: Q): Q {
  if (a.d === b.d) return frac(a.n + b.n, a.d)
  return frac(a.n * b.d + b.n * a.d, a.d * b.d)
}
export function qSub(a: Q, b: Q): Q {
  if (a.d === b.d) return frac(a.n - b.n, a.d)
  return frac(a.n * b.d - b.n * a.d, a.d * b.d)
}
export function qMul(a: Q, b: Q): Q {
  if (a.n === 0n || b.n === 0n) return ZERO
  return frac(a.n * b.n, a.d * b.d)
}
export function qDiv(a: Q, b: Q): Q {
  if (b.n === 0n) throw new RangeError('除数不能为 0')
  return frac(a.n * b.d, a.d * b.n)
}
export function qNeg(a: Q): Q {
  return { n: -a.n, d: a.d }
}
export function qAbs(a: Q): Q {
  return a.n < 0n ? { n: -a.n, d: a.d } : a
}
export function qInv(a: Q): Q {
  return qDiv(ONE, a)
}
/** 整数次幂（指数绝对值不超过 256；结果位数先估算，超过 MAX_BITS 直接拒绝，不去真算） */
export function qPow(a: Q, e: number): Q {
  if (!Number.isInteger(e)) throw new RangeError('只支持整数次幂')
  if (Math.abs(e) > 256) throw new RangeError('指数太大')
  if (e < 0) return qInv(qPow(a, -e))
  if (e > 1 && Math.max(bitLength(a.n), bitLength(a.d)) * e > MAX_BITS + e) throw tooBig()
  const be = BigInt(e)
  return frac(a.n ** be, a.d ** be)
}
export function qEq(a: Q, b: Q): boolean {
  // 两边都已约分，直接比分子分母
  return a.n === b.n && a.d === b.d
}
export function qCmp(a: Q, b: Q): number {
  const l = a.n * b.d
  const r = b.n * a.d
  return l < r ? -1 : l > r ? 1 : 0
}
export function qIsZero(a: Q): boolean {
  return a.n === 0n
}
export function qIsInt(a: Q): boolean {
  return a.d === 1n
}
export function qSign(a: Q): -1 | 0 | 1 {
  return a.n < 0n ? -1 : a.n > 0n ? 1 : 0
}
export function qToNumber(a: Q): number {
  return Number(a.n) / Number(a.d)
}
/** 有理数 → LaTeX：整数原样，分数写成 \frac{p}{q}，负号提到前面 */
export function qToLatex(a: Q): string {
  if (a.d === 1n) return a.n.toString()
  const sign = a.n < 0n ? '-' : ''
  return `${sign}\\frac{${absB(a.n)}}{${a.d}}`
}

/* ============================== 表达式解析 ============================== */

/**
 * 数学输入的字符规范化：NFKC（全角转半角）、各种减号统一成 "-"、去掉 $、
 * 乘除号统一、去掉 LaTeX 的 \left \right 和间距命令。
 */
export function normalizeMathChars(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[−‒–—―﹘﹣－]/g, '-')
    .replace(/⁄/g, '/')
    .replace(/\$/g, '')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)(?![a-zA-Z])/g, '')
    .replace(/(?<!\\)\\[,;:! ]/g, ' ') // LaTeX 间距；不碰换行符 \\
    .replace(/\\(?:cdot|times|ast)(?![a-zA-Z])/g, '*')
    .replace(/\\div(?![a-zA-Z])/g, '/')
    .replace(/[×·•∙⋅]/g, '*')
    .replace(/÷/g, '/')
}

interface ExpressionOperations<T> {
  fromRational: (value: Q) => T
  asRational: (value: T) => Q | null
  add: (a: T, b: T) => T
  sub: (a: T, b: T) => T
  mul: (a: T, b: T) => T
  div: (a: T, b: T) => T
  neg: (a: T) => T
  pow: (a: T, e: number) => T
  euler?: T
}

// 有理数和含 e 的单项式共用运算符优先级、分式和括号的读法。
function parseExpression<T>(input: string, ops: ExpressionOperations<T>): T {
  const src = normalizeMathChars(input)
  let i = 0

  const skipWs = (): void => {
    while (i < src.length && /\s/.test(src[i])) i++
  }
  const peek = (): string | undefined => {
    skipWs()
    return src[i]
  }
  const fracCmd = (): string | null => {
    skipWs()
    const m = /^\\[dt]?frac(?![a-zA-Z])/.exec(src.slice(i))
    return m ? m[0] : null
  }
  const fail = (msg?: string): never => {
    const near = src.slice(i, i + 10)
    throw new Error(msg ?? (near ? `看不懂「${near}」附近的写法` : '表达式不完整'))
  }
  const expect = (ch: string): void => {
    if (peek() !== ch) fail(`缺少「${ch}」`)
    i++
  }

  function expr(): T {
    let v = term()
    for (;;) {
      const c = peek()
      if (c === '+') {
        i++
        v = ops.add(v, term())
      } else if (c === '-') {
        i++
        v = ops.sub(v, term())
      } else return v
    }
  }

  function term(): T {
    let v = unary()
    for (;;) {
      const c = peek()
      if (c === '*') {
        i++
        v = ops.mul(v, unary())
      } else if (c === '/') {
        i++
        v = ops.div(v, unary())
      } else if (c === '(' || c === '{' || c === '[' || fracCmd() || exponentialAdjacency(c)) {
        // 隐式乘法：2(3)、2\frac{1}{2}、2e^{-1}
        v = ops.mul(v, power())
      } else return v
    }
  }

  function exponentialAdjacency(next: string | undefined): boolean {
    if (ops.euler === undefined || next === undefined) return false
    if (next === 'e') return true
    if (!/[\d.]/.test(next)) return false
    // 如 e^{-3}3^2/2!。两个相邻的数字仍须用乘号隔开。
    let previous = i - 1
    while (previous >= 0 && /\s/.test(src[previous])) previous--
    return /[}\])e!]/.test(src[previous] ?? '')
  }

  function unary(): T {
    const c = peek()
    if (c === '-') {
      i++
      return ops.neg(unary())
    }
    if (c === '+') {
      i++
      return unary()
    }
    return power()
  }

  function power(): T {
    let base = primary()
    if (ops.euler !== undefined && peek() === '!') {
      const arg = ops.asRational(base)
      if (!arg || !qIsInt(arg)) return fail('阶乘只支持非负整数')
      i++
      base = ops.fromRational(factorial(Number(arg.n)))
    }
    if (peek() === '^') {
      i++
      const e = exponent()
      return ops.pow(base, e)
    }
    return base
  }

  function exponent(): number {
    const c = peek()
    let v: Q | null
    if (c === '{') {
      i++
      v = ops.asRational(expr())
      expect('}')
    } else if (c === '(') {
      i++
      v = ops.asRational(expr())
      expect(')')
    } else if (c === '-' || c === '+') {
      i++
      const inner = exponent()
      return c === '-' ? -inner : inner
    } else if (c !== undefined && /\d/.test(c)) {
      // 不带括号的指数取连续数字：学生手打 2^10 时指的是 1024
      const m = /^\d+/.exec(src.slice(i))!
      i += m[0].length
      v = { n: BigInt(m[0]), d: 1n }
    } else return fail('指数写法不对')
    if (!v || !qIsInt(v)) return fail('只支持整数次幂')
    return Number(v.n)
  }

  function fracArg(): T {
    skipWs()
    const c = src[i]
    if (c === '{') {
      i++
      const v = expr()
      expect('}')
      return v
    }
    if (c !== undefined && /\d/.test(c)) {
      i++
      return ops.fromRational(q(BigInt(c)))
    }
    return fail('\\frac 后面要跟 {分子}{分母}')
  }

  function primary(): T {
    const c = peek()
    if (c === '(' || c === '{' || c === '[') {
      const close = c === '(' ? ')' : c === '{' ? '}' : ']'
      i++
      const v = expr()
      expect(close)
      return v
    }
    const cmd = fracCmd()
    if (cmd) {
      i += cmd.length
      const num = fracArg()
      const den = fracArg()
      const rationalDen = ops.asRational(den)
      if (rationalDen && qIsZero(rationalDen)) fail('分母不能为 0')
      return ops.div(num, den)
    }
    if (ops.euler !== undefined && c === 'e') {
      i++
      return ops.euler
    }
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(i))
    if (m) {
      i += m[0].length
      return ops.fromRational(parseDecimalLiteral(m[0]))
    }
    return fail()
  }

  if (src.trim() === '') throw new Error('没有填写数值')
  const v = expr()
  skipWs()
  if (i < src.length) fail()
  return v
}

const rationalOperations: ExpressionOperations<Q> = {
  fromRational: (value) => value,
  asRational: (value) => value,
  add: qAdd,
  sub: qSub,
  mul: qMul,
  div: qDiv,
  neg: qNeg,
  pow: qPow,
}

/** 解析整数、小数、分式、括号和整数次幂组成的有理数表达式。 */
export function parseRational(input: string): Q {
  return parseExpression(input, rationalOperations)
}

export function factorial(n: number): Q {
  if (!Number.isInteger(n) || n < 0 || n > 256) throw new RangeError('阶乘只支持 0 至 256 的整数')
  let value = 1n
  for (let i = 2; i <= n; i++) value *= BigInt(i)
  return q(value)
}

/** 含 e 的单项式 c·e^k，系数为有理数，指数为整数。 */
type Exponential = { coefficient: Q; exponent: number }

function exponential(coefficient: Q, exponent: number): Exponential {
  if (Math.abs(exponent) > 256) throw new RangeError('指数太大')
  return { coefficient, exponent: qIsZero(coefficient) ? 0 : exponent }
}

function addExponential(a: Exponential, b: Exponential): Exponential {
  if (qIsZero(a.coefficient)) return b
  if (qIsZero(b.coefficient)) return a
  if (a.exponent !== b.exponent) throw new Error('只能合并 e 的同次幂')
  return exponential(qAdd(a.coefficient, b.coefficient), a.exponent)
}

const negExponential = (a: Exponential): Exponential => exponential(qNeg(a.coefficient), a.exponent)

const exponentialOperations: ExpressionOperations<Exponential> = {
  fromRational: (value) => exponential(value, 0),
  asRational: (value) => value.exponent === 0 ? value.coefficient : null,
  add: addExponential,
  sub: (a, b) => addExponential(a, negExponential(b)),
  mul: (a, b) => exponential(qMul(a.coefficient, b.coefficient), a.exponent + b.exponent),
  div: (a, b) => exponential(qDiv(a.coefficient, b.coefficient), a.exponent - b.exponent),
  neg: negExponential,
  pow: (a, e) => exponential(qPow(a.coefficient, e), a.exponent * e),
  euler: exponential(ONE, 1),
}

/** 精确解析泊松概率中的 e，支持同次幂合并、分式、整数次幂和阶乘。 */
export function parseExponential(input: string): Exponential {
  const s = input
    .replace(/\\(?:mathrm|text)\s*\{\s*e\s*\}/g, 'e')
    .replace(/\\operatorname\s*\{\s*exp\s*\}|\\exp\b|\bexp\b/g, 'e^')
  return parseExpression(s, exponentialOperations)
}

/** 尝试解析，失败返回 null */
export function tryParseRational(input: string): Q | null {
  try {
    return parseRational(input)
  } catch {
    return null
  }
}
