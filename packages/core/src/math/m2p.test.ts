import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AnswerSpec } from '../types.ts'
import {
  createRng, exampleSteps, familiesIn, parseCalculusExpression, VARIANT_FAMILIES, verifyAnswer,
  variantAlternatingSeries, variantDirectionalDerivative, variantDoubleIntegral, variantGradient, variantLagrangeExtrema,
  variantPartialDerivative, variantPositiveSeries, variantPowerSeriesInterval, variantPowerSeriesSum, variantSecondOrderOde,
  variantTotalDifferential, type VariantFamilyId,
} from './index.ts'
import { components, readExtrema, readPowerInterval } from './calculus2-answers.ts'
import { calculus2Answer } from './verify-calculus2.ts'
import type { VariantWithSteps } from './variants.ts'

const rng = createRng('m2p-test-seeds')
const seeds = Array.from({ length: 200 }, () => rng.int(0, 2 ** 31 - 1))
const plane = [[-0.6, 1.2], [0.45, -0.8], [0.2, 0.7]]

function accepts(answer: AnswerSpec, input: string) {
  const result = verifyAnswer(answer, input)
  assert.ok(result.ok, `${input} / ${result.reason}`)
  return result.normalized
}

function rejects(answer: AnswerSpec, input: string) {
  const result = verifyAnswer(answer, input)
  assert.equal(result.ok, false, input)
  assert.ok(result.reason, input)
}

function example<V extends VariantWithSteps<{ family: VariantFamilyId; answerContent: string }>>(make: (seed: number) => V, seed: number) {
  const v = make(seed)
  const { family, answerContent } = v.params
  assert.deepEqual(make(seed), v, `${family} 的种子 ${seed} 未能复现`)
  assert.deepEqual(familiesIn(v.stem), [family], v.stem)
  assert.deepEqual(exampleSteps(family, seed), { ...v.explanation, family, seed, stem: v.stem, answer: v.answer, answerContent })
  assert.ok(v.explanation.facts.length >= 2 && v.explanation.steps.length >= 2)
  const answer: AnswerSpec = JSON.parse(JSON.stringify(v.answer))
  assert.ok(answer.type === 'text')
  const normalized = accepts(answer, answerContent)
  accepts(answer, normalized)
  accepts(answer, answer.value)
  return { ...v, normalized }
}

