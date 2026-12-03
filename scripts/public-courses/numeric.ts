/**
 * 数值核对（高数、概率论里模型起草的题）：用 mathjs 按题目的函数自己算一遍，和模型给的答案比。
 * - derivative：符号求导（可以求二阶），给了 at 就比那一点的导数值，否则在几个点上比导函数；
 * - antiderivative：把答案求导，和被积函数在几个点上比（只差常数也算对）；
 * - definite：复合辛普森公式数值积分（上限可以是 inf，按截断后不再变化为准）；
 * - limit：从两侧逼近（趋向无穷时取越来越大的 x），最后两次都和答案对得上才算；
 * - value：直接算式子的值。
 * 算不了（式子读不懂、出现复数、端点发散）返回 null，调用方当作「没法程序核对」，改走交叉核对。
 */
import { all, create, type MathNode } from 'mathjs'

const M = create(all, {})

export interface NumericCheck {
  kind: 'derivative' | 'antiderivative' | 'definite' | 'limit' | 'value'
  f: string
  a?: string
  b?: string
  at?: string
  to?: string
  order?: number
}

/** 模型写的式子 → mathjs 认的写法 */
export function normalizeExpr(s: string): string {
  return String(s)
    .trim()
    .replace(/\$/g, '')
    .replace(/[×·]/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/π/g, 'pi')
    .replace(/∞/g, 'Infinity')
    .replace(/\barc(sin|cos|tan)\b/g, 'a$1')
    .replace(/\bln\s*\(/g, 'log(')
    .replace(/\btg\b/g, 'tan')
    .replace(/\binf\b/gi, 'Infinity')
    .replace(/\s+/g, ' ')
}

function parse(s: string): MathNode | null {
  try {
    return M.parse(normalizeExpr(s))
  } catch {
    return null
  }
}

function real(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (v && typeof v === 'object' && 'toNumber' in v && typeof (v as { toNumber: unknown }).toNumber === 'function') {
    try {
      const n = (v as { toNumber(): number }).toNumber()
      return Number.isFinite(n) ? n : null
    } catch {
      return null
    }
  }
  return null
}

function evalAt(node: MathNode, x?: number): number | null {
  try {
    return real(node.compile().evaluate(x === undefined ? {} : { x }))
  } catch {
    return null
  }
}

/** 一个不含 x 的式子的值（读不懂、不是实数返回 null） */
export function valueOf(s: string | null | undefined): number | null {
  if (s === null || s === undefined || String(s).trim() === '') return null
  const n = parse(String(s))
  return n ? evalAt(n) : null
}

export function close(a: number, b: number, rel = 1e-6, abs = 1e-9): boolean {
  return Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)))
}

const POINTS = [0.37, 0.71, 1.13, 1.62, 2.29, 2.83, -0.53, -1.27, 3.41]

/** 两个含 x 的式子在几个点上相等（offset：允许差一个常数） */
function sameFunction(p: MathNode, q: MathNode, offset = false): boolean | null {
  const diffs: number[] = []
  for (const x of POINTS) {
    const a = evalAt(p, x)
    const b = evalAt(q, x)
    if (a === null || b === null) continue
    if (!offset && !close(a, b, 1e-6, 1e-8)) return false
    diffs.push(a - b)
  }
  if (diffs.length < 3) return null
  if (offset) return diffs.every((d) => close(d, diffs[0], 1e-6, 1e-7))
  return true
}

function derivativeOf(f: MathNode, order: number): MathNode | null {
  try {
    let d: MathNode = f
    for (let i = 0; i < order; i++) d = M.derivative(d, 'x')
    return d
  } catch {
    return null
  }
}

function simpson(f: MathNode, a: number, b: number, n = 4000): number | null {
  const h = (b - a) / n
  let s = 0
  for (let i = 0; i <= n; i++) {
    const y = evalAt(f, a + i * h)
    if (y === null) return null
    s += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * y
  }
  return (s * h) / 3
}

function integrate(f: MathNode, aStr: string, bStr: string): number | null {
  const a = valueOf(aStr)
  const bInf = /^\+?(inf|infinity|∞)$/i.test(bStr.trim())
  if (a === null) return null
  if (!bInf) {
    const b = valueOf(bStr)
    if (b === null) return null
    return simpson(f, a, b)
  }
  const r1 = simpson(f, a, a + 60, 24000)
  const r2 = simpson(f, a, a + 120, 48000)
  if (r1 === null || r2 === null || !close(r1, r2, 1e-7, 1e-9)) return null
  return r2
}

