import type { AnswerSpec } from '../types.ts'
import { type CalculusVariable, normalizeCalculusNotation, parseCalculusExpression } from './calculus-expression.ts'
import { components, readExtrema, readPowerInterval } from './calculus2-answers.ts'
import { createRng } from './random.ts'
import { close, realEvaluator } from './verify-calculus.ts'
import { checkSecondOrder } from './verify-second-order.ts'
import type { VerifyResult } from './verify.ts'

type Title = '偏导数' | '梯度' | '全微分' | '正项级数' | '交错级数' | '幂级数收敛域' | '幂级数和函数' | '条件极值' | '二阶微分方程'

export function calculus2Answer(title: Title, answerContent: string, details?: string): { answer: AnswerSpec; answerContent: string } {
  const value = title + '：' + answerContent + (details ? '（' + details + '）' : '')
  return { answer: { type: 'text', value }, answerContent }
}

const parts = /^(偏导数|梯度|全微分|正项级数|交错级数|幂级数收敛域|幂级数和函数|条件极值|二阶微分方程)[:：]\s*([\s\S]+?)(?:（([^（）]+)）)?$/
type Scope = Partial<Record<CalculusVariable, number>>

function planePoints(seed: string): Scope[] {
  const rng = createRng('calculus-plane:' + seed)
  const points: Scope[] = [{ x: 0, y: 0, dx: 1, dy: 0 }, { x: 1, y: 0, dx: 0, dy: 1 }, { x: 0, y: 1, dx: 1, dy: 0 }]
  for (let i = 0; i < 16; i++) {
    points.push({ x: (i % 4) - 2 + rng.next(), y: Math.floor(i / 4) - 2 + rng.next(), dx: 4 * rng.next() - 2, dy: 4 * rng.next() - 2 })
  }
  return points
}

function intervalPoints(seed: string, details: string): Scope[] {
  const bounds = /^\$(-?\d+)<x<(-?\d+)\$$/.exec(details)
  if (!bounds) throw new Error('和函数标准答案缺少收敛区间')
  const lo = Number(bounds[1])
  const hi = Number(bounds[2])
  const rng = createRng('calculus-interval:' + seed)
  return [{ x: (lo + hi) / 2 }, ...Array.from({ length: 16 }, (_, i) => ({ x: lo + (hi - lo) * (i + 0.1 + 0.8 * rng.next()) / 16 }))]
}

function expressionMatch(expected: string, source: string, variables: CalculusVariable[], points: Scope[]): VerifyResult {
  if (source.includes('=') || source.includes('≈')) throw new Error('请填写所求量的式子')
  const reference = realEvaluator(parseCalculusExpression(expected, variables).node)
  const { node, normalized } = parseCalculusExpression(source, variables)
  const actual = realEvaluator(node)
  for (const point of points) {
    const a = actual(point)
    const b = reference(point)
    if (b === undefined) throw new Error('标准式在题设范围内没有有限实数值')
    if (a === undefined) return { ok: false, normalized, reason: '你的式子在题设范围内取不到有限实数' }
    if (!close(a, b)) return { ok: false, normalized, reason: '代入题设范围内的数值后，两式结果不同' }
  }
  return { ok: true, normalized }
}

/** 课堂独立短式沿用偏导数的双变量取点与容差；只比较双方解析器都能完整读出的式子。 */
export function verifyOralFormula(expected: string, source: string): VerifyResult | undefined {
  if (/[=≈]/u.test(expected + source) || !/[xy]/i.test(expected + source)) return
  try { return expressionMatch(expected, source, ['x', 'y'], planePoints(expected)) }
  catch { return }
}

function partialRhs(source: string, order: string): string {
  const i = source.indexOf('=')
  if (i < 0) return source
  const lhs = source.slice(0, i).replace(/\s/g, '').replace(/\(x,y\)$/, '')
    .replace(/\\partial/g, '∂').replace(/\^(?:\{2\}|\(2\))/g, '^2')
    .replace(/^\\[dt]?frac\{([^{}]+)\}\{([^{}]+)\}$/, '$1/$2').replace(/[{}]/g, '')
  const sub = /^[fz]'*_([xy]{1,2})$/.exec(lhs)?.[1]
  const fraction = /^∂(\^2)?[fz]\/∂([xy])(?:∂([xy]))?$/.exec(lhs)
  const actual = sub ?? (fraction && !!fraction[1] === !!fraction[3] ? (fraction[3] ?? '') + fraction[2] : '')
  if (order !== actual && !(order.length === 2 && order === [...actual].reverse().join(''))) {
    throw new Error('等号左边的偏导记号与所求量不同，也可以只填右边的式子')
  }
  return source.slice(i + 1)
}

