import { coefficientTerm as term, withConstant } from './calculus-expression.ts'
import { createRng, type Rng } from './random.ts'
import { q, qToLatex } from './rational.ts'
import { variantWithSteps } from './variants.ts'
import { calculusAnswer } from './verify-calculus.ts'
import { calculus2Answer } from './verify-calculus2.ts'

/** 三个导数来自同一个函数，两种模板的一阶与混合偏导都含变量。 */
function surface(rng: Rng) {
  const a = rng.int(1, 4)
  const b = rng.int(1, 3)
  const c = rng.int(1, 4)
  if (rng.chance(0.5)) {
    return {
      template: 'polynomial', fn: term(a, 'x^2y') + '+' + term(b, 'xy^2') + '+' + term(c, 'x'),
      fx: withConstant(term(2 * a, 'xy') + '+' + term(b, 'y^2'), c),
      fy: term(a, 'x^2') + '+' + term(2 * b, 'xy'),
      mixed: term(2 * a, 'x') + '+' + term(2 * b, 'y'),
    }
  }
  return {
    template: 'trigonometric', fn: term(a, '\\sin(xy)') + '+' + term(b, 'x^2') + '+' + term(c, 'y'),
    fx: term(a, 'y\\cos(xy)') + '+' + term(2 * b, 'x'),
    fy: withConstant(term(a, 'x\\cos(xy)'), c),
    mixed: term(a, '\\cos(xy)') + '-' + term(a, 'xy\\sin(xy)'),
  }
}

export function variantPartialDerivative(seed: number) {
  const rng = createRng('partial_derivative:' + seed)
  const { fn, fx, fy, mixed, template } = surface(rng)
  const order = rng.pick(['x', 'y', 'xy', 'yx'] as const)
  const first = order[0] === 'x' ? fx : fy
  const label = order.length === 1 ? '一阶偏导数' : '二阶混合偏导数'
  const subscript = `f_{${order}}`
  const answer = order.length === 1 ? first : mixed
  const other = order[0] === 'x' ? 'y' : 'x'
  return variantWithSteps('partial_derivative', seed, { fn, order, template }, {
    stem: `设 $f(x,y)=${fn}$，求${label} $${subscript}$。`,
    ...calculus2Answer('偏导数', `$${subscript}=${answer}$`),
    facts: [{ name: '固定的变量', value: `${other}=\\text{常数}` }, { name: '一阶偏导', value: `f_{${order[0]}}=${first}` },
      ...(order.length === 2 ? [{ name: '再求一次偏导', value: `${subscript}=${mixed}` }] : [])],
    steps: [`把 $${other}$ 当作常数，逐项对 $${order[0]}$ 求导。`,
      order.length === 1 ? `整理得到 $${subscript}=${first}$。` : `得到 $f_{${order[0]}}=${first}$ 后，再对 $${other}$ 求导，得 $${subscript}=${mixed}$。`],
  })
}

function firstPartials(fx: string, fy: string) {
  return [{ name: '对横坐标求偏导', value: 'f_x=' + fx }, { name: '对纵坐标求偏导', value: 'f_y=' + fy }]
}

export function variantTotalDifferential(seed: number) {
  const { template, fn, fx, fy } = surface(createRng('total_differential:' + seed))
  return variantWithSteps('total_differential', seed, { template, fn }, {
    stem: `设 $z=f(x,y)=${fn}$，求全微分 $\\mathrm{d}z$。`,
    ...calculus2Answer('全微分', `$\\mathrm{d}z=(${fx})\\,\\mathrm{d}x+(${fy})\\,\\mathrm{d}y$`),
    facts: firstPartials(fx, fy),
    steps: [`固定 $y$ 得 $f_x=${fx}$，固定 $x$ 得 $f_y=${fy}$。`,
      '两个偏导分别乘以对应变量的微分，再相加，即 $\\mathrm{d}z=f_x\\,\\mathrm{d}x+f_y\\,\\mathrm{d}y$。'],
  })
}

