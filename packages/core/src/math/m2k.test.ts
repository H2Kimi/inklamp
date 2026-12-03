import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compile, derivative, isFunctionNode, isOperatorNode } from 'mathjs'
import type { AnswerSpec } from '../types.ts'
import {
  type VariantFamilyId, VARIANT_FAMILIES, exampleSteps, familiesIn, parseCalculusExpression,
  variantDefiniteIntegral, variantDerivative, variantFirstOrderOde, variantIndefiniteIntegral, variantLimit, verifyAnswer,
} from './index.ts'
import { createRng } from './random.ts'
import type { VariantWithSteps } from './variants.ts'
import { calculusAnswer } from './verify-calculus.ts'
import type { CalculusDomain } from './verify-calculus.ts'

const rng = createRng('m2k-test-seeds')
const seeds = Array.from({ length: 200 }, () => rng.int(0, 2 ** 31 - 1))

function checkExample<V extends VariantWithSteps<{ family: VariantFamilyId; answerContent: string }>>(
  make: (seed: number) => V, seed: number,
) {
  const v = make(seed)
  const { family, answerContent } = v.params
  assert.deepEqual(make(seed), v, `${family} seed ${seed} 应可复现`)
  assert.deepEqual(familiesIn(v.stem), [family], v.stem)
  const example = exampleSteps(family, seed)
  assert.deepEqual(example, { ...v.explanation, family, seed, stem: v.stem, answer: v.answer, answerContent })
  assert.ok(example.facts.length >= 2 && example.steps.length >= 2)
  const answer: AnswerSpec = JSON.parse(JSON.stringify(v.answer))
  assert.ok(answer.type === 'text')
  for (const input of [answerContent, answer.value]) {
    const result = verifyAnswer(answer, input)
    assert.ok(result.ok, `${family} seed ${seed} / ${input} / ${result.reason}`)
    assert.ok(verifyAnswer(answer, result.normalized).ok, '规范形式应能再次核对')
  }
  return v
}

function near(actual: number, expected: number, relative = 1e-6): void {
  assert.ok(Math.abs(actual - expected) <= relative * Math.max(1, Math.abs(expected)), `${actual} 应接近 ${expected}`)
}

function witnessPoints(domain?: CalculusDomain): number[] {
  if (!domain) return [-0.62, 0.73]
  return 'above' in domain ? [domain.above + 0.55, domain.above + 1.35] : [domain.except - 0.9, domain.except + 0.8]
}

test('求导：200 个 seed 覆盖幂、乘积、商、三种复合函数及二阶导数', () => {
  assert.equal(new Set(seeds).size, 200)
  const templates = new Set<string>()
  const outerSlopes = { sin: (u: string) => `cos(${u})`, log: (u: string) => `1/(${u})`, atan: (u: string) => `1/(1+(${u})^2)` }
  for (const seed of seeds) {
    const { answer, params } = checkExample(variantDerivative, seed)
    templates.add(params.template)
    const original = compile(params.expression)
    const standard = parseCalculusExpression(params.answerContent).node.compile()
    const h = params.order === 2 ? 2e-4 : 1e-5
    for (const x of witnessPoints(params.domain)) {
      const left = original.evaluate({ x: x - h })
      const right = original.evaluate({ x: x + h })
      const approx = params.order === 1 ? (right - left) / (2 * h) : (right - 2 * original.evaluate({ x }) + left) / (h * h)
      near(standard.evaluate({ x }), approx)
    }
    const fn = parseCalculusExpression(params.expression).node
    let wrong = `(${verifyAnswer(answer, params.answerContent).normalized})+1`
    if (isFunctionNode(fn)) {
      const outside = outerSlopes[fn.fn.name as keyof typeof outerSlopes]
      wrong = outside(fn.args[0].toString({ implicit: 'show' }))
    } else if (params.order === 2) {
      wrong = derivative(fn, 'x').toString({ implicit: 'show' })
    } else if (params.template === 'product' && isOperatorNode(fn)) {
      const [u, v] = fn.args
      wrong = `(${derivative(u, 'x').toString()})*(${v.toString({ implicit: 'show' })})`
    }
    assert.ok(!verifyAnswer(answer, wrong).ok, wrong)
  }
  assert.deepEqual(templates, new Set(['polynomial', 'power', 'product', 'quotient', 'chain_trig', 'chain_log', 'chain_arctan', 'second']))
})

