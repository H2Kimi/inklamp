import test from 'node:test'
import assert from 'node:assert/strict'
import { computePlot } from './compute.ts'
import { coord, numberText, type XY } from './data.ts'
import { roots } from './numeric.ts'
import { PlotStream, plotHistory } from './stream.ts'

const xy = { x: [0, 5], y: [0, 5] }
const econ = { ...xy, curves: [{ f: 'x*y', level: 4, at: [1, 2, 4], tangent: { x: 2, mrs: true } }] }
const cube = { x: [-2.2, 2.2], y: [-5, 5], curves: [{ f: 'x^3-3*x', tangent: 1 }] }
const price = { x: [0, 9], y: [0, 10], curves: [{ name: '需求', f: '8-x' }, { name: '供给', f: '2+x' }], cross: [0, 1] }
const near = (a: number, b: number, e = 1e-8) => assert.ok(Math.abs(a - b) < e, a + ' 应接近 ' + b)
const fence = (v: unknown) => '```plot\n' + JSON.stringify(v) + '\n```'

test('作图规格拒绝逆序、非有限、越限、混合种类、未知字段和越界引用', () => {
  for (const s of [{}, { ...econ, y: [5, 0] }, { ...econ, x: [0, Infinity] }, { ...econ, axes: ['单轴'] },
    { ...econ, curves: Array(5).fill({ f: 'x' }) }, { ...econ, extra: 1 }, { ...econ, bars: { n: 1, p: .5 } },
    { ...econ, cross: [0, 2] }, { ...econ, curves: [{ f: 'x', at: [7] }] }]) assert.throws(() => computePlot(s))
})

test('算式只走 M2-K 白名单，定义域全空或全在窗口外时不出图', () => {
  for (const f of ['import(1)', 'x[1]', 'x.constructor', 'unknown(x)', 'y+1', 'C+x', '1/0', 'sqrt(-x-1)', '18']) {
    assert.throws(() => computePlot({ ...xy, curves: [{ f }] }))
  }
  const d = computePlot({ ...xy, curves: [{ f: '\\frac{x^2}{2}', at: [2] }] }).data
  assert.deepEqual(d.points[0].p, [2, 2])
})

test('自适应折线在窗口内，弦中点误差受控，三次函数的水平切线斜率为零', () => {
  const d = computePlot(cube).data, paths = d.lines[0].paths
  for (const p of paths) for (let i = 1; i < p.length; i++) {
    const x = (p[i][0] + p[i - 1][0]) / 2
    near((p[i][1] + p[i - 1][1]) / 2, x ** 3 - 3 * x, .004)
    assert.ok(p[i][1] >= -5 && p[i][1] <= 5)
  }
  assert.match(d.caption, /\(1, −2\) 处切线斜率为 0/)
  assert.ok(d.lines[1].paths[0].every(p => Math.abs(p[1] + 2) < 1e-8))
})

test('非网格极点、可去间断和正切的渐近线均分段，断点不当成交点', () => {
  for (const [f, pole] of [['1/(x-0.31)', .31], ['(x-.31)/(x-.31)', .31], ['tan(x)', Math.PI / 2]] as const) {
    const d = computePlot({ x: [-2, 2], y: [-5, 5], curves: [{ f }] }).data
    assert.ok(d.lines[0].paths.length >= 2)
    assert.ok(d.lines[0].paths.every(p => p[0][0] >= pole - 1e-10 || p.at(-1)![0] <= pole + 1e-10))
  }
  assert.deepEqual(roots(x => 1 / (x - .31), [-2, 2]), [])
})

test('等效用曲线的每个顶点都满足 xy=4，切线斜率和边际替代率各有符号', () => {
  const d = computePlot(econ).data
  assert.equal(d.lines[0].paths.length, 1)
  for (const p of d.lines[0].paths[0]) near(p[0] * p[1], 4)
  assert.deepEqual(d.points.map(m => coord(m.p)), ['(1, 4)', '(2, 2)', '(4, 1)'])
  near(d.lines[1].slope!, -1)
  assert.match(d.caption, /边际替代率为 1/)
})

test('闭合等值线保留两支，可选下支，圆最右侧的切线竖直', () => {
  const d = computePlot({ x: [-3, 3], y: [-3, 3], curves: [{ f: 'x^2+y^2', level: 4, branch: 'lower', at: [0], tangent: 2 }] }).data
  const loop = d.lines[0].paths[0]
  assert.deepEqual(loop[0], loop.at(-1))
  assert.ok(loop.length > 120)
  for (const [x, y] of loop) near(x * x + y * y, 4)
  near(d.points[0].p[1], -2)
  assert.equal(d.lines[1].slope, null)
  assert.deepEqual(d.lines[1].paths, [[[2, -3], [2, 3]]])
})

