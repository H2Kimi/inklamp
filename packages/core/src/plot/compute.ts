import { coord, numberText as fmt, type PlotData, type XY } from './data.ts'
import { expression } from './expression.ts'
import { clipLine, contour, derivative, inside, integrate, lerp, roots, sample, span, type Field, type Fn } from './numeric.ts'
import { plotSpec, type CurveSpec } from './spec.ts'

type Curve = { value: Fn; field: Field; paths: XY[][]; cuts: number[]; implicit: boolean; title: string; name: string }
const fail = (reason: string): never => { throw new Error(reason) }
const has = (p: XY, x: XY, y: XY) => inside(p[0], x) && inside(p[1], y)
type Label = (name: string | undefined, otherwise: string) => string

function makeCurve(spec: CurveSpec, data: PlotData, charge: () => void, label: Label): Curve {
  const { x, y } = data, implicit = spec.level !== undefined
  const exp = expression(spec.f, implicit)
  const field: Field = (u, v) => { charge(); return exp.value(u, v) - (spec.level ?? v) }
  const cuts = implicit ? [] : exp.guards.flatMap(g => roots(t => { charge(); return g(t, 0) }, x))
  const value: Fn = implicit ? u => {
    const found = roots(v => field(u, v), y, 80)
    return (spec.branch === 'lower' ? found[0] : found.at(-1)) ?? NaN
  } : u => { charge(); return exp.value(u, 0) }
  const paths = implicit ? contour(field, x, y) : sample(value, x, y, cuts)
  if (!paths.length) fail('范围里没有可画的曲线')
  const formula = implicit ? exp.pretty + ' = ' + fmt(spec.level!) : 'y = ' + exp.pretty
  const name = label(spec.name, formula)
  const title = name === formula ? formula : name + '（' + formula + '）'
  data.lines.push({ name, kind: 'curve', paths })
  return { value, field, paths, cuts, implicit, title, name }
}

function intersections(a: Curve, b: Curve, data: PlotData): XY[] {
  const { x, y } = data
  if (!a.implicit || !b.implicit) {
    const [one, other] = a.implicit ? [b, a] : [a, b]
    return roots(t => other.field(t, one.value(t)), x, 256)
      .map((t): XY => [t, one.value(t)]).filter(p => has(p, x, y))
  }
  // 在第一条等值线的每条小弦上找第二条等值线，再用两元牛顿迭代把点移回两条曲线。
  const hits: XY[] = []
  for (const path of a.paths) for (let i = 1; i < path.length; i++) {
    const l = path[i - 1], r = path[i]
    const at = (t: number): XY => [lerp(l[0], r[0], t), lerp(l[1], r[1], t)]
    for (const t of roots(t => b.field(...at(t)), [0, 1], 4)) {
      let [u, v] = at(t)
      for (let j = 0; j < 6; j++) {
        const fa = a.field(u, v), fb = b.field(u, v)
        if (fa === 0 && fb === 0) break
        const ax = derivative(s => a.field(s, v), u, x), ay = derivative(s => a.field(u, s), v, y)
        const bx = derivative(s => b.field(s, v), u, x), by = derivative(s => b.field(u, s), v, y)
        const det = ax * by - ay * bx
        if (!det) break
        u -= (by * fa - ay * fb) / det
        v -= (ax * fb - bx * fa) / det
      }
      if (has([u, v], x, y) && Math.abs(a.field(u, v)) < 1e-7 && Math.abs(b.field(u, v)) < 1e-7 &&
        !hits.some(p => Math.abs(p[0] - u) < span(x) * 1e-7 && Math.abs(p[1] - v) < span(y) * 1e-7)) hits.push([u, v])
    }
  }
  return hits
}

