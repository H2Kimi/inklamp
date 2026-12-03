/**
 * 第二批高数逐题复核底稿。键是题干和选项的指纹，算式按学生看到的条件独立列出。
 * 换题后必须重新核对。区间端点和敛散性使用原级数的解析判据。
 */
import assert from 'node:assert/strict'
import { all, create } from 'mathjs'
import type { Question } from '../../packages/core/src/index.ts'
import { math } from '../../packages/core/src/index.ts'
import { components, readExtrema, readPowerInterval } from '../../packages/core/src/math/calculus2-answers.ts'

const M = create(all, {})
const calc = (expr: string, scope: Record<string, number> = {}): number => M.evaluate(expr, scope)
const printed = (s: string) => math.parseCalculusExpression(s.replace(/\$/g, ''), ['x', 'y', 'dx', 'dy']).node
const sample = (s: string, scope: Record<string, number> = {}): number => printed(s).evaluate(scope)

function derivative(expr: string, variables: string[], scope: Record<string, number>): number {
  let node = M.parse(expr)
  for (const variable of variables) node = M.derivative(node, variable)
  return node.evaluate(scope)
}

/** 定积分用复合辛普森公式，先编译再取样。 */
function integral(expr: string, a: number, b: number): number {
  const n = 256
  const h = (b - a) / n
  const fn = M.compile(expr)
  let sum = 0
  for (let i = 0; i <= n; i++) {
    const weight = i === 0 || i === n ? 1 : i % 2 === 0 ? 2 : 4
    sum += weight * fn.evaluate({ x: a + i * h })
  }
  return sum * h / 3
}

const near = (a: number, b: number, id: string) => assert.ok(
  Number.isFinite(a) && Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(b)), `${id}：读到 ${a}，独立计算为 ${b}`,
)

const scalar: Record<string, () => number> = {
  // 向量、交点、距离和椭球截面。
  e8ac5fffa901cdca: () => calc('dot([2,-1,0], [3,0,4])'),
  '9c34b9f6f663da58': () => calc('norm(cross([2,1,0]-[1,0,1], [0,2,1]-[1,0,1]))/2'),
  '9d26dd7ae619c893': () => calc('1+2*(10-(1+2-1))/(2+1+1)'),
  e03aa23946900be8: () => calc('abs(dot([1,2,5],[2,-1,2])-6)/norm([2,-1,2])'),
  '2f3c82d033838f45': () => calc('sqrt(4*(1-2^2/16))'),
  // 混合偏导、沿路径的导数、隐式关系、单位方向和驻点。
  aa0647aaf49a0fc5: () => derivative('x^2*y+x*y^3', ['x', 'y'], { x: 1, y: 1 }),
  '7da6c8a2f2462221': () => derivative('x^2*y^3+sin(x*y)', ['x', 'y'], { x: 0, y: 0 }),
  '3a55f03e6f50d747': () => derivative('3*x^2*y-(x+y)', ['x'], { x: 1, y: 1 }),
  '49dd4742ed84b6e1': () => {
    const f = 'x^2+2*y^2+3*z^2+x*y-2*y*z-5'
    const at = { x: 1, y: 1, z: 1 }
    assert.equal(calc(f, at), 0, '所给点须在曲面上')
    return -derivative(f, ['x'], at) / derivative(f, ['z'], at)
  },
  '21784513c9ddef81': () => calc('dot([exp(0)*sin(pi/2),exp(0)*cos(pi/2)],[1,1])/norm([1,1])'),
  '51ef4997d747ebd7': () => calc('dot([2*1*1,1^2+1/1],[4-1,5-1])/norm([3,4])'),
  '3278d0da7281cb51': () => calc('dot([2*1+2,1+2*2],[-4,3])/norm([-4,3])'),
  '227d7394d1e781aa': () => calc('det([[6*1,-3],[-3,6*1]])'),
  a6058670c1eeadff: () => calc('(4/2)*(4-4/2)'),
  // 三角形行列式，以及由区域、参数曲线、曲面斜率和方向确定的积分。
  b7b16da96b171b3a: () => calc('abs(det([[4-1,3-2],[2-1,6-2]]))/2'),
  '443b7d80f11c58b2': () => integral('(4^2-2^2)/(2*(1+x))', 0, 2),
  '27ab833afcff71a4': () => integral('2*pi*x/x^2', 1, 2),
  '42ea78985bcab6b1': () => integral('2*pi*x*x', 0, 2),
  '4f773a678eb7dece': () => integral('pi*x*x^2', 0, 1),
  '7a878890fb39e780': () => integral('pi*x', 0, 4),
  '352e56812dcb70a5': () => integral('(cos(x)^2+sin(x)^2)*sqrt(sin(x)^2+cos(x)^2)', 0, Math.PI / 2),
  '28651fda5e2c5252': () => integral('x*sqrt(1+4*x^2)', 0, 1),
  '821a31bb7324dabd': () => calc('(3-(-2))*pi*3^2'),
  f6771112501eda3b: () => calc('-(1-(-1))*pi*2^2'),
  ad619e7575d40c56: () => integral('(1+4*x+3/2)*sqrt(1+4^2+3^2)', 0, 1),
  '99100f8521a64188': () => calc('pi*1^2*norm([2,3,-1])'),
  '51fddb2dcd0ed41a': () => calc('(1+1+1)*4*pi*2^3/3'),
  '028ae67677424278': () => calc('(3+2+4)*4*pi*3^3/3'),
  '1665f2f91fa30a0d': () => calc('(-3*4*pi/3)/(3*4*pi/3)'),
  // 展开系数等于相应导数除以阶乘，末题由方程给出二、三阶初值。
  '3be59838b84301a9': () => derivative('exp(x)*cos(x)', ['x', 'x', 'x', 'x'], { x: 0 }) / 24,
  a9e791cea8fbb5ad: () => derivative('log(1-3*x)', ['x', 'x', 'x', 'x'], { x: 0 }) / 24,
  '2d22f1a012ce9c40': () => calc('1/2!+2/3!'),
}