export function variantGradient(seed: number) {
  const { template, fn, fx, fy } = surface(createRng('gradient:' + seed))
  return variantWithSteps('gradient', seed, { template, fn }, {
    stem: `设 $f(x,y)=${fn}$，求梯度 $\\nabla f(x,y)$。按横、纵坐标的顺序写成一对分量。`,
    ...calculus2Answer('梯度', `$\\nabla f=(${fx},${fy})$`),
    facts: firstPartials(fx, fy),
    steps: [`分别固定另一个变量，得到 $f_x=${fx}$、$f_y=${fy}$。`, '把两个偏导依次放入向量 $\\nabla f=(f_x,f_y)$。'],
  })
}

export function variantDirectionalDerivative(seed: number) {
  const rng = createRng('directional_derivative:' + seed)
  const a = rng.int(1, 3)
  const b = rng.int(1, 3)
  const c = rng.int(1, 3)
  const x = rng.int(1, 2)
  const y = rng.int(1, 2)
  const gx = 2 * a * x + b * y
  const gy = b * x + 2 * c * y
  const [u, v] = rng.pick([[3, 4], [-4, 3], [2, -1], [-1, -2]].filter(([u, v]) => gx * u + gy * v !== 0 && gx * v !== gy * u))
  const squared = u * u + v * v
  const length = squared === 25 ? '5' : `\\sqrt{${squared}}`
  const dot = gx * u + gy * v
  const formula = squared === 25 ? qToLatex(q(`${dot}/5`)) : `\\frac{${dot}}{${length}}`
  const fn = term(a, 'x^2') + '+' + term(b, 'xy') + '+' + term(c, 'y^2')
  return variantWithSteps('directional_derivative', seed, { fn, x, y, u, v }, {
    stem: `求 $f(x,y)=${fn}$ 在点 $(${x},${y})$ 沿向量 $(${u},${v})$ 的方向导数。`,
    ...calculusAnswer({ kind: 'directional_derivative', formula }),
    facts: [{ name: '该点的梯度', value: `\\nabla f=(${gx},${gy})` }, { name: '方向的单位向量', value: `\\frac{1}{${length}}(${u},${v})` }],
    steps: [`在指定点计算两个偏导，得到梯度 $(${gx},${gy})$。`,
      `方向向量的长度是 $${length}$。用梯度与该向量的点积 $${dot}$ 除以长度，得 $${formula}$。`],
  })
}

export function variantDoubleIntegral(seed: number) {
  const rng = createRng('double_integral:' + seed)
  const region = rng.pick(['rectangle', 'x_simple', 'y_simple'] as const)
  const elementary = rng.chance(0.5)
  const [u, v] = region === 'y_simple' ? ['y', 'x'] : ['x', 'y']
  const L = rng.int(1, 3)
  const s = rng.int(1, 2)
  const k = rng.int(1, 3)
  const a = rng.int(1, 3)
  const b = rng.int(1, 3)
  const rect = region === 'rectangle'
  const upper = rect ? String(s + k) : withConstant(term(k, u), s)
  let integrand: string
  let inner: string
  let formula: string
  if (elementary) {
    integrand = `\\frac{${rect ? term(a, v) : a}}{1+${u}}`
    const coefficient = qToLatex(q(`${a * k * (2 * s + k)}/2`))
    inner = rect ? `\\frac{${coefficient}}{1+${u}}` : `\\frac{${term(a * k, u)}}{1+${u}}`
    const log = `\\ln(${L + 1})`
    formula = rect ? coefficient + log : term(a * k, `(${L}-${log})`)
  } else {
    integrand = term(a, u) + '+' + term(b, v)
    if (rect) {
      inner = term(a * k, u) + '+' + qToLatex(q(`${b * k * (2 * s + k)}/2`))
      formula = qToLatex(q(`${k * L * (a * L + b * (2 * s + k))}/2`))
    } else {
      inner = qToLatex(q(`${k * (2 * a + b * k)}/2`)) + u + '^2+' + term(b * s * k, u)
      formula = qToLatex(q(`${k * (2 * a + b * k) * L ** 3 + 3 * b * s * k * L ** 2}/6`))
    }
  }
  const bounds = `0\\le ${u}\\le ${L},\\quad ${s}\\le ${v}\\le ${upper}`
  const iterated = `\\int_0^{${L}}\\!\\int_{${s}}^{${upper}}(${integrand})\\,\\mathrm{d}${v}\\,\\mathrm{d}${u}`
  return variantWithSteps('double_integral', seed, { region, elementary, integrand, outer: u, upper, lower: s, end: L }, {
    stem: `区域 $D$ 满足 $${bounds}$。计算二重积分 $\\iint_D (${integrand})\\,\\mathrm{d}A$，写出精确值。`,
    ...calculusAnswer({ kind: 'double_integral', formula }),
    facts: [{ name: '按区域写累次积分', value: iterated }, { name: '内层积分的结果', value: inner }],
    steps: [`固定 $${u}$，先对 $${v}$ 从 $${s}$ 积到 $${upper}$，得到 $${inner}$。`,
      ...(elementary && !rect ? [`把 $${u}/(1+${u})$ 写成 $1-1/(1+${u})$。`] : []),
      `再对 $${u}$ 从 $0$ 积到 $${L}$，得 $${formula}$。`],
  })
}

