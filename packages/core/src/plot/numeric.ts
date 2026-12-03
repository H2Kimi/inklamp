import type { XY } from './data.ts'

export type Fn = (x: number) => number
export type Field = (x: number, y: number) => number
export const span = ([a, b]: XY) => b - a
export const inside = (v: number, [lo, hi]: XY) => v >= lo && v <= hi
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** 括住的变号区间也可能跨越极点；用残差检验，只接纳确实逼近零的位置。 */
function bisect(f: Fn, a: number, b: number, fa: number, fb: number): number {
  if (fa === 0) return a
  if (fb === 0) return b
  const tolerance = Math.max(Math.abs(fa), Math.abs(fb)) * 1e-8
  for (let i = 0; i < 48; i++) {
    const c = (a + b) / 2, fc = f(c)
    if (!Number.isFinite(fc)) return NaN
    if (fc === 0) return c
    if ((fc < 0) === (fa < 0)) { a = c; fa = fc }
    else { b = c; fb = fc }
  }
  const x = Math.abs(fa) < Math.abs(fb) ? a : b
  return Math.abs(f(x)) <= tolerance ? x : NaN
}

/** 在局部极小值处收窄 |f|，也能找到两条曲线相切时的重根。 */
export function roots(f: Fn, domain: XY, count = 128): number[] {
  const xs = Array.from({ length: count + 1 }, (_, i) => lerp(...domain, i / count))
  const ys = xs.map(f)
  if (ys.every(y => y === 0)) return []
  const hits: number[] = []
  for (let i = 0; i <= count; i++) {
    if (!Number.isFinite(ys[i])) continue
    if (ys[i] === 0) { hits.push(xs[i]); continue }
    if (i < count && Number.isFinite(ys[i + 1]) && ys[i] * ys[i + 1] < 0) {
      hits.push(bisect(f, xs[i], xs[i + 1], ys[i], ys[i + 1]))
    }
    if (i === 0 || i === count) continue
    const prev = Math.abs(ys[i - 1]), next = Math.abs(ys[i + 1]), mid = Math.abs(ys[i])
    if (!Number.isFinite(prev + next) || mid >= prev || mid > next || ys[i - 1] * ys[i + 1] <= 0) continue
    let a = xs[i - 1], b = xs[i + 1]
    for (let j = 0; j < 48; j++) {
      const l = lerp(a, b, 1 / 3), r = lerp(a, b, 2 / 3)
      if (Math.abs(f(l)) < Math.abs(f(r))) b = r
      else a = l
    }
    const x = (a + b) / 2
    if (Math.abs(f(x)) < Math.max(prev, next) * 1e-10) hits.push(x)
  }
  return hits.filter(Number.isFinite).sort((a, b) => a - b).filter((x, i, arr) => i === 0 || x - arr[i - 1] > span(domain) * 1e-7)
}

/** 用左右割线检查尖点，再对中心差分作外推。 */
export function derivative(f: Fn, x: number, range: XY): number {
  const h = Math.max(1e-8, Math.min(span(range), Math.max(1, Math.abs(x))) * 1e-4)
  const v = f(x)
  const slopes = (d: number) => [(v - f(x - d)) / d, (f(x + d) - v) / d]
  const [l, r] = slopes(h), [ll, rr] = slopes(h / 4)
  const d = ((ll + rr) * 16 - (l + r)) / 30
  if (!Number.isFinite(d) || (Math.abs(ll - rr) > 1e-5 * Math.max(1, Math.abs(d)) && Math.abs(ll - rr) > .6 * Math.abs(l - r))) return NaN
  return Math.abs(d) < 1e-10 && Math.abs(l + r) < 1e-7 ? 0 : d
}