function near(a: number, b: number, tol = 1e-7) {
  assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} 应接近 ${b}`)
}

function field(expr: string) {
  const code = parseCalculusExpression(expr, ['x', 'y']).node.compile()
  return (x: number, y: number): number => code.evaluate({ x, y })
}

function slope(f: ReturnType<typeof field>, x: number, y: number, dx: number, dy: number) {
  const h = 1e-5
  return (f(x + dx * h, y + dy * h) - f(x - dx * h, y - dy * h)) / (2 * h)
}

test('偏导数的 200 个种子用原函数差商复算，包括两种混合偏导顺序', () => {
  assert.equal(new Set(seeds).size, 200)
  const cases = new Set<string>()
  for (const seed of seeds) {
    const { params, normalized, answer } = example(variantPartialDerivative, seed)
    const { order, fn, template } = params
    cases.add(template + order)
    const f = field(fn)
    const derivative = field(normalized)
    for (const [x, y] of plane) {
      const h = 1e-4
      const expected = order.length === 1 ? slope(f, x, y, Number(order === 'x'), Number(order === 'y'))
        : (f(x + h, y + h) - f(x + h, y - h) - f(x - h, y + h) + f(x - h, y - h)) / (4 * h * h)
      near(derivative(x, y), expected, 2e-7)
    }
    accepts(answer, `(${normalized})/2+(${normalized})/2`)
    rejects(answer, fn)
    rejects(answer, `(${normalized})+x-y`)
  }
  assert.equal(cases.size, 8)
})

test('全微分的 200 个种子独立取增量，核对方向变化率并判错漏项和对调', () => {
  for (const seed of seeds) {
    const { params, explanation, normalized, answer } = example(variantTotalDifferential, seed)
    const f = field(params.fn)
    const form = parseCalculusExpression(normalized, ['x', 'y', 'dx', 'dy']).node.compile()
    const [fx, fy] = explanation.facts.map((fact) => fact.value.split('=')[1])
    for (const [x, y] of plane) {
      const dx = 0.3
      const dy = -0.8
      near(form.evaluate({ x, y, dx, dy }), slope(f, x, y, dx, dy))
    }
    accepts(answer, `dz=dy*(${fy})+dx*(${fx})`)
    rejects(answer, `(${fx})dx`)
    rejects(answer, `(${fx})dy+(${fy})dx`)
  }
})

test('梯度的 200 个种子用两个轴向差商复算，核对分量的次序', () => {
  for (const seed of seeds) {
    const { params, answer, normalized } = example(variantGradient, seed)
    const f = field(params.fn)
    const [a, b] = components(normalized)
    const [fx, fy] = [field(a), field(b)]
    for (const [x, y] of plane) {
      near(fx(x, y), slope(f, x, y, 1, 0))
      near(fy(x, y), slope(f, x, y, 0, 1))
    }
    accepts(answer, `\\begin{pmatrix}${a}\\\\${b}\\end{pmatrix}`)
    rejects(answer, `(${b},${a})`)
    rejects(answer, `(${a},${b}+x-y)`)
  }
})

test('方向导数的 200 个种子沿单位向量做差商，忘记单位化或方向相反都能判错', () => {
  const lengths = new Set<number>()
  for (const seed of seeds) {
    const { params: { x, y, u, v, fn }, normalized, answer } = example(variantDirectionalDerivative, seed)
    const length = Math.hypot(u, v)
    lengths.add(length)
    const numerical = slope(field(fn), x, y, u / length, v / length)
    near(parseCalculusExpression(normalized, []).node.evaluate(), numerical)
    assert.ok(Math.abs(numerical) > 0.1)
    accepts(answer, numerical.toFixed(7))
    rejects(answer, String(numerical * length))
    rejects(answer, String(-numerical))
  }
  assert.equal(lengths.size, 2)
})

test('二重积分的 200 个种子按区域做两层数值积分，对照精确值、正面积及三类边界', () => {
  const cases = new Set<string>()
  for (const seed of seeds) {
    const { params, answer, normalized } = example(variantDoubleIntegral, seed)
    const { outer, end, lower, upper, integrand, elementary, region } = params
    cases.add(region + elementary)
    const f = field(integrand)
    const top = field(upper)
    const inner = (u: number) => {
      const hi = top(u, u)
      const at = (v: number) => outer === 'x' ? f(u, v) : f(v, u)
      assert.ok(hi >= lower && (u === 0 || hi > lower))
      return (hi - lower) * (at(lower) + 4 * at((lower + hi) / 2) + at(hi)) / 6
    }
    let numeric = inner(0) + inner(end)
    const subdivisions = 96
    for (let i = 1; i < subdivisions; i++) numeric += (i % 2 ? 4 : 2) * inner(end * i / subdivisions)
    numeric *= end / (3 * subdivisions)
    near(parseCalculusExpression(normalized, []).node.evaluate(), numeric)
    assert.ok(numeric > 0.1)
    assert.doesNotMatch(params.answerContent, /\d\.\d/)
    accepts(answer, `2*(${normalized})/2`)
    rejects(answer, `-(${normalized})`)
  }
  assert.equal(cases.size, 6)
})

// 在题面通项上取值，不用生成时的敛散结论。解析器的第二个变量在这里表示项号。
function sequence(body: string) {
  return field(body.replace(/n/g, 'y'))
}

test('正项级数的 200 个种子检查正项、公比或幂次，两种敛散结论覆盖全部四种方法', () => {
  const cases = new Set<string>()
  for (const seed of seeds) {
    const { params: { body, method }, answer, stem } = example(variantPositiveSeries, seed)
    assert.ok(stem.includes(body))
    const f = sequence(body)
    const at = (n: number) => f(0, n)
    assert.ok(at(1) > 0 && at(80) > 0)
    const converges = method === 'ratio' || method === 'geometric' ? at(81) / at(80) < 1 : 2 * at(80) / at(40) < 1 - 1e-10
    accepts(answer, converges ? '该级数收敛' : '不收敛')
    rejects(answer, converges ? '发散' : '收敛')
    cases.add(method + converges)
  }
  assert.equal(cases.size, 8)
})

test('交错级数的 200 个种子按单调性与绝对值的衰减独立分类，不能只填笼统的收敛', () => {
  const cases = new Set<string>()
  for (const seed of seeds) {
    const { params: { magnitude }, answer } = example(variantAlternatingSeries, seed)
    const f = sequence(magnitude)
    const a = f(0, 80)
    const b = f(0, 160)
    assert.ok(a > 0 && b > 0)
    const status = b > a ? '发散' : 2 * b / a < 0.8 ? '绝对收敛' : '条件收敛'
    cases.add(status)
    accepts(answer, '原级数' + status)
    for (const other of ['绝对收敛', '条件收敛', '发散', '收敛']) if (other !== status) rejects(answer, other)
  }
  assert.equal(cases.size, 3)
})

test('幂级数半径与收敛域的 200 个种子按通项比值、端点符号和衰减复算', () => {
  const cases = new Set<string>()
  for (const seed of seeds) {
    const { params: { body, center }, answer, normalized } = example(variantPowerSeriesInterval, seed)
    const { radius, domain } = readPowerInterval(normalized)
    const factorial = (n: number): number => n <= 1 ? 1 : n * factorial(n - 1)
    const f = sequence(body.replace('n!', '(1)'))
    if (body.includes('n!')) {
      const at = (n: number) => f(center + 1, n) * (body.endsWith('{n!}') ? 1 / factorial(n) : factorial(n))
      const entire = Math.abs(at(10) / at(9)) < 1
      accepts(answer, entire ? 'R=+∞，全体实数' : `R=0，x=${center}`)
      rejects(answer, entire ? `R=+∞，x=${center}` : 'R=0，全体实数')
      cases.add(entire ? '处处' : '单点')
    } else {
      const r = Math.round(Math.abs(f(center + 1, 80) / f(center + 1, 81)))
      assert.equal(String(r), radius)
      const convergesAt = (x: number) => {
        const a = f(x, 16)
        const ratio = Math.abs(f(x, 32) / a)
        if (ratio > 0.9) return false
        return ratio < 0.4 || f(x, 17) / a < 0
      }
      const lo = center - r
      const hi = center + r
      const left = convergesAt(lo)
      const right = convergesAt(hi)
      cases.add(String(left) + right)
      accepts(answer, `R=${r}, ${lo}${left ? '≤' : '<'}x${right ? '≤' : '<'}${hi}`)
      for (const [l, h] of [[!left, right], [left, !right]]) rejects(answer, `R=${r},${l ? '[' : '('}${lo},${hi}${h ? ']' : ')'}`)
      rejects(answer, `R=${r + 1},${domain}`)
    }
    rejects(answer, domain)
  }
  assert.equal(cases.size, 6)
})

test('幂级数和函数的 200 个种子与题面级数前 80 项交叉核对', () => {
  const methods = new Set<string>()
  for (const seed of seeds) {
    const { params: { method, center, radius }, answer, stem, normalized } = example(variantPowerSeriesSum, seed)
    methods.add(method)
    const printed = /\\sum_\{n=(\d)\}\^\{\\infty\}([^$]+)\$/.exec(stem)!
    const start = Number(printed[1])
    const an = sequence(printed[2])
    const sum = field(normalized)
    for (const t of [-0.45, 0, 0.57]) {
      const x = center + radius * t
      let value = 0
      for (let n = start; n < start + 80; n++) value += an(x, n)
      near(sum(x, 0), value, 1e-11)
    }
    accepts(answer, `S(x)=(${normalized})*(sin(x)^2+cos(x)^2)`)
    rejects(answer, `(${normalized})+1`)
  }
  assert.equal(methods.size, 3)
})

test('条件极值的 200 个种子用椭圆参数方程复算极值点和值，缺项、错配均判错', () => {
  const axes = new Set<string>()
  for (const seed of seeds) {
    const { params: { a, b, u, v, h, k, fn }, normalized, answer } = example(variantLagrangeExtrema, seed)
    axes.add(u + ',' + v)
    const f = field(fn)
    const { max, min } = readExtrema(normalized)
    const theta = Math.atan2(b * v, a * u)
    for (const [item, angle] of [[max, theta], [min, theta + Math.PI]] as const) {
      const x = h + 5 * u * Math.cos(angle)
      const y = k + 5 * v * Math.sin(angle)
      near(item.x, x)
      near(item.y, y)
      near(item.value, f(x, y))
    }
    assert.ok(max.value > min.value)
    const high = `最大值=${max.value}，最大值点=(${max.x},${max.y})`
    const low = `最小值=${min.value}，最小值点=(${min.x},${min.y})`
    accepts(answer, low + '\n' + high)
    rejects(answer, high)
    rejects(answer, `最大点(${min.x},${min.y}),最大值${max.value};${low}`)
    rejects(answer, `最大点(${max.x},${max.y}),最大值${min.value};${low}`)
  }
  assert.equal(axes.size, 3)
})

test('二阶方程的 200 个种子以差分独立回代，区分初值、通解的两个常数与非齐次项', () => {
  const cases = new Set<string>()
  for (const seed of seeds) {
    const { params, explanation, normalized, answer } = example(variantSecondOrderOde, seed)
    const { roots, p, q, forcing, initial, y0, slope0, answerContent } = params
    cases.add(roots + initial + (forcing === '0'))
    const code = parseCalculusExpression(normalized, ['x', 'C1', 'C2']).node.compile()
    const rhs = field(forcing)
    const first = explanation.facts.find((f) => f.name === '两个线性无关的解')!.value.split(',')[0]
    const f = (x: number): number => code.evaluate({ x, C1: 1.25, C2: -0.75 })
    for (const x of [-0.62, 0.35]) {
      const h = 1e-4
      const d = (f(x + h) - f(x - h)) / (2 * h)
      const dd = (f(x + h) - 2 * f(x) + f(x - h)) / h ** 2
      near(dd + p * d + q * f(x), rhs(x, 0), 5e-6)
    }
    rejects(answer, `(${normalized})+1`)
    if (initial) {
      near(f(0), y0)
      near((f(1e-5) - f(-1e-5)) / 2e-5, slope0)
      rejects(answer, `(${normalized})+(${first})`)
    } else {
      accepts(answer, answerContent.replace('C_1', '(C_2+2C_1)'))
      rejects(answer, answerContent.replace('C_2', 'C_1'))
      rejects(answer, answerContent.replace('C_1', 'C_1^2'))
    }
  }
  assert.equal(cases.size, 12)
})

test('收敛域能用区间、不等式、反向不等式或集合书写，须交代半径和每个端点', () => {
  const make = (domain: string) => calculus2Answer('幂级数收敛域', `$R=1$，$x\\in${domain}$`).answer
  for (const input of ['1；[-1,1)', 'R=1，-1≤x<1', '[-1,1)；收敛半径为 1', 'R=1, 1>x>=-1',
    '半径为 2/2，收敛域为 x∈［-1，1）', String.raw`$R=1,\quad -1\leq x<1$`]) accepts(make('[-1,1)'), input)
  for (const input of ['R=1，(-1,1]', 'R=1，1≥x>-1', 'R=1，-1<x<=1']) accepts(make('(-1,1]'), input)
  accepts(make('(-1,1)'), 'R=1，|x|<1')
  accepts(make('(-1,1)'), '收敛半径R=sqrt(1)，收敛区间为 (-sqrt(1),sqrt(1))')
  accepts(make('[-1,1]'), String.raw`R=1，\{x\mid -1\le x\le 1\}`)
  for (const input of ['R=1，[-1,1]', 'R=1，(-1,1]', 'R=1，-1≤x>1', 'R=1，[-1,2)', '[-1,1)', '1', 'R=2，[-1,1)']) rejects(make('[-1,1)'), input)
})

test('二元式可展开、换因子或交换微分项，错变量、未定义点与缺少分量会被指出', () => {
  const partial = calculus2Answer('偏导数', '$f_{xy}=2x+2y$').answer
  accepts(partial, 'f_yx=2(x+y)')
  accepts(partial, String.raw`\frac{\partial^2 f}{\partial y\partial x}=2(x+y)`)
  rejects(partial, 'f_xx=2(x+y)')
  rejects(partial, '4x')
  rejects(partial, '2(x+y)+x/x-1')
  const differential = calculus2Answer('全微分', '$dz=x dx+x dy$').answer
  accepts(differential, String.raw`\mathrm{d}z=x(\mathrm{d}y+\mathrm{d}x)`)
  rejects(differential, '2x dx')
  const gradient = calculus2Answer('梯度', '$\\nabla f=(y,x)$').answer
  accepts(gradient, '∇f=(f_x=y,f_y=x)')
  rejects(gradient, '(x,y)')
  rejects(gradient, '(y,x,0)')
  const sum = calculus2Answer('幂级数和函数', '$S(x)=1/(1-x)$', '$-1<x<1$').answer
  accepts(sum, '(1+x)/(1-x²)')
  rejects(sum, '1/(1-x)+sqrt(x)-sqrt(x)')
  assert.ok(verifyAnswer(gradient, '(y,').unreadable)
})

test('乘数法核对对应关系，可先写最小值、用等价算式写坐标和值', () => {
  const answer = calculus2Answer('条件极值', '最大点 $(3,4)$，最大值 $25$；最小点 $(-3,-4)$，最小值 $-25$').answer
  accepts(answer, '在(-6/2,-sqrt(16))处取极小值-5^2；极大值为5²，在(6/2,4)处取得')
  accepts(answer, 'f(-3,-4)=-25; f(3,4)=25')
  rejects(answer, '最大值25，最小值-25')
  rejects(answer, '最大点(3,4)；最小点(-3,-4)')
  rejects(answer, '最大点(3,4)，最大值25；最小点(-3,-4)，最小值25')
})

test('二阶通解核对独立的两个初始状态，缩放任意常数后也要满足方程', () => {
  const answer = calculus2Answer('二阶微分方程', '$y=C_1e^x+C_2e^{2x}$', "方程 $y''-3y'+2y=0$").answer
  accepts(answer, '1e-15*C1*e^x + 1e15*C2*e^(2x)')
  accepts(answer, '(C1+C2)*exp(x)+(C1-C2)*exp(2x)')
  accepts(answer, 'A*exp(x)+B*exp(2x)')
  accepts(answer, 'K_1*exp(x)+K_2*exp(2x)')
  rejects(answer, '1e-15*(C1*x+C2)')
  rejects(answer, '(C1+C2)*e^x')
})

test('旧课程中的同名普通文字答案仍可核对', () => {
  for (const value of ['梯度：由偏导数组成的向量', '正项级数：比较判别法', '幂级数和函数：$S(x)$']) {
    accepts({ type: 'text', value }, value)
  }
})

test('考点名、题干与已有三门课的正反例，具体术语才能匹配新母题', () => {
  const aliases: [string, VariantFamilyId][] = [
    ['多元函数的一阶偏导数', 'partial_derivative'], ['二阶混合偏导', 'partial_derivative'],
    ['求 $z=x^2y$ 对 $y$ 的一阶偏导数', 'partial_derivative'], ['求 $f_{xy}$', 'partial_derivative'],
    ['求函数 $z=x^2y$ 的全微分', 'total_differential'], ['二元函数的梯度', 'gradient'],
    ['求函数在点 $P$ 处的梯度', 'gradient'], ['沿给定方向求方向导数', 'directional_derivative'],
    ['X 型区域上的二重积分', 'double_integral'], [String.raw`计算 $\iint_D xy\,dx\,dy$`, 'double_integral'],
    [String.raw`求 $\int_0^1\!\int_0^x y\,dy\,dx$`, 'double_integral'],
    [String.raw`求 $\int_ {0} ^ {1}\!\int_0^x y\,dy\,dx$`, 'double_integral'],
    [String.raw`求 $\int\!\int_D x\,dx\,dy$`, 'double_integral'],
    ['几何级数的敛散性', 'positive_series'], ['p 级数', 'positive_series'], ['比较判别法', 'positive_series'],
    ['用比值判别法判断级数是否收敛', 'positive_series'], ['莱布尼茨判别法', 'alternating_series'],
    ['交错级数的收敛性', 'alternating_series'], ['绝对收敛与条件收敛', 'alternating_series'],
    ['幂级数的收敛区间', 'power_series_interval'], ['收敛半径', 'power_series_interval'],
    ['简单幂级数的和函数', 'power_series_sum'], ['幂级数求和', 'power_series_sum'],
    ['条件极值', 'lagrange_extrema'], ['拉格朗日乘子法', 'lagrange_extrema'],
    ['二阶常系数非齐次线性微分方程', 'second_order_ode'], ['常系数二阶齐次线性微分方程', 'second_order_ode'],
    ["解微分方程 $y''-3y'+2y=0$", 'second_order_ode'],
  ]
  for (const [clue, family] of aliases) assert.deepEqual(familiesIn(clue), [family], clue)
  assert.deepEqual(familiesIn('梯度与方向导数'), ['gradient', 'directional_derivative'])
  assert.deepEqual(familiesIn('偏导数与全微分'), ['partial_derivative', 'total_differential'])
  const fresh = new Set(aliases.map(([, family]) => family))
  const negatives = ['几何分布的期望', '二维随机变量的联合密度和条件分布', '依概率收敛', '分布函数的右连续性',
    '矩阵的谱半径', '二次型的正定性', '向量空间的维数', '线性方程组的特征根', '梯度下降算法的学习率',
    '拉格朗日中值定理', '牛顿与莱布尼茨公式', '判断反常积分的敛散性', '求一元函数的极值点和极值',
    '一阶全微分方程', "解微分方程 $xy''+y=0$", '等比数列的通项公式']
  for (const f of VARIANT_FAMILIES.filter((v) => !fresh.has(v.family))) negatives.push(f.label, f.make(7).stem, f.make(8).stem)
  for (const clue of negatives) assert.ok(familiesIn(clue).every((f) => !fresh.has(f)), clue)
  for (const f of VARIANT_FAMILIES.filter((v) => fresh.has(v.family))) {
    assert.deepEqual(familiesIn(f.label), [f.family])
    assert.notEqual(f.make(7).stem, f.make(8).stem)
  }
})