export function variantLagrangeExtrema(seed: number) {
  const rng = createRng('lagrange_extrema:' + seed)
  const [u, v] = rng.pick([[1, 1], [1, 2], [2, 1]])
  const [i, j] = rng.shuffle([3, 4])
  const dx = i * rng.pick([-1, 1])
  const dy = j * rng.pick([-1, 1])
  const a = dx * v
  const b = dy * u
  const h = rng.int(-2, 2)
  const k = rng.int(-2, 2)
  const offset = rng.int(-2, 2)
  const fn = withConstant(term(a, 'x') + (b > 0 ? '+' : '') + term(b, 'y'), offset)
  const axis = (variable: string, center: number, scale: number) => {
    const square = (center ? `(${withConstant(variable, -center)})` : variable) + '^2'
    return scale === 1 ? square : `\\frac{${square}}{${scale ** 2}}`
  }
  const constraint = axis('x', h, u) + '+' + axis('y', k, v) + '=25'
  const point = (sign: number) => `(${h + sign * dx * u},${k + sign * dy * v})`
  const value = (sign: number) => a * h + b * k + offset + sign * 25 * u * v
  const multiplier = qToLatex(q(`${u * v}/2`))
  return variantWithSteps('lagrange_extrema', seed, { fn, a, b, offset, h, k, u, v }, {
    stem: `用拉格朗日乘数法求 $f(x,y)=${fn}$ 在约束 $${constraint}$ 下的最大值与最小值。分别写出点和值，如“最大点 $(x,y)$，最大值 $M$”。`,
    ...calculus2Answer('条件极值', `最大点 $${point(1)}$，最大值 $${value(1)}$；最小点 $${point(-1)}$，最小值 $${value(-1)}$`),
    facts: [{ name: '乘数方程', value: `${a}=\\frac{2\\lambda(${withConstant('x', -h)})}{${u ** 2}},\\quad ${b}=\\frac{2\\lambda(${withConstant('y', -k)})}{${v ** 2}}` },
      { name: '乘数', value: `\\lambda=\\pm ${multiplier}` }, { name: '候选点', value: `${point(1)},\\quad ${point(-1)}` }],
    steps: ['令目标函数的梯度等于约束左边的梯度乘以 $\\lambda$，联立原约束。',
      `把乘数方程解出的 $x,y$ 代入约束，得 $\\lambda=\\pm ${multiplier}$，对应 $${point(1)}$ 和 $${point(-1)}$。`,
      `约束曲线闭合有界，且曲线上的约束梯度处处非零。比较候选点的函数值 $${value(1)}$、$${value(-1)}$ 即可定出最大值和最小值。`],
  })
}