/** 唯一的数值入口；警告只给调用者，不含模型原文。 */
export function computePlot(input: unknown): { data: PlotData; warnings: string[] } {
  const parsed = plotSpec.safeParse(input)
  if (!parsed.success) fail('图的字段、数量或坐标范围有误')
  const s = parsed.data!, { x, y } = s
  if ([s.curves, s.bars, s.vectors].filter(Boolean).length !== 1) fail('请选择曲线、分布或向量')
  if (!s.curves && (s.cross || s.guides || s.shade)) fail('辅助线和阴影需要曲线')
  let budget = 600_000
  const charge = () => { if (--budget < 0) fail('绘图计算超过限额') }
  const data: PlotData = {
    plotVersion: 1, x, y, axes: s.axes ?? ['x', 'y'], equal: s.equal ?? (!!s.vectors || (!s.bars && span(x) / span(y) >= .68 && span(x) / span(y) <= 3)),
    lines: [], points: [], fills: [], bars: [], arrows: [], caption: '',
  }
  const warnings = new Set<string>(), captions: string[] = []
  const label: Label = (name, otherwise) => {
    if (!name) return otherwise
    if (!/[\d=^]/.test(name) || /^[a-zA-Z]+\d{1,3}$/.test(name)) return name
    warnings.add('标注中的数值已按算式重新生成')
    return otherwise
  }
  function check(given: number | undefined, actual: number, what: string) {
    if (given !== undefined && Math.abs(given - actual) > 1e-7 * Math.max(1, Math.abs(actual))) warnings.add(what + '与函数不符，已采用计算值')
  }
  function mark(p: XY, name = '') {
    if (!has(p, x, y)) fail('标注点在范围外或没有定义')
    const text = (name ? name + ' ' : '') + coord(p)
    const old = data.points.find(m => m.p[0] === p[0] && m.p[1] === p[1])
    if (!old) data.points.push({ p, text })
    else if (name) old.text = text
  }
  const curves = (s.curves ?? []).map(spec => makeCurve(spec, data, charge, label))
  const curve = (i: number) => curves[i] ?? fail('引用的曲线不存在')
  for (const [i, spec] of (s.curves ?? []).entries()) {
    const c = curves[i]
    let sentence = c.title
    const places = (spec.at ?? []).map(supplied => {
      const a = typeof supplied === 'number' ? { x: supplied } : supplied
      const p: XY = [a.x, c.value(a.x)]
      mark(p, label(a.name, '')); check(a.y, p[1], '点的纵坐标')
      return coord(p)
    })
    if (places.length) sentence += ' 经过 ' + places.join('、')
    if (spec.tangent !== undefined) {
      const t = typeof spec.tangent === 'number' ? { x: spec.tangent } : spec.tangent
      const p: XY = [t.x, c.value(t.x)]
      mark(p)
      const dx = c.implicit ? derivative(u => c.field(u, p[1]), p[0], x) : derivative(c.value, p[0], x)
      const dy = c.implicit ? derivative(v => c.field(p[0], v), p[1], y) : -1
      if (!Number.isFinite(dx + dy) || (dy === 0 && dx === 0)) fail('这个点没有可确定的切线')
      const vertical = dy === 0
      const slope = -dx / dy
      const paths = vertical ? [[p[0], y[0]], [p[0], y[1]]] as XY[] :
        clipLine([x[0], p[1] + slope * (x[0] - p[0])], [x[1], p[1] + slope * (x[1] - p[0])], x, y)
      if (!paths.length) fail('切线在范围外')
      const slopeText = vertical ? '竖直切线' : '斜率 ' + fmt(slope)
      if (vertical && t.slope !== undefined) warnings.add('竖直切线没有有限斜率')
      else check(t.slope, slope, '切线斜率')
      data.lines.push({ kind: 'tangent', name: t.showSlope === false ? '切线' : slopeText, paths: [paths], slope: vertical ? null : slope, mrs: !!t.mrs })
      sentence += '，在 ' + coord(p) + ' 处' + (vertical ? '切线竖直' : t.showSlope === false ? '画出切线' : '切线斜率为 ' + fmt(slope))
      if (t.mrs && !vertical) sentence += '，边际替代率为 ' + fmt(-slope)
    }
    captions.push(sentence)
  }
  let crosses: XY[] = []
  if (s.cross) {
    const ref = Array.isArray(s.cross) ? { curves: s.cross } : s.cross
    const [a, b] = ref.curves
    if (a === b) fail('需要两条不同的曲线')
    crosses = intersections(curve(a), curve(b), data)
    if (!crosses.length || crosses.length > 12) fail('范围内没有可单独标注的交点')
    const name = label(ref.name, '交点')
    crosses.forEach(p => mark(p, name))
    if (crosses.length === 1) { check(ref.x, crosses[0][0], '交点横坐标'); check(ref.y, crosses[0][1], '交点纵坐标') }
    captions.push(name + '为 ' + crosses.map(coord).join('、'))
  }
  const single = () => crosses.length === 1 ? crosses[0] : fail('引用交点时范围里需要恰有一个交点')
  for (const g of s.guides ?? []) {
    const horizontal = 'y' in g
    const arg = horizontal ? g.y : g.x, v = arg === 'cross' ? single()[horizontal ? 1 : 0] : arg
    if (!inside(v, horizontal ? y : x)) fail('参考线在范围外')
    const paths: XY[] = horizontal ? [[x[0], v], [x[1], v]] : [[v, y[0]], [v, y[1]]]
    const name = label(g.name, horizontal ? 'y' : 'x') + ' = ' + fmt(v)
    data.lines.push({ name, kind: 'guide', paths: [paths] })
    captions.push('参考线 ' + name)
  }
  if (s.shade) {
    const sh = s.shade, [first, second] = sh.between, top = curve(first)
    const [a, b] = sh.range.map(arg => arg === 'crossX' ? single()[0] : arg)
    if (!(a < b && inside(a, x) && inside(b, x))) fail('阴影的区间有误')
    if (first === second) fail('阴影要有两条不同的边界')
    const bottom = typeof second === 'number' ? curve(second) : null
    const base = second === 'crossY' ? single()[1] : 0
    if ([...top.cuts, ...(bottom?.cuts ?? [])].some(t => t >= a && t <= b)) fail('阴影区间跨过函数断点')
    const values = new Map<number, XY>()
    function ends(t: number): XY {
      if (values.has(t)) return values.get(t)!
      const pair: XY = [top.value(t), bottom ? bottom.value(t) : base]
      if (!pair.every(v => inside(v, y))) fail('阴影边界超出范围或没有定义')
      values.set(t, pair)
      return pair
    }
    const gap = (t: number) => { const [u, v] = ends(t); return u - v }
    const knots = [a, ...roots(gap, [a, b], 64).filter(t => t > a && t < b), b]
    let area = 0, integral = 0
    for (let i = 1; i < knots.length; i++) {
      area += integrate(t => Math.abs(gap(t)), knots[i - 1], knots[i])
      integral += integrate(gap, knots[i - 1], knots[i])
    }
    check(sh.area, area, '阴影面积')
    const edge = (k: number) => {
      const paths = sample(t => ends(t)[k], [a, b], y)
      if (paths.length !== 1 || paths[0][0][0] !== a || Math.abs(paths[0].at(-1)![0] - b) > (b - a) * 1e-9) fail('阴影边界不连续')
      return paths[0]
    }
    const polygon = [...edge(0), ...edge(1).reverse()]
    const tx = lerp(a, b, .45), [v, w] = ends(tx), name = label(sh.name, '面积')
    data.fills.push({ area, integral, polygon, label: { p: [tx, (v + w) / 2], text: name + ' ' + fmt(area) } })
    captions.push('从 ' + fmt(a) + ' 到 ' + fmt(b) + ' 的' + name + '为 ' + fmt(area) +
      (Math.abs(integral - area) > 1e-8 ? '，有向积分为 ' + fmt(integral) : ''))
  }
  if (s.bars) {
    const d = s.bars
    let values: XY[]
    if ('values' in d) values = [...d.values].sort((a, b) => a[0] - b[0])
    else {
      let choose = 1
      values = Array.from({ length: d.n + 1 }, (_, k) => {
        const probability = choose * d.p ** k * (1 - d.p) ** (d.n - k)
        choose *= (d.n - k) / (k + 1)
        return [k, probability]
      })
    }
    if (Math.abs(values.reduce((a, p) => a + p[1], 0) - 1) > 1e-8 || !inside(0, y)) fail('离散概率之和应为一，纵轴应包含零')
    const gap = values.length === 1 ? span(x) / 2 : Math.min(...values.slice(1).map((p, i) => p[0] - values[i][0]))
    if (!gap || values.some(p => !has(p, x, y))) fail('柱子的取值重复或超出范围')
    data.bars = values.map(p => ({ p, width: gap * .62, text: fmt(p[1]) }))
    const peak = Math.max(...values.map(p => p[1]))
    captions.push(('n' in d ? '二项分布 B(' + d.n + ', ' + fmt(d.p) + ')' : '离散分布') + ' 在 ' +
      values.filter(p => Math.abs(p[1] - peak) < 1e-12).map(p => fmt(p[0])).join('、') + ' 处概率最高，为 ' + fmt(peak))
  }
  for (const [i, v] of (s.vectors ?? []).entries()) {
    const from: XY = 'from' in v && v.from ? v.from : [0, 0]
    let to: XY, name = label(v.name, String.fromCharCode(97 + i))
    if ('sum' in v) {
      const parts = v.sum.map(k => data.arrows[k] ?? fail('向量和只能引用前面已画的向量'))
      to = [0, 0]
      for (const part of parts) { to[0] += part.to[0] - part.from[0]; to[1] += part.to[1] - part.from[1] }
      name = parts.map(v => v.name).join(' + ')
    } else to = v.to
    if (!has(from, x, y) || !has(to, x, y)) fail('向量端点超出范围')
    data.arrows.push({ from, to, name })
    captions.push(name + ' 从 ' + coord(from) + ' 指向 ' + coord(to))
  }
  data.caption = captions.join('，') + '。'
  return { data, warnings: [...warnings] }
}
