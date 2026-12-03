import type { MathNode } from 'mathjs'
import { coefficientTerm as term, differentiateCalculus as diff, parseCalculusExpression, withConstant as shift } from './calculus-expression.ts'
import { createRng } from './random.ts'
import type { Rng } from './random.ts'
import { type Q, ZERO, q, qAbs, qAdd, qDiv, qEq, qIsZero, qNeg, qToLatex } from './rational.ts'
import type { StepFact } from './steps.ts'
import { variantWithSteps } from './variants.ts'
import { calculusAnswer, calculusDomainLatex } from './verify-calculus.ts'
import type { CalculusDomain } from './verify-calculus.ts'

const expression = (source: string): MathNode => parseCalculusExpression(source, ['x', 'y', 'C']).node
const plain = (node: MathNode): string => node.toString({ implicit: 'show' })
const latex = (node: MathNode): string => node.toTex({ parenthesis: 'auto', implicit: 'hide' }).trim()
  .replace(/\\(sin|cos|tan)\^\{-1\}/g, '\\arc$1')
  .replace(/\\mathrm\{C\}/g, 'C')
  .replace(/~\s*/g, '\\,')
  .replace(/\{ +/g, '{')
const tex = (source: string): string => latex(expression(source))
const domainNote = (domain: CalculusDomain | undefined): string => domain ? '（$' + calculusDomainLatex(domain) + '$）' : ''

const DERIVATIVE_TEMPLATES = ['polynomial', 'power', 'product', 'quotient', 'chain_trig', 'chain_log', 'chain_arctan', 'second'] as const

interface DerivativeTemplate {
  source: string
  order?: 2
  domain?: CalculusDomain
  facts: StepFact[]
  steps: string[]
}

function binaryDerivative(operator: '*' | '/', left: string, right: string): DerivativeTemplate {
  const u = expression(left)
  const v = expression(right)
  const values = 'u=' + latex(u) + ',\\quad v=' + latex(v)
  const slopes = "u'=" + latex(diff(u)) + ",\\quad v'=" + latex(diff(v))
  const rule = operator === '*' ? "u'v+uv'" : "\\frac{u'v-uv'}{v^2}"
  return {
    source: `(${left})${operator}(${right})`,
    facts: [{ name: '两个函数', value: values }, { name: '分别求导', value: slopes }, { name: '求导公式', value: "f'(x)=" + rule }],
    steps: [
      `分别令 $${values}$，求得 $${slopes}$。`,
      `使用${operator === '*' ? '乘积' : '商'}的求导法则 $f'(x)=${rule}$，将各项代入。`,
    ],
  }
}

const OUTER_FUNCTIONS = {
  sin: { value: '\\sin u', slope: '\\cos u' },
  log: { value: '\\ln u', slope: '\\frac{1}{u}' },
  atan: { value: '\\arctan u', slope: '\\frac{1}{1+u^2}' },
} as const

function chainDerivative(fn: keyof typeof OUTER_FUNCTIONS, inner: string): DerivativeTemplate {
  const u = expression(inner)
  const inside = String.raw`u=${latex(u)},\quad u'=${latex(diff(u))}`
  const outer = OUTER_FUNCTIONS[fn]
  const outside = `g'(u)=${outer.slope}`
  return {
    source: `${fn}(${inner})`,
    facts: [{ name: '内层函数及其导数', value: inside }, { name: '外层函数的导数', value: outside }],
    steps: [
      `令 $${inside}$，外层函数为 $g(u)=${outer.value}$，故 $${outside}$。`,
      "按链式法则计算 $f'(x)=g'(u)u'$。",
    ],
  }
}

function derivativeTemplate(
  template: (typeof DERIVATIVE_TEMPLATES)[number], a: number, b: number, n: number,
): DerivativeTemplate {
  switch (template) {
    case 'polynomial':
      return {
        source: term(a, 'x^' + n) + '-' + term(b, 'x^2') + '+x',
        facts: [{ name: '幂函数求导法则', value: "(x^n)'=nx^{n-1}" }],
        steps: ['对各项分别使用幂函数求导法则，再把各项导数相加。'],
      }
    case 'power':
      return {
        source: term(a, 'x^(' + n + '/2)') + '+' + b + '/x',
        domain: { above: 0 },
        facts: [{ name: '幂函数求导法则', value: "(x^r)'=rx^{r-1}" }, { name: '倒数项的指数', value: 'x^{-1}' }],
        steps: ['将倒数项写成 $' + b + 'x^{-1}$，对两个幂函数逐项求导。'],
      }
    case 'product':
      return binaryDerivative('*', 'x^2+' + term(a, 'x'), 'e^(' + term(b, 'x') + ')')
    case 'quotient':
      return { ...binaryDerivative('/', term(a, 'x^2') + '+' + b, 'x+' + n), domain: { except: -n } }
    case 'chain_trig':
      return chainDerivative('sin', term(a, 'x^2') + '+' + term(b, 'x'))
    case 'chain_log':
      return chainDerivative('log', 'x^2+' + a)
    case 'chain_arctan':
      return chainDerivative('atan', term(a, 'x') + '-' + b)
    case 'second':
      return {
        source: term(a, 'x^4') + '+' + term(b, 'cos(' + term(n, 'x') + ')'),
        order: 2,
        facts: [{ name: '三角项的内层函数及其导数', value: 'u=' + n + "x,\\quad u'=" + n }],
        steps: ['先对多项式项和余弦项分别求导，余弦项需要乘以内层函数的导数。'],
      }
  }
}

export function variantDerivative(seed: number) {
  const rng = createRng('derivative:' + seed)
  const template = rng.pick(DERIVATIVE_TEMPLATES)
  const powers = template === 'power' ? [3, 5] : template === 'polynomial' ? [3, 4, 5] : [2, 3, 4, 5]
  const { source, order = 1, domain, facts, steps } = derivativeTemplate(
    template, rng.int(2, 4), rng.int(2, 4), rng.pick(powers),
  )
  const fn = expression(source)
  const first = diff(fn)
  const solved = order === 2 ? diff(first) : first
  const symbol = order === 2 ? "f''(x)" : "f'(x)"
  const formula = `${symbol}=${latex(solved)}`
  if (order === 2) {
    facts.push({ name: '一阶导数', value: `f'(x)=${latex(first)}` })
    steps.push(`先得 $f'(x)=${latex(first)}$，再对这个结果求导。`)
  }
  return variantWithSteps('derivative', seed, { template, order, expression: plain(fn), domain }, {
    stem: `设函数 $f(x)=${latex(fn)}$${domainNote(domain)}，求${order === 2 ? '二阶' : ''}导数 $${symbol}$．`,
    ...calculusAnswer({ kind: 'derivative', formula, domain }),
    facts: [...facts, { name: '所求导数', value: formula }],
    steps: [...steps, `整理得 $${formula}$。`],
  })
}

const INTEGRAL_TEMPLATES = ['substitution', 'parts', 'partial_fractions', 'arctan', 'radical'] as const

interface ExactTerm {
  coefficient: Q
  factor?: string
}

/** 模板在端点只产生有理数、根式、自然对数、e 的幂或 π，合并相同的因子。 */
function exactSum(terms: ExactTerm[]): string {
  const coefficients = new Map<string, Q>()
  for (const { coefficient, factor = '' } of terms) coefficients.set(factor, qAdd(coefficients.get(factor) ?? ZERO, coefficient))
  let value = ''
  for (const [factor, coefficient] of coefficients) {
    if (qIsZero(coefficient)) continue
    const magnitude = qAbs(coefficient)
    const sign = coefficient.n < 0n ? '-' : value ? '+' : ''
    value += sign + (factor && qEq(magnitude, q(1)) ? '' : qToLatex(magnitude)) + factor
  }
  return value || '0'
}

function radicalTerm(coefficient: number, radicand: number): ExactTerm {
  let root = Math.floor(Math.sqrt(radicand))
  while (radicand % (root * root) !== 0) root--
  const remaining = radicand / (root * root)
  return { coefficient: q(coefficient * root), factor: remaining === 1 ? '' : '\\sqrt{' + remaining + '}' }
}

interface IntegralTemplate {
  primitive: string
  /** 分式先合并再出题，讲解时按分母的幂拆开。 */
  combinedIntegrand?: string
  domain?: CalculusDomain
  bounds: [number, number]
  at(x: number): ExactTerm[]
  facts: StepFact[]
  steps: string[]
}

function integralTemplate(template: (typeof INTEGRAL_TEMPLATES)[number], rng: Rng): IntegralTemplate {
  const a = rng.int(2, 4)
  const shiftBy = rng.int(1, 3)
  switch (template) {
    case 'substitution': {
      const n = rng.int(2, 3)
      const start = rng.int(0, 1)
      const u = 'x^2+' + shiftBy
      return {
        primitive: '(' + u + ')^' + n + '/' + n,
        bounds: [start, start + 1],
        at: (x) => [{ coefficient: qDiv(q((x * x + shiftBy) ** n), q(n)) }],
        facts: [{ name: '换元', value: 'u=' + u + ',\\quad \\mathrm du=2x\\,\\mathrm dx' }],
        steps: ['令 $u=' + u + '$，则 $\\mathrm du=2x\\,\\mathrm dx$，所积的幂换成 $u^{' + (n - 1) + '}$。'],
      }
    }
    case 'parts':
      return {
        primitive: term(a, '(x-1)e^x'),
        bounds: [rng.int(0, 1), 2],
        at: (x) => [{ coefficient: q(a * (x - 1)), factor: x === 0 ? '' : 'e^{' + x + '}' }],
        facts: [{ name: '分部积分的选择', value: 'u=' + a + 'x,\\quad \\mathrm dv=e^x\\,\\mathrm dx' }],
        steps: ['取 $u=' + a + 'x$，$\\mathrm dv=e^x\\,\\mathrm dx$，则 $\\mathrm du=' + a + '\\,\\mathrm dx$、$v=e^x$。由分部积分公式得 $' + a + 'xe^x-' + a + 'e^x$。'],
      }
    case 'partial_fractions': {
      const b = rng.int(1, 3)
      const denominator = 'x+' + shiftBy
      return {
        primitive: term(a, 'log(abs(' + denominator + '))') + '-' + b + '/(' + denominator + ')',
        combinedIntegrand: `(${a}x+${a * shiftBy + b})/(${denominator})^2`,
        domain: { except: -shiftBy },
        bounds: [1 - shiftBy, rng.int(2, 3) - shiftBy],
        at: (x) => {
          const v = x + shiftBy
          return [
            { coefficient: v === 1 ? ZERO : q(a), factor: '\\ln ' + v },
            { coefficient: qDiv(q(-b), q(v)) },
          ]
        },
        facts: [{ name: '有理分式的两项', value: '\\frac{' + a + '}{' + denominator + '}+\\frac{' + b + '}{(' + denominator + ')^2}' }],
        steps: [String.raw`把分子写成 $${a}(${denominator})+${b}$，按分母的幂分开积分。一次倒数的积分为 $\ln|${denominator}|$，二次倒数的积分为 $-\frac{1}{${denominator}}$。`],
      }
    }
    case 'arctan': {
      const start = rng.int(-1, 0)
      const end = start === 0 ? 1 : rng.int(0, 1)
      return {
        primitive: term(a, 'atan(x)'),
        bounds: [start, end],
        at: (x) => [{ coefficient: qDiv(q(a * x), q(4)), factor: '\\pi' }],
        facts: [{ name: '反正切函数的导数', value: "(\\arctan x)'=\\frac{1}{1+x^2}" }],
        steps: ['提取常系数 $' + a + '$，利用反正切函数的导数公式求原函数。'],
      }
    }
    case 'radical': {
      const base = 'x+' + shiftBy
      return {
        primitive: term(a, 'sqrt(' + base + ')'),
        domain: { above: -shiftBy },
        bounds: [1 - shiftBy, rng.pick([2, 3, 4, 8]) - shiftBy],
        at: (x) => [radicalTerm(a, x + shiftBy)],
        facts: [{ name: '换元后的幂', value: 'u=' + base + ',\\quad u^{-1/2}=\\frac{1}{\\sqrt u}' }],
        steps: ['令 $u=' + base + '$，对 $u^{-1/2}$ 积分得到 $2\\sqrt u$，再乘以系数 $' + qToLatex(qDiv(q(a), q(2))) + '$。'],
      }
    }
  }
}

function integral(seed: number, family: 'indefinite_integral' | 'definite_integral') {
  const rng = createRng(family + ':' + seed)
  const template = rng.pick(INTEGRAL_TEMPLATES)
  const question = integralTemplate(template, rng)
  const primitive = expression(question.primitive)
  const derived = diff(primitive)
  const integrand = question.combinedIntegrand ? expression(question.combinedIntegrand) : derived
  return {
    ...question, primitiveLatex: latex(primitive), integrandLatex: latex(integrand),
    params: { template, primitive: plain(primitive), integrand: plain(integrand), domain: question.domain },
  }
}

export function variantIndefiniteIntegral(seed: number) {
  const { params, integrandLatex, primitiveLatex, domain, facts, steps } = integral(seed, 'indefinite_integral')
  const formula = primitiveLatex + '+C'
  return variantWithSteps('indefinite_integral', seed, params, {
    stem: String.raw`计算不定积分 $\displaystyle\int ${integrandLatex}\,\mathrm dx$${domainNote(domain)}．`,
    ...calculusAnswer({ kind: 'indefinite_integral', formula, integrand: integrandLatex, domain }),
    facts: [...facts, { name: '一个原函数', value: 'F(x)=' + primitiveLatex }],
    steps: [...steps, `写成关于 $x$ 的式子并加上任意常数，得 $${formula}$。`],
  })
}

export function variantDefiniteIntegral(seed: number) {
  const { params, bounds: [a, b], at, integrandLatex, primitiveLatex, facts, steps } = integral(seed, 'definite_integral')
  const lower = at(a)
  const upper = at(b)
  const formula = exactSum([...upper, ...lower.map(({ coefficient, factor }) => ({ coefficient: qNeg(coefficient), factor }))])
  const values = String.raw`F(${a})=${exactSum(lower)},\quad F(${b})=${exactSum(upper)}`
  return variantWithSteps('definite_integral', seed, { ...params, a, b }, {
    stem: String.raw`计算定积分 $\displaystyle\int_{${a}}^{${b}} ${integrandLatex}\,\mathrm dx$．`,
    ...calculusAnswer({ kind: 'definite_integral', formula }),
    facts: [...facts, { name: '一个原函数', value: 'F(x)=' + primitiveLatex }, { name: '原函数的端点值', value: values }],
    steps: [
      ...steps,
      `取原函数 $F(x)=${primitiveLatex}$，代入上下限得 $${values}$。`,
      `由牛顿－莱布尼茨公式得到 $F(${b})-F(${a})=${formula}$。`,
    ],
  })
}

const LIMIT_TEMPLATES = ['sine', 'exponential', 'equivalent_log', 'equivalent_cosine', 'lhopital', 'rational_infinity'] as const

interface LimitTemplate {
  approach: string
  expression: string
  formula: string
  fact: StepFact
  step: string
}

function limitTemplate(template: (typeof LIMIT_TEMPLATES)[number], a: number, b: number, n: number): LimitTemplate {
  const quotient = qToLatex(qDiv(q(a), q(b)))
  const squareHalf = qToLatex(qDiv(q(a * a), q(2)))
  const bx = term(b, 'x')
  switch (template) {
    case 'sine':
      return {
        approach: '0',
        expression: String.raw`\frac{\sin(${a}x)}{\sin(${bx})}`,
        formula: quotient,
        fact: { name: '拆出第一个重要极限', value: String.raw`\frac{${a}}{${b}}\frac{\sin(${a}x)}{${a}x}\frac{${bx}}{\sin(${bx})}` },
        step: String.raw`将分式改写为 $${a}/${b}$ 乘上两个因子。由 $\lim_{t\to0}\sin(t)/t=1$，这两个因子的极限都是 $1$。`,
      }
    case 'exponential':
      return {
        approach: '0',
        expression: String.raw`(1+${a}x)^{\frac{${b}}{x}}`,
        formula: `e^{${a * b}}`,
        fact: { name: '拆出第二个重要极限', value: String.raw`\bigl((1+${a}x)^{\frac{1}{${a}x}}\bigr)^{${a * b}}` },
        step: String.raw`令 $t=${a}x$，由 $\lim_{t\to0}(1+t)^{1/t}=e$，再取 $${a * b}$ 次幂。`,
      }
    case 'equivalent_log':
      return {
        approach: '0',
        expression: String.raw`\frac{\ln(1+${a}x)}{e^{${bx}}-1}`,
        formula: quotient,
        fact: { name: '分子与分母的等价无穷小', value: String.raw`\ln(1+${a}x)\sim ${a}x,\quad e^{${bx}}-1\sim ${bx}` },
        step: String.raw`当 $x\to0$ 时，分子与 $${a}x$ 等价，分母与 $${bx}$ 等价。求两者的比值即可。`,
      }
    case 'equivalent_cosine':
      return {
        approach: '0',
        expression: String.raw`\frac{1-\cos(${a}x)}{x^2}`,
        formula: squareHalf,
        fact: { name: '分子的等价无穷小', value: String.raw`1-\cos(${a}x)\sim \frac{(${a}x)^2}{2}` },
        step: String.raw`由 $1-\cos t\sim t^2/2$ 得分子与 $(${a}x)^2/2$ 等价，约去 $x^2$。`,
      }
    case 'lhopital': {
      const first = String.raw`\frac{${a}(e^{${a}x}-1)}{2x}`
      const second = String.raw`\frac{${a * a}e^{${a}x}}{2}`
      return {
        approach: '0',
        expression: String.raw`\frac{e^{${a}x}-1-${a}x}{x^2}`,
        formula: squareHalf,
        fact: { name: '两次分别对分子和分母求导', value: String.raw`${first}\ \longrightarrow\ ${second}` },
        step: `原式为 $0/0$ 型，使用洛必达法则得 $${first}$ 的极限。它仍是 $0/0$ 型，再用一次法则得 $${second}$ 的极限。`,
      }
    }
    case 'rational_infinity':
      return {
        approach: '+\\infty',
        expression: String.raw`\frac{${term(a, 'x^{' + n + '}')}+2x-1}{${term(b, 'x^{' + n + '}')}-3x^{${n - 1}}+2}`,
        formula: quotient,
        fact: { name: '同除以最高次幂', value: String.raw`\frac{${a}+2/x^{${n - 1}}-1/x^{${n}}}{${b}-3/x+2/x^{${n}}}` },
        step: String.raw`分子、分母同时除以 $x^{${n}}$。当 $x\to+\infty$ 时，所有含 $1/x$ 或更高次倒数的项都趋于零。`,
      }
  }
}

export function variantLimit(seed: number) {
  const rng = createRng('limit:' + seed)
  const template = rng.pick(LIMIT_TEMPLATES)
  const a = rng.int(2, 3)
  const b = template === 'exponential' ? rng.int(1, 2) : rng.pick([1, 2, 3, 4, 5].filter((v) => v !== a))
  const n = rng.int(2, 4)
  const question = limitTemplate(template, a, b, n)
  return variantWithSteps('limit', seed, { template, a, b, n }, {
    stem: String.raw`计算极限 $\displaystyle\lim_{x\to ${question.approach}}${question.expression}$．`,
    ...calculusAnswer({ kind: 'limit', formula: question.formula }),
    facts: [question.fact, { name: '极限值', value: question.formula }],
    steps: [question.step, `所以所求极限为 $${question.formula}$。`],
  })
}

interface OdeTemplate {
  equation: string
  rhs: string
  exponent: string
  exponentAt(x: number): number
  base?: string
  baseAt(x: number): number
  facts: StepFact[]
  steps: string[]
}

function separableOde(rng: Rng): OdeTemplate {
  const a = rng.pick([-3, -2, -1, 1, 2, 3])
  const power = rng.int(1, 2)
  const exponent = term(a, power === 1 ? 'x' : 'x^2')
  const slope = power === 1 ? String(a) : term(2 * a, 'x')
  const rhs = power === 1 ? term(a, 'y') : slope + 'y'
  return {
    equation: `y'=${rhs}`,
    rhs,
    exponent,
    exponentAt: (x) => a * x ** power,
    baseAt: () => 0,
    facts: [
      { name: '分离变量后', value: String.raw`\frac{\mathrm dy}{y}=${slope}\,\mathrm dx\quad(y\ne 0)` },
      { name: '对方程两边积分', value: String.raw`\ln|y|=${exponent}+C_0` },
    ],
    steps: [
      String.raw`在 $y\ne 0$ 时分离变量，得 $\mathrm dy/y=${slope}\,\mathrm dx$。两边积分得到 $\ln|y|=${exponent}+C_0$。`,
      String.raw`取指数并把正负号与积分常数并入 $C$。再并入零解，$C$ 可取任意实数。`,
    ],
  }
}

function linearOde(rng: Rng): OdeTemplate {
  const p = rng.int(1, 3)
  const a = rng.int(1, 3)
  const b = rng.int(1, 3)
  const base = term(a, 'x^2') + '+' + term(b, 'x')
  // 先选特解 g，再计算题设右端 g' + p g。
  const forcing = term(p * a, 'x^2') + '+' + term(2 * a + p * b, 'x') + '+' + b
  const factor = `e^{${term(p, 'x')}}`
  return {
    equation: `y'+${term(p, 'y')}=${forcing}`,
    rhs: `${forcing}-${term(p, 'y')}`,
    exponent: term(-p, 'x'),
    exponentAt: (x) => -p * x,
    base,
    baseAt: (x) => a * x * x + b * x,
    facts: [
      { name: '积分因子', value: factor },
      { name: '乘积分因子后的方程', value: `(${factor}y)'=${factor}(${forcing})` },
      { name: '一个多项式特解', value: `g(x)=${base}` },
    ],
    steps: [
      `两边乘以积分因子 $${factor}$，整理为 $(${factor}y)'=${factor}(${forcing})$。`,
      `令 $g(x)$ 为二次多项式，比较 $g'+${term(p, 'g')}=${forcing}$ 两边的系数，得 $g(x)=${base}$。`,
      `右边正是 $(${factor}g(x))'$。积分后再除以 $${factor}$，得到通解。`,
    ],
  }
}

export function variantFirstOrderOde(seed: number) {
  const rng = createRng('first_order_ode:' + seed)
  const template = rng.pick(['separable', 'linear'] as const)
  const question = template === 'separable' ? separableOde(rng) : linearOde(rng)
  const { base, exponent, exponentAt } = question
  const initial = rng.chance(0.5) ? rng.int(-1, 1) : undefined
  const general = `y=${base ? base + '+' : ''}Ce^{${exponent}}`
  let formula = general
  let condition: { x: number; y: number } | undefined
  const facts = [...question.facts, { name: '通解', value: general }]
  const steps = [...question.steps, `于是通解为 $${general}$。`]
  if (initial !== undefined) {
    const offset = rng.pick([-3, -2, 2, 3])
    condition = { x: initial, y: question.baseAt(initial) + offset }
    const exponentValue = exponentAt(initial)
    const constant = exponentValue === 0 ? String(offset) : term(offset, `e^{${-exponentValue}}`)
    const part = term(Math.abs(offset), `e^{${shift(exponent, -exponentValue)}}`)
    formula = `y=${base ?? ''}${offset < 0 ? '-' : base ? '+' : ''}${part}`
    facts.push({ name: '由初值得到的常数', value: `C=${constant}` })
    steps.push(`由 $y(${initial})=${condition.y}$ 得 $C=${constant}$，代回通解得 $${formula}$。`)
  }
  const task = condition
    ? `求一阶微分方程 $${question.equation}$ 满足初始条件 $y(${condition.x})=${condition.y}$ 的特解`
    : `求一阶微分方程 $${question.equation}$ 的通解`
  return variantWithSteps('first_order_ode', seed, { template, rhs: question.rhs, initial: condition }, {
    stem: task + '．',
    ...calculusAnswer({ kind: 'first_order_ode', formula, rhs: tex(question.rhs), initial: condition }),
    facts,
    steps,
  })
}