/** 线段裁切，保留边界上的交点。 */
export function clipLine(a: XY, b: XY, x: XY, y: XY): XY[] {
  let lo = 0, hi = 1
  for (const [k, range] of [x, y].entries()) {
    const delta = b[k] - a[k]
    if (!Number.isFinite(delta)) return []
    if (delta === 0) { if (!inside(a[k], range)) return []; continue }
    const l = (range[0] - a[k]) / delta, r = (range[1] - a[k]) / delta
    lo = Math.max(lo, Math.min(l, r))
    hi = Math.min(hi, Math.max(l, r))
  }
  if (lo >= hi) return []
  const at = (t: number): XY => t === 0 ? a : t === 1 ? b : [lerp(a[0], b[0], t), lerp(a[1], b[1], t)]
  return [at(lo), at(hi)]
}

/** 取四分点检验弦误差。跨过非有限点、未收敛的跳跃或分母零点时另起一段。 */
export function sample(f: Fn, x: XY, y: XY, breaks: number[] = []): XY[][] {
  const paths: XY[][] = []
  let path: XY[] = []
  function part(a: number, b: number, fa: number, fb: number, depth: number) {
    const m = (a + b) / 2, fm = f(m), l = f((a + m) / 2), r = f((m + b) / 2)
    const values = [fa, l, fm, r, fb]
    if (values.every(v => !Number.isFinite(v) || v > y[1]) || values.every(v => !Number.isFinite(v) || v < y[0])) {
      path = []
      return
    }
    const err = Math.max(Math.abs(l - lerp(fa, fb, .25)), Math.abs(fm - lerp(fa, fb, .5)), Math.abs(r - lerp(fa, fb, .75)))
    if (!Number.isFinite(err) || err > span(y) / 3000) {
      if (depth === 9) { path = []; return }
      part(a, m, fa, fm, depth + 1)
      part(m, b, fm, fb, depth + 1)
      return
    }
    const clipped = clipLine([a, fa], [b, fb], x, y)
    if (!clipped.length) { path = []; return }
    const [first, last] = clipped, tail = path.at(-1)
    if (!tail || tail[0] !== first[0] || tail[1] !== first[1]) {
      path = [first]
      paths.push(path)
    }
    path.push(last)
  }
  const bounds = [x[0], ...breaks.filter(t => t > x[0] && t < x[1]).sort((a, b) => a - b), x[1]]
  for (let k = 1; k < bounds.length; k++) {
    path = []
    const gap = Math.min(span(x) * 1e-10, (bounds[k] - bounds[k - 1]) / 100)
    const a = bounds[k - 1] + (k > 1 ? gap : 0), b = bounds[k] - (k < bounds.length - 1 ? gap : 0)
    const n = Math.max(1, Math.ceil((b - a) / span(x) * 96))
    let prev = a, value = f(prev)
    for (let i = 1; i <= n; i++) {
      const next = lerp(a, b, i / n), end = f(next)
      part(prev, next, value, end, 0)
      prev = next; value = end
    }
  }
  return paths
}