export function reviewCalculus2(questions: Question[]): void {
  const bank = new Map(questions.map(q => [q.id, q]))
  const checked = new Set<string>()
  const question = (id: string) => {
    const q = bank.get(id)
    assert.ok(q?.answer?.spec, `题面已换，请补上复核算式：${id}`)
    checked.add(id)
    const content = q.answer.content.split('\n\n', 1)[0]
    return { ...q, answer: { ...q.answer, content }, spec: q.answer.spec }
  }
  for (const [id, compute] of Object.entries(scalar)) {
    const q = question(id)
    const expected = compute()
    if (q.spec.type === 'choice') {
      const keys = q.options!.flatMap((s, i) => Math.abs(sample(s) - expected) < 1e-8 ? ['ABCD'[i]] : [])
      assert.equal(keys.length, 1, id)
      assert.deepEqual(q.spec.keys, keys)
      assert.equal(q.answer.content, keys[0])
    } else {
      near(sample(q.answer.content), expected, id)
      if (q.familyId) assert.ok(math.verifyAnswer(q.spec, q.answer.content).ok, id)
      else if (q.spec.type === 'text' || q.spec.type === 'scalar') near(sample(q.spec.value), expected, id)
      else assert.fail(id)
    }
  }

  // 下面的母题用程序判题器把印出来的答案转为可读表达式，再由题面函数独立求导或求和。
  const normalized = (id: string) => {
    const q = question(id)
    const result = math.verifyAnswer(q.spec, q.answer.content)
    assert.ok(result.ok, id)
    return result.normalized
  }
  const partial = normalized('69d1a1bb4566ccb4')
  const form = normalized('b468997a5db87547')
  const gradient = components(normalized('f8023ea9c224adaf'))
  const blankForm = question('0fff0b819ea8eb76')
  for (const [x, y] of [[0, 0], [1, -2], [-0.4, 0.7], [0.8, 1.3]]) {
    const at = { x, y }
    near(sample(partial, at), derivative('3*x^2*y+2*x*y^2+4*x', ['y'], at), '偏导')
    for (const [dx, dy] of [[1, 0], [0, 1], [2, -3]]) {
      const f = '2*sin(x*y)+2*x^2+y'
      const expected = dx * derivative(f, ['x'], at) + dy * derivative(f, ['y'], at)
      near(sample(form, { x, y, dx, dy }), expected, '全微分')
    }
    for (const [i, variable] of ['x', 'y'].entries()) {
      near(sample(gradient[i], at), derivative('4*sin(x*y)+3*x^2+y', [variable], at), '梯度')
    }
  }
  const g = 'x^2*y+log(1+x+y)'
  const origin = { x: 0, y: 0 }
  for (const [dx, dy] of [[1, 0], [0, 1], [2, -3]]) {
    const expected = dx * derivative(g, ['x'], origin) + dy * derivative(g, ['y'], origin)
    for (const answer of [blankForm.answer.content, blankForm.spec.type === 'text' && blankForm.spec.value]) {
      assert.ok(answer)
      near(sample(answer, { dx, dy }), expected, '原点处的全微分')
    }
  }
  const direction = question('3b6cd30a5bf404a8')
  const directions = direction.options!.map(s => components(s.replace(/\$/g, '')).map(Number))
  const keys = directions.flatMap(([u, v], i) => 2 * v === 4 * u && u > 0 ? ['ABCD'[i]] : [])
  assert.deepEqual(keys, [direction.answer.content], '恰好有一个选项与梯度同向')

  const { max, min } = readExtrema(normalized('98925af3cba4f824'))
  for (const [p, sign] of [[max, 1], [min, -1]] as const) {
    near(calc('x^2+(y-2)^2', p), 25, '极值点在圆上')
    near(calc('4*x-3*y', p), p.value, '极值点的函数值')
    near(p.value, -6 + sign * 5 * calc('norm([4,-3])'), '达到圆上柯西不等式的界')
  }
  // 正项题的相邻项比值极限为 2/3，交错题的绝对值 4n/(n+3) 趋于 4。
  assert.equal(normalized('2a5ce1539387ffc3'), '收敛')
  assert.equal(normalized('2dd47dfc5e1b9745'), '发散')
  // 系数含 1/n² 时两端均绝对收敛；含 1/n 时只有交错调和的一端收敛。
  const center = -2
  assert.deepEqual(readPowerInterval(normalized('930166968df293a6')), { radius: '3', domain: `[${center - 3},${center + 3}]` })
  const interval = question('c269191c172f125b')
  for (const s of [interval.answer.content.replace(/\$/g, ''), interval.spec.type === 'text' && interval.spec.value]) {
    assert.equal(s, `[${center - 4},${center + 4})`)
  }
  const choiceInterval = question('f1db2c01c6d7ba8a')
  assert.equal(choiceInterval.options!['ABCD'.indexOf(choiceInterval.answer.content)], '$[-2,4)$')

  const geometric = normalized('a2343405cdc288e1')
  const series = question('54e3154d39846d32')
  for (const t of [-0.45, 0, 0.57]) {
    let sum = 0
    let slope = 0
    for (let n = 0; n < 100; n++) {
      sum += 4 * t ** n
      slope += (n + 1) * t ** n
    }
    near(sample(geometric, { x: 4 * t - 1 }), sum, '等比级数求和')
    for (const s of [series.answer.content, series.spec.type === 'text' && series.spec.value]) {
      assert.ok(s)
      near(sample(s, { x: t }), slope, '逐项求导后的和函数')
    }
  }
  const y = printed(normalized('933b8f9816625439'))
  const dy = M.derivative(y, 'x')
  const ddy = M.derivative(dy, 'x')
  near(y.evaluate({ x: 0 }), 2, '初始函数值')
  near(dy.evaluate({ x: 0 }), 5, '初始斜率')
  for (const x of [-1, 0, 0.3, 1]) {
    near(ddy.evaluate({ x }) - 5 * dy.evaluate({ x }) + 6 * y.evaluate({ x }), 0, '回代二阶方程')
  }
  const coeff = question('3476879951f167b0')
  const pair = coeff.options!['ABCD'.indexOf(coeff.answer.content)].replace(/\$|\\ /g, '').split(',').map(s => sample(s))
  assert.deepEqual(pair, [-1 / 2, 0], '由 y″ = −y 取二、三阶初值')
  for (const q of questions.filter(q => q.response === 'math_steps' || q.response === 'blank'))
    assert.ok(checked.has(q.id), `请按新题面复算：${q.stem}`)
}
