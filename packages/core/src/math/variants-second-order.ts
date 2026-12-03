import { coefficientTerm as term, withConstant } from './calculus-expression.ts'
import { createRng } from './random.ts'
import { variantWithSteps } from './variants.ts'
import { calculus2Answer } from './verify-calculus2.ts'

function signedTerm(n: number, body: string) {
  return (n > 0 ? '+' : '') + term(n, body)
}

export function variantSecondOrderOde(seed: number) {
  const rng = createRng('second_order_ode:' + seed)
  const roots = rng.pick(['distinct', 'repeated', 'complex'] as const)
  const initial = rng.chance(0.5)
  const forced = rng.chance(0.5)
  const r = rng.pick([-2, -1, 1, 2])
  const s = roots === 'distinct' ? r + Math.sign(r) * rng.int(1, 2) : r
  const w = rng.int(1, 2)
  const p = -(r + s)
  const q = r * s + (roots === 'complex' ? w ** 2 : 0)
  const exponential = (k: number) => `e^{${term(k, 'x')}}`
  const E = exponential(r)
  const [first, second] = roots === 'distinct' ? [E, exponential(s)]
    : roots === 'repeated' ? [E, 'x' + E] : [E + `\\cos(${term(w, 'x')})`, E + `\\sin(${term(w, 'x')})`]
  const rootText = roots === 'distinct' ? `r_1=${r},\\quad r_2=${s}`
    : roots === 'repeated' ? `r_1=r_2=${r}` : `r_{1,2}=${r}\\pm ${term(w, 'i')}`
  // 先选非零基解系数与一个一次特解，再从解生成方程右边和初值。
  const a = rng.pick([-2, -1, 1, 2])
  const b = rng.pick([-2, -1, 1, 2])
  const d = forced ? rng.pick([-2, -1, 1, 2]) : 0
  const k = forced ? rng.int(1, 3) : 0
  const particular = forced ? withConstant(term(d, 'x'), k) : '0'
  const forcing = forced ? withConstant(term(q * d, 'x'), p * d + q * k) : '0'
  const y0 = a + (roots === 'distinct' ? b : 0) + k
  const slope0 = a * r + b * (roots === 'distinct' ? s : roots === 'repeated' ? 1 : w) + d
  const equation = "y''" + signedTerm(p, "y'") + signedTerm(q, 'y') + '=' + forcing
  const condition = `y(0)=${y0},\\quad y'(0)=${slope0}`
  const extra = forced ? signedTerm(d, 'x') + '+' + k : ''
  const formula = 'y=' + (initial ? term(a, first) + signedTerm(b, second) : `C_1${first}+C_2${second}`) + extra
  const details = `方程 $${equation}$` + (initial ? `，初值 $${condition}$` : '')
  const task = initial ? `满足 $${condition}$ 的特解` : '的通解，任意常数可写 $C_1,C_2$'
  return variantWithSteps('second_order_ode', seed, { roots, p, q, forcing, initial, y0, slope0 }, {
    stem: `求二阶常系数${forced ? '非齐次' : '齐次'}线性微分方程 $${equation}$ ${task}。`,
    ...calculus2Answer('二阶微分方程', `$${formula}$`, details),
    facts: [{ name: '特征方程', value: withConstant('r^2' + signedTerm(p, 'r'), q) + '=0' },
      { name: '特征方程的根', value: rootText }, { name: '两个线性无关的解', value: `${first},\\quad ${second}` },
      ...(forced ? [{ name: '一个非齐次特解', value: `y_p=${particular}` }] : [])],
    steps: [`解特征方程得 $${rootText}$，对应的两个线性无关的解是 $${first}$ 和 $${second}$。`,
      ...(forced ? [`设一次特解 $y_p=mx+n$，代回比较系数得 $m=${d},\\ n=${k}$，把它加到齐次通解上。`] : []),
      initial ? `代入两个初值，解出两项的系数分别为 $${a},${b}$，故 $${formula}$。` : `给两个基解分别配上任意常数，得到 $${formula}$。`],
  })
}