test('不定积分：200 个 seed 对照被积函数，接受常数平移并拒绝漏项', () => {
  const templates = new Set<string>()
  for (const seed of seeds) {
    const { answer, params } = checkExample(variantIndefiniteIntegral, seed)
    templates.add(params.template)
    const integrand = compile(params.integrand)
    const primitive = compile(params.primitive)
    for (const x of witnessPoints(params.domain)) {
      const h = 1e-5
      const approx = (primitive.evaluate({ x: x + h }) - primitive.evaluate({ x: x - h })) / (2 * h)
      near(integrand.evaluate({ x }), approx)
    }
    const shifted = verifyAnswer(answer, `F(x)=(${params.primitive})+7`)
    assert.equal(shifted.ok, true, shifted.reason)
    assert.equal(shifted.reason, '别忘了 +C')
    assert.deepEqual(verifyAnswer(answer, `(${params.primitive})+C_{1}`).reason, undefined)
    const fn = parseCalculusExpression(params.primitive).node
    let wrong = `(${params.primitive})/2`
    if (params.template === 'partial_fractions' && isOperatorNode(fn)) wrong = fn.args[0].toString({ implicit: 'show' })
    if (params.template === 'parts') wrong = params.primitive.replace('(x - 1)', 'x')
    assert.ok(!verifyAnswer(answer, wrong).ok, wrong)
  }
  assert.deepEqual(templates, new Set(['substitution', 'parts', 'partial_fractions', 'arctan', 'radical']))
})

test('定积分：200 个 seed 端点之差与精确形式一致，接受等值小数并判错上下限颠倒', () => {
  const forms = new Set<string>()
  const templates = new Set<string>()
  for (const seed of seeds) {
    const { answer, params } = checkExample(variantDefiniteIntegral, seed)
    const { primitive, answerContent, a, b, domain } = params
    templates.add(params.template)
    assert.ok(a < b)
    if (domain) assert.ok(a > ('above' in domain ? domain.above : domain.except))
    const fn = compile(primitive)
    const exact = fn.evaluate({ x: b }) - fn.evaluate({ x: a })
    assert.ok(Math.abs(exact) > 0.1)
    near(parseCalculusExpression(answerContent, []).node.evaluate(), exact, 1e-12)
    assert.ok(verifyAnswer(answer, exact.toFixed(6)).ok)
    assert.ok(!verifyAnswer(answer, String(-exact)).ok)
    assert.doesNotMatch(answerContent, /\d+\.\d+/)
    for (const symbol of ['\\ln', '\\pi', '\\sqrt', 'e^{']) if (answerContent.includes(symbol)) forms.add(symbol)
  }
  assert.deepEqual(forms, new Set(['\\ln', '\\pi', '\\sqrt', 'e^{']))
  assert.equal(templates.size, 5)
})

test('函数极限：200 个 seed 覆盖六种模板，邻近点支持模板结果并判错倒数', () => {
  const templates = new Set<string>()
  for (const seed of seeds) {
    const { answer, stem, params: { template, a, b } } = checkExample(variantLimit, seed)
    templates.add(template)
    const exact = template === 'exponential' ? Math.exp(a * b)
      : template === 'equivalent_cosine' || template === 'lhopital' ? a * a / 2 : a / b
    const printed = /\\lim_\{x\\to [^}]+\}([^$]+)\$/.exec(stem)
    assert.ok(printed, stem)
    const expr = parseCalculusExpression(printed[1]).node.compile()
    for (const x of template === 'rational_infinity' ? [1e5, 1e6] : [-1e-5, 1e-5]) near(expr.evaluate({ x }), exact, 2e-4)
    assert.ok(verifyAnswer(answer, exact.toFixed(6)).ok)
    assert.ok(!verifyAnswer(answer, String(1 / exact)).ok)
  }
  assert.deepEqual(templates, new Set(['sine', 'exponential', 'equivalent_log', 'equivalent_cosine', 'lhopital', 'rational_infinity']))
})

test('一阶微分方程：200 个 seed 回代两类方程，区分通解与初值特解', () => {
  const cases = new Set<string>()
  for (const seed of seeds) {
    const { answer, params, explanation } = checkExample(variantFirstOrderOde, seed)
    const { template, rhs, initial, answerContent } = params
    cases.add(`${template}:${initial ? '特解' : '通解'}`)
    const solved = parseCalculusExpression(answerContent).node.compile()
    const equation = parseCalculusExpression(rhs, ['x', 'y']).node.compile()
    for (const x of [-0.8, 0.6]) {
      const C = -1.75
      const h = 1e-5
      const difference = (solved.evaluate({ x: x + h, C }) - solved.evaluate({ x: x - h, C })) / (2 * h)
      near(difference, equation.evaluate({ x, y: solved.evaluate({ x, C }) }))
    }
    const general = explanation.facts.find((fact) => fact.name === '通解')!.value
    if (initial) {
      near(solved.evaluate({ x: initial.x }), initial.y, 1e-12)
      assert.match(verifyAnswer(answer, general.replace('C', '0')).reason ?? '', /初值条件/)
      assert.ok(!verifyAnswer(answer, general).ok)
    } else {
      assert.ok(verifyAnswer(answer, general.replace('C', '(2K-1)')).ok)
      assert.match(verifyAnswer(answer, general.replace('C', '2')).reason ?? '', /任意常数/)
    }
    assert.match(verifyAnswer(answer, `(${parseCalculusExpression(answerContent).normalized})+1`).reason ?? '', /不满足原微分方程/)
  }
  assert.deepEqual(cases, new Set(['separable:通解', 'separable:特解', 'linear:通解', 'linear:特解']))
})