/** 等值线用方格的公共边共用根，按边相邻关系串成折线；鞍点用格心的符号消歧。 */
export function contour(f: Field, x: XY, y: XY): XY[][] {
  const n = 80
  const xs = Array.from({ length: n + 1 }, (_, i) => lerp(...x, i / n))
  const ys = Array.from({ length: n + 1 }, (_, i) => lerp(...y, i / n))
  const grid = ys.map(v => xs.map(u => f(u, v)))
  if (grid.every(row => row.every(v => v === 0))) return []
  const vertices: XY[] = [], ids = new Map<string, number>(), edges = new Map<string, number>()
  const neighbors: number[][] = []
  function vertex(p: XY): number {
    const key = p.join(',')
    const old = ids.get(key)
    if (old !== undefined) return old
    const id = vertices.length
    ids.set(key, id); vertices.push(p); neighbors.push([])
    return id
  }
  function edge(i: number, j: number, vertical: boolean): number {
    const key = [i, j, +vertical].join(',')
    if (edges.has(key)) return edges.get(key)!
    const a = grid[j][i], b = vertical ? grid[j + 1][i] : grid[j][i + 1]
    let id = -1
    if (Number.isFinite(a) && Number.isFinite(b) && (a < 0) !== (b < 0)) {
      const t = vertical ? bisect(v => f(xs[i], v), ys[j], ys[j + 1], a, b) : bisect(u => f(u, ys[j]), xs[i], xs[i + 1], a, b)
      if (Number.isFinite(t)) {
        const p: XY = vertical ? [xs[i], t] : [t, ys[j]]
        id = vertex(p)
      }
    }
    edges.set(key, id)
    return id
  }
  const link = (a: number, b: number) => {
    if (a !== b && a >= 0 && b >= 0 && !neighbors[a].includes(b)) { neighbors[a].push(b); neighbors[b].push(a) }
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = grid[j][i], b = grid[j][i + 1], c = grid[j + 1][i + 1], d = grid[j + 1][i]
    if (![a, b, c, d].every(Number.isFinite) || [b, c, d].every(v => (v < 0) === (a < 0))) continue
    const e = [edge(i, j, false), edge(i + 1, j, true), edge(i, j + 1, false), edge(i, j, true)]
    const hits = e.filter(v => v >= 0)
    if (hits.length === 2) link(hits[0], hits[1])
    if (hits.length === 4) {
      const center = f((xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2)
      if ((center < 0) === (a < 0)) { link(e[0], e[1]); link(e[2], e[3]) }
      else { link(e[0], e[3]); link(e[1], e[2]) }
    }
  }
  // 等值线若恰好沿格边（包括窗口边界），格心可能都同号。核实边中点再连。
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    if (grid[j][i] !== 0) continue
    const p: XY = [xs[i], ys[j]]
    if (i < n && grid[j][i + 1] === 0 && f((xs[i] + xs[i + 1]) / 2, ys[j]) === 0)
      link(vertex(p), vertex([xs[i + 1], ys[j]]))
    if (j < n && grid[j + 1][i] === 0 && f(xs[i], (ys[j] + ys[j + 1]) / 2) === 0)
      link(vertex(p), vertex([xs[i], ys[j + 1]]))
  }
  const paths: XY[][] = []
  function walk(start: number) {
    let i = start
    const path = [vertices[i]]
    while (neighbors[i].length) {
      const next = neighbors[i].pop()!
      neighbors[next].splice(neighbors[next].indexOf(i), 1)
      path.push(vertices[next]); i = next
    }
    if (path.length > 1) paths.push(path)
  }
  neighbors.forEach((links, i) => { if (links.length === 1) walk(i) })
  neighbors.forEach((links, i) => { if (links.length) walk(i) })
  return paths
}

/** 分段自适应辛普森积分；奇点、误差未收敛均不报告面积。 */
export function integrate(f: Fn, a: number, b: number): number {
  const simpson = (h: number, l: number, m: number, r: number) => h * (l + 4 * m + r) / 6
  function refine(l: number, r: number, fl: number, fm: number, fr: number, tol: number, depth: number): number {
    const m = (l + r) / 2, h = r - l, u = f((l + m) / 2), v = f((m + r) / 2)
    const both = simpson(h / 2, fl, u, fm) + simpson(h / 2, fm, v, fr)
    const delta = both - simpson(h, fl, fm, fr)
    if (!Number.isFinite(delta)) throw new Error('阴影区间内函数没有定义')
    if (Math.abs(delta) <= 15 * tol) return both + delta / 15
    if (!depth) throw new Error('阴影面积未收敛')
    return refine(l, m, fl, u, fm, tol / 2, depth - 1) + refine(m, r, fm, v, fr, tol / 2, depth - 1)
  }
  let total = 0
  for (let i = 0; i < 16; i++) {
    const l = lerp(a, b, i / 16), r = lerp(a, b, (i + 1) / 16)
    const fl = f(l), fm = f((l + r) / 2), fr = f(r)
    const tol = 1e-9 * Math.max(1 / 16, Math.abs(simpson(r - l, fl, fm, fr)))
    total += refine(l, r, fl, fm, fr, tol, 16)
  }
  return total
}