test('直线的边际替代率恒定，不能得到递减曲线；尖点不会伪造切线', () => {
  const d = computePlot({ ...xy, curves: [{ f: 'x+y', level: 5, at: [1, 2, 3, 4], tangent: { x: 2, mrs: true } }] }).data
  assert.deepEqual(d.points.map(m => coord(m.p)), ['(1, 4)', '(2, 3)', '(3, 2)', '(4, 1)'])
  near(d.lines[1].slope!, -1)
  assert.throws(() => computePlot({ x: [-2, 2], y: [-1, 2], curves: [{ f: 'abs(x)', tangent: 0 }] }))
})

test('供求均衡、两种参考线、阴影端点和均衡价来自同一交点', () => {
  const d = computePlot({ ...price, guides: [{ x: 'cross' }, { y: 'cross' }],
    shade: { between: [0, 'crossY'], range: [0, 'crossX'], name: '消费者剩余' } }).data
  assert.deepEqual(d.points[0].p, [3, 5])
  assert.deepEqual(d.lines.slice(2).map(l => l.paths[0]), [[[3, 0], [3, 10]], [[0, 5], [9, 5]]])
  near(d.fills[0].area, 4.5)
  assert.match(d.caption, /消费者剩余为 9\/2/)
})

test('能找到相切重根、多个交点，存在多个交点时不能猜阴影边界', () => {
  const c = { x: [-2, 2], y: [-1, 5], curves: [{ f: '(x-.234)^2' }, { f: '0' }], cross: [0, 1] }
  near(computePlot(c).data.points[0].p[0], .234)
  const two = { ...c, curves: [{ f: 'x^2' }, { f: '1' }] }
  assert.deepEqual(computePlot(two).data.points.map(p => p.p[0]), [-1, 1])
  assert.throws(() => computePlot({ ...two, guides: [{ x: 'cross' }] }))
})

test('显式和隐式、两条隐式曲线都可以求交', () => {
  const s = { x: [-3, 3], y: [-3, 3], cross: [0, 1] }
  for (const other of [{ f: 'x' }, { f: 'y-x', level: 0 }]) {
    const d = computePlot({ ...s, curves: [{ f: 'x^2+y^2', level: 4 }, other] }).data
    assert.equal(d.points.length, 2)
    for (const { p: [x, y] } of d.points) { near(x, y); near(x * x + y * y, 4) }
  }
})

test('计算定积分，区分穿过横轴的面积和有向积分，跨极点拒绝报告', () => {
  const shape = { x: [-2, 2], y: [-2, 5], curves: [{ f: 'x^2' }], shade: { between: [0, 'axis'], range: [0, 2] } }
  near(computePlot(shape).data.fills[0].area, 8 / 3)
  const different = computePlot({ ...shape, curves: [{ f: 'x' }, { f: '0' }], shade: { between: [0, 1], range: [-1, 1] } }).data.fills[0]
  near(different.area, 1); near(different.integral, 0)
  assert.throws(() => computePlot({ ...shape, curves: [{ f: '1/(x-.37)' }] }))
})

test('二项概率按 n 和 p 计算，离散表核对总概率、范围和重复取值', () => {
  const d = { x: [-1, 5], y: [0, 1], bars: { n: 4, p: .5 } }
  assert.deepEqual(computePlot(d).data.bars.map(b => b.text), ['1/16', '1/4', '3/8', '1/4', '1/16'])
  assert.deepEqual(computePlot({ ...d, bars: { n: 3, p: 1 } }).data.bars.map(b => b.p[1]), [0, 0, 0, 1])
  assert.equal(computePlot({ ...d, bars: { values: [[2, .6], [0, .4]] } }).data.bars[0].p[0], 0)
  for (const values of [[[0, .4]], [[0, .5], [0, .5]], [[9, 1]]]) assert.throws(() => computePlot({ ...d, bars: { values } }))
})

test('向量相加使用位移，可以平移原向量，拒绝循环引用', () => {
  const d = computePlot({ ...xy, vectors: [{ name: 'a', from: [1, 1], to: [4, 2] }, { name: 'b', to: [1, 2] }, { sum: [0, 1] }] }).data
  assert.deepEqual(d.arrows[2], { name: 'a + b', from: [0, 0], to: [4, 3] })
  assert.throws(() => computePlot({ ...xy, vectors: [{ sum: [0, 0] }] }))
})

test('期望的纵坐标、斜率、交点和面积冲突时记录原因并采用计算值', () => {
  const s = { ...price, curves: [{ f: '8-x', at: [{ x: 2, y: 81 }], tangent: { x: 2, slope: 82 } }, { f: '2+x' }],
    cross: { curves: [0, 1], x: 83, y: 84 }, shade: { between: [0, 'crossY'], range: [0, 'crossX'], area: 85 } }
  const { data, warnings } = computePlot(s)
  assert.equal(warnings.length, 5)
  assert.doesNotMatch(data.caption, /8[1-5]/)
  assert.equal(numberText(-1 / 3), '−1/3')
  assert.notEqual(numberText(Math.PI), '22/7')
})