function conclusion(source: string) {
  return source.replace(/\s|[。.!！]/g, '').replace(/^(?:该|此|原|这个)?(?:正项|交错)?级数/, '')
    .replace(/^[是为]/, '').replace(/(?:的|级数)$/, '')
    .replace(/^不收敛$/, '发散').replace(/^(绝对|条件)地收敛$/, '$1收敛')
}

export function verifyCalculus2Text(value: string, input: string): VerifyResult | null {
  const standard = parts.exec(value.trim())
  if (!standard) return null
  const [, title, body, details = ''] = standard
  // 旧资料也可使用相同的中文标题，只有生成器约定的答案格式才进入专用核对。
  if (title === '正项级数' || title === '交错级数') {
    if (!['收敛', '发散', '绝对收敛', '条件收敛'].includes(body)) return null
  } else if (!body.includes('$')) return null
  if (title === '二阶微分方程' && !details.startsWith('方程 $')) return null
  if (title === '幂级数和函数' && !details) return null
  if (input.length > 4000) return { ok: false, normalized: '', reason: '看不懂过长的答案，请只填写最后的结果', unreadable: true }
  const submitted = parts.exec(input.trim())
  const source = normalizeCalculusNotation(submitted?.[1] === title ? submitted[2] : input)
  const expected = normalizeCalculusNotation(body)
  const result = (normalized: string, ok: boolean, reason: string): VerifyResult => ok ? { ok, normalized } : { ok, normalized, reason }
  try {
    switch (title) {
      case '偏导数': {
        const order = /^f_\{([xy]+)\}=/.exec(expected)?.[1]
        if (!order) throw new Error('标准答案缺少偏导记号')
        return expressionMatch(partialRhs(expected, order), partialRhs(source, order), ['x', 'y'], planePoints(value))
      }
      case '全微分': {
        const differential = (s: string) => s.replace(/\\mathrm\s*d|\\text\{d\}/g, 'd').replace(/d\s+([xyzf])\b/g, 'd$1').replace(/^d[zf]\s*=\s*/i, '')
        return expressionMatch(differential(expected), differential(source), ['x', 'y', 'dx', 'dy'], planePoints(value))
      }
      case '梯度': {
        const gradient = (s: string) => components(s.replace(/^(?:(?:\\nabla|∇|grad)\s*f(?:\(x,\s*y\))?|梯度)\s*[=:]\s*/i, ''))
        const want = gradient(expected)
        const got = gradient(source)
        const points = planePoints(value)
        const pair = got.map((part, i) => expressionMatch(want[i], partialRhs(part, i === 0 ? 'x' : 'y'), ['x', 'y'], points))
        return result('(' + pair.map((part) => part.normalized).join(', ') + ')', pair.every((part) => part.ok), '请按顺序检查梯度的两个分量')
      }
      case '正项级数':
      case '交错级数': {
        const got = conclusion(source)
        const equivalent = title === '正项级数' && got === '绝对收敛' ? '收敛' : got
        return result(got, equivalent === expected, title === '交错级数' ? '请区分绝对收敛、条件收敛和发散' : '请再检查级数的敛散性')
      }
      case '幂级数收敛域': {
        const want = readPowerInterval(expected)
        const got = readPowerInterval(source)
        const normalized = `R=${got.radius}, ${got.domain}`
        if (want.radius !== got.radius) return result(normalized, false, '收敛半径不对')
        return result(normalized, want.domain === got.domain, '请检查收敛域的两个端点和开闭')
      }
      case '幂级数和函数': {
        const rhs = (s: string) => s.replace(/^(?:S(?:\(x\))?|和函数)\s*[=:]\s*/i, '')
        return expressionMatch(rhs(expected), rhs(source), ['x'], intervalPoints(value, details))
      }
      case '条件极值': {
        const want = readExtrema(expected)
        const got = readExtrema(source)
        const show = (item: typeof got.max) => `(${item.x},${item.y}), ${item.value}`
        const normalized = `最大 ${show(got.max)}; 最小 ${show(got.min)}`
        for (const kind of ['max', 'min'] as const) {
          const label = kind === 'max' ? '最大' : '最小'
          if (!close(got[kind].x, want[kind].x) || !close(got[kind].y, want[kind].y)) return result(normalized, false, label + '值点与约束下的结果不符')
          if (!close(got[kind].value, want[kind].value)) return result(normalized, false, label + '值与该点的函数值不符')
        }
        return { ok: true, normalized }
      }
      case '二阶微分方程': return checkSecondOrder(details, source)
    }
  } catch (error) {
    const hint = error instanceof Error ? error.message : '请检查答案的写法'
    return { ok: false, normalized: source, reason: '看不懂这个写法。' + hint, unreadable: true }
  }
  return null
}