function limitOf(f: MathNode, to: string): number | null {
  const t = to.trim().replace(/\s/g, '')
  const seq = (xs: number[]) => xs.map((x) => evalAt(f, x))
  if (/^\+?(inf|infinity|∞)$/i.test(t) || /^-(inf|infinity|∞)$/i.test(t)) {
    const sign = t.startsWith('-') ? -1 : 1
    const v = seq([1e4, 1e5, 1e6].map((x) => sign * x))
    if (v.some((y) => y === null)) return null
    const [, b, c] = v as number[]
    return close(b, c, 2e-4, 1e-6) ? c : null
  }
  const side = t.endsWith('+') ? 1 : t.endsWith('-') ? -1 : 0
  const x0 = valueOf(side ? t.slice(0, -1) : t)
  if (x0 === null) return null
  const hs = [1e-3, 1e-4, 1e-5]
  const right = side >= 0 ? seq(hs.map((h) => x0 + h)) : []
  const left = side <= 0 ? seq(hs.map((h) => x0 - h)) : []
  const vals = [...right.slice(1), ...left.slice(1)]
  if (!vals.length || vals.some((y) => y === null)) return null
  const ys = vals as number[]
  return ys.every((y) => close(y, ys[0], 1e-3, 1e-5)) ? ys[ys.length - 1] : null
}

/** 答案写成了几位小数（查表、四舍五入）时允许的误差：最后一位的 0.6 个单位 */
function roundingTol(claim: string): number {
  const m = /^\s*-?\d*\.(\d+)\s*$/.exec(claim)
  return m ? 0.6 * 10 ** -m[1].length : 0
}

/** 物理量用题目的单位复算。分子热运动的能量可小到 10⁻²¹ 焦耳，舍入误差要随量级缩放。 */
export function checkQuantity(expression: string, claim: string): boolean | null {
  const expected = valueOf(expression)
  const actual = valueOf(claim)
  if (expected === null || actual === null) return null
  if (Math.sign(expected) !== Math.sign(actual)) return false
  const decimal = /^[+\-]?\d*\.(\d+)(?:e([+\-]?\d+))?$/i.exec(claim.trim())
  const lastPlace = decimal ? 10 ** (Number(decimal[2] ?? 0) - decimal[1].length) : 0
  return Math.abs(expected - actual) <= 0.5 * lastPlace + 1e-8 * Math.abs(expected)
}

/**
 * 按 check 核对 claim（模型给的答案：数，或含 x 的式子）。
 * true 对上了；false 算出来和答案不一样；null 程序算不了（不当作错，改走交叉核对）。
 */
export function checkNumeric(c: NumericCheck, claim: string): boolean | null {
  const f = parse(c.f)
  if (!f) return null
  switch (c.kind) {
    case 'value': {
      const a = evalAt(f)
      const b = valueOf(claim)
      return a === null || b === null ? null : close(a, b, 1e-6, Math.max(1e-9, roundingTol(claim)))
    }
    case 'derivative': {
      const d = derivativeOf(f, Math.min(12, Math.max(1, c.order ?? 1)))
      if (!d) return null
      if (c.at !== undefined && c.at !== null && String(c.at).trim() !== '') {
        const x = valueOf(c.at)
        const b = valueOf(claim)
        if (x === null || b === null) return null
        const a = evalAt(d, x)
        return a === null ? null : close(a, b, 1e-6, Math.max(1e-9, roundingTol(claim)))
      }
      const q = parse(claim)
      return q ? sameFunction(d, q) : null
    }
    case 'antiderivative': {
      const q = parse(claim)
      const dq = q ? derivativeOf(q, 1) : null
      return dq ? sameFunction(dq, f) : null
    }
    case 'definite': {
      if (c.a === undefined || c.b === undefined) return null
      const a = integrate(f, String(c.a), String(c.b))
      const b = valueOf(claim)
      return a === null || b === null ? null : close(a, b, 1e-5, Math.max(1e-7, roundingTol(claim)))
    }
    case 'limit': {
      if (c.to === undefined) return null
      const a = limitOf(f, String(c.to))
      const b = valueOf(claim)
      return a === null || b === null ? null : close(a, b, 2e-3, Math.max(1e-5, roundingTol(claim)))
    }
  }
  return null
}

/** 两个答案（都是数）对不对得上：概率题查表的值允许千分之一左右的出入 */
export function sameValue(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const x = valueOf(a)
  const y = valueOf(b)
  if (x === null || y === null) return null
  return close(x, y, 2e-3, 6e-4)
}

/** 两个含 x 的式子是不是同一个函数（offset：允许差常数，不定积分用） */
export function sameExpr(a: string, b: string, offset = false): boolean | null {
  const p = parse(a)
  const q = parse(b)
  if (!p || !q) return null
  return sameFunction(p, q, offset)
}