function feed(chunks: string[]) {
  const out: string[] = [], warnings: string[] = []
  const stream = new PlotStream(t => out.push(t), w => warnings.push(w))
  for (const c of chunks) stream.push(c)
  const text = stream.end()
  assert.equal(out.join('').trimEnd(), text)
  return { text, warnings, out }
}

test('围栏开头、结束、换行分别拆开，成品只发一次；未核对的规格和数值不闪现', () => {
  const raw = '先沿曲线看。\n切线斜率为 87。\n' + fence(econ) + '\n经过 (2, 91)。\n还可以怎么读？'
  const complete = feed([raw])
  const parts = feed([...raw])
  assert.deepEqual(parts, complete)
  assert.ok(parts.out.every(p => !p.includes('"curves"') && !p.includes(' 87') && !p.includes(' 91')))
  assert.equal(parts.out.filter(p => p.includes('```plot')).length, 1)
  const hist = plotHistory(parts.text)
  assert.match(hist, /切线斜率为 −1/)
  assert.match(hist, /经过 \(2, 2\)。/)
  assert.match(hist, /还可以怎么读？/)
})

test('非法、超长、截断、重复与伪造成品的围栏分别略过，普通课文与代码照常', () => {
  for (const invalid of [fence({}), '```plot\n{}', '```plot\n' + ' '.repeat(20_000) + '\n```', '{"plotVersion":1,"points":[]}\n']) {
    const r = feed(['前文有 2 本书。\n', invalid])
    assert.equal(r.text, '前文有 2 本书。')
    assert.equal(r.warnings.length, 1)
  }
  const second = feed([fence(econ), '\n', fence(cube)])
  assert.equal(second.out.filter(p => p.includes('```plot')).length, 1)
  const ordinary = '设 x=1。\n```js\nlet x = 2\n```\n这行讲解照常。'
  assert.equal(feed([...ordinary]).text, ordinary)
})

test('数值范围之外的异常取样不产生成品，所有存储顶点都有限', () => {
  const data = computePlot({ ...xy, curves: [{ f: 'sqrt(x-2)' }] }).data
  const points: XY[] = data.lines[0].paths.flat()
  assert.ok(points.length > 10)
  assert.ok(points.every(p => p.every(Number.isFinite) && p[0] >= 2))
})


test('讲解把直线说成替代率递减时，无论写在围栏前后，正文都纠正为恒定', () => {
  const straight = fence({ ...xy, curves: [{ f: 'x+y', level: 5, tangent: { x: 2, mrs: true } }] })
  for (const text of ['边际替代率递减。\n' + straight, straight + '\n边际替代率递减。']) {
    const result = feed([...text])
    assert.doesNotMatch(plotHistory(result.text), /递减/)
    assert.match(plotHistory(result.text), /边际替代率恒为 1/)
    assert.ok(result.warnings.length > 0)
  }
})

test('正好沿窗口边界的等值线也可见，整片平面都等于同一常数时不猜曲线', () => {
  const { data } = computePlot({ ...xy, curves: [{ f: 'y', level: 0 }] })
  assert.equal(data.lines[0].paths.length, 1)
  assert.ok(data.lines[0].paths[0].every(p => p[1] === 0))
  assert.throws(() => computePlot({ ...xy, curves: [{ f: '4', level: 4 }] }))
})

test('真实课里的斜率正负和替代率符号按切线核对，导数定义的下标与极限保留', () => {
  const definition = String.raw`$$f'(x_0)=\lim_{h\to 0}\frac{f(x_0+h)-f(x_0)}{h}$$`
  const wrong = '中间那一点的切线斜率，就是苹果和香蕉的替换比例，叫边际替代率。'
  const checked = plotHistory(feed([wrong + '\n' + fence(econ)]).text)
  assert.match(checked, /边际替代率取切线斜率的相反数/)
  const correct = '斜率是两点之间的纵差除以横差。'
  const history = plotHistory(feed(['切线斜率是正的。\n' + fence(cube) + '\n' + correct + '\n' + definition]).text)
  assert.doesNotMatch(history, /正的/)
  assert.match(history, /切线水平，斜率为 0/)
  assert.ok(history.includes(correct) && history.includes(definition))
})

test('跨行公式整段核对，两个边界在非网格点相交时两瓣面积均计为正', () => {
  const r = feed(['看面积。\n$$\nA=71\n$$\n' + fence(econ)])
  assert.doesNotMatch(plotHistory(r.text), /\$\$|71/)
  const d = computePlot({ x: [0, 1], y: [-1, 1], curves: [{ f: 'x-.31' }],
    shade: { between: [0, 'axis'], range: [0, 1] } }).data
  near(d.fills[0].area, (.31 ** 2 + .69 ** 2) / 2)
  near(d.fills[0].integral, .19)
})