test('高数核对：等价三角式、不连续点两侧与任意常数', () => {
  const { answer: trig } = calculusAnswer({ kind: 'derivative', formula: "f'(x)=\\sin(2x)" })
  assert.equal(verifyAnswer(trig, '2 sin x cos x').ok, true)
  assert.equal(verifyAnswer(trig, '2sin(x)').ok, false)
  assert.match(verifyAnswer(trig, '2sin（x').reason ?? '', /^看不懂你写的式子：括号没配对$/)

  const { answer: integral } = calculusAnswer({ kind: 'indefinite_integral', formula: '\\ln|x|+C', integrand: '1/x', domain: { except: 0 } })
  assert.equal(verifyAnswer(integral, '1/2 ln(x²)+e+7').ok, true)
  assert.equal(verifyAnswer(integral, 'ln(abs(x))+K').reason, undefined)
  assert.match(verifyAnswer(integral, 'ln(x)+C').reason ?? '', /题设范围/)
  assert.match(verifyAnswer(integral, 'ln|x|+Cx').reason ?? '', /求导后/)
  assert.match(verifyAnswer(integral, 'ln|x|+ln(-1)').reason ?? '', /有限实数/)
})

test('高数核对：通解的参数能取遍初值，数值答案只能是有限实数', () => {
  const { answer: ode } = calculusAnswer({ kind: 'first_order_ode', formula: 'y=Ce^{-x}', rhs: '-y' })
  assert.equal(verifyAnswer(ode, 'y=C_1/e^x').ok, true)
  assert.equal(verifyAnswer(ode, 'y=(K+1)exp(-x)').ok, true)
  for (const input of ['0', '(C-C)e^{-x}', 'C^2/e^x', 'exp(C-x)']) {
    assert.match(verifyAnswer(ode, input).reason ?? '', /任意常数/, input)
  }
  const { answer: numeric } = calculusAnswer({ kind: 'definite_integral', formula: '\\pi+e+\\ln 2+\\sqrt{2}' })
  assert.equal(verifyAnswer(numeric, 'I=π+e+ln2+√2').ok, true)
  assert.match(verifyAnswer(numeric, 'π+x').reason ?? '', /不能含 x/)
  assert.match(verifyAnswer(numeric, '1/0').reason ?? '', /有限实数/)
  assert.match(verifyAnswer(numeric, 'sqrt(-1)').reason ?? '', /有限实数/)
  assert.match(verifyAnswer(calculusAnswer({ kind: 'limit', formula: '1' }).answer, 'abs(sqrt(-1))').reason ?? '', /有限实数/)
  assert.equal(verifyAnswer({ type: 'scalar', value: '1/3' }, '0.333333').ok, false)
  assert.equal(verifyAnswer({ type: 'text', value: '极限存在' }, ' 极限存在。').ok, true)
})

test('高数母题：按术语匹配，和概率论、线代的母题互不误判', () => {
  const pairs: [string, VariantFamilyId][] = [
    ['链式法则', 'derivative'], ["求 $f''(x)$．", 'derivative'], ['复合函数求导', 'derivative'],
    ['凑微分法', 'indefinite_integral'], ['有理分式积分', 'indefinite_integral'], [String.raw`求 $\int x^2\,\mathrm dx$．`, 'indefinite_integral'],
    ['牛顿－莱布尼茨公式', 'definite_integral'], [String.raw`求 $\int_{0}^{1}x^2\,\mathrm dx$．`, 'definite_integral'],
    ['等价无穷小替换', 'limit'], ['洛必达法则', 'limit'], [String.raw`求 $\lim_{x\to 0}\frac{\sin x}{x}$．`, 'limit'],
    ['一阶线性常微分方程', 'first_order_ode'], ['可分离变量方程', 'first_order_ode'], ["解一阶微分方程 $y'=2xy$．", 'first_order_ode'],
    ["求微分方程 $y'+2y=x^2$ 的通解．", 'first_order_ode'],
  ]
  for (const [alias, family] of pairs) assert.deepEqual(familiesIn(alias), [family], alias)
  const calculus = new Set(pairs.map(([, family]) => family))
  for (const family of VARIANT_FAMILIES.filter((f) => !calculus.has(f.family))) {
    for (const clue of [family.label, family.make(7).stem]) {
      assert.ok(familiesIn(clue).every((f) => !calculus.has(f)), clue)
    }
  }
  for (const text of [
    '中心极限定理', '求极限分布', '求极限概率', '分布函数在无穷远处的极限',
    String.raw`计算 $\lim_{x\to+\infty}P(X<x)$`, String.raw`求 $\lim_{x\to-\infty}F_X(x)$`, '连续型随机变量的概率密度与定积分',
    '定积分的性质', '导数的几何意义', '二阶常微分方程', "求微分方程 $y''+y'=0$ 的通解", '线性方程组的通解',
  ]) assert.ok(familiesIn(text).every((f) => !calculus.has(f)), text)
})
