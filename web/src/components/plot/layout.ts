import { coord, type PlotData, type XY } from '../../../../packages/core/src/plot/data.ts'

type Rect = { l: number; t: number; r: number; b: number }
type Tag = { text: string; p: XY; x: number; y: number; leader: boolean }
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n))
const overlap = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b
const widthOf = (text: string) => Array.from(text).reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 13 : /[ .,il]/.test(c) ? 4 : 7.6), 0)

/** 刻度取 1、2、5 的十进倍数，在概率图上也保留整洁的小数。 */
function ticks([a, b]: XY, count: number) {
  const target = (b - a) / Math.max(2, count), base = 10 ** Math.floor(Math.log10(target))
  const nice = [1, 2, 2.5, 5, 10]
  const step = base * nice.reduce((best, n) => Math.abs(Math.log(base * n / target)) < Math.abs(Math.log(base * best / target)) ? n : best)
  const first = Math.ceil(a / step - 1e-10), last = Math.floor(b / step + 1e-10)
  return Array.from({ length: last - first + 1 }, (_, i) => +(step * (i + first)).toPrecision(11))
}

export function layout(d: PlotData, width: number) {
  const height = Math.round(clamp(width * .73, 240, 355))
  const yt = ticks(d.y, Math.floor((height - 50) / 39))
  const margin = Math.max(29, ...yt.map(v => widthOf(String(v)) + 10))
  const area = { l: margin, r: width - 12, t: 28, b: height - 31 }
  const dx = d.x[1] - d.x[0], dy = d.y[1] - d.y[0]
  if (d.equal) {
    const scale = Math.min((area.r - area.l) / dx, (area.b - area.t) / dy)
    const extraX = (area.r - area.l - scale * dx) / 2, extraY = (area.b - area.t - scale * dy) / 2
    area.l += extraX; area.r -= extraX; area.t += extraY; area.b -= extraY
  }
  const X = (n: number) => area.l + (n - d.x[0]) / dx * (area.r - area.l)
  const Y = (n: number) => area.b - (n - d.y[0]) / dy * (area.b - area.t)
  const pixel = (p: XY): XY => [X(p[0]), Y(p[1])]
  const world = (p: XY): XY => [d.x[0] + (p[0] - area.l) / (area.r - area.l) * dx, d.y[0] + (area.b - p[1]) / (area.b - area.t) * dy]
  const xt = ticks(d.x, Math.max(3, Math.floor((area.r - area.l) / 46)))
  // 柱状图的纵轴放在最左边，免得穿过第 0 根柱子
  const x0 = d.bars.length ? area.l : X(clamp(0, ...d.x)), y0 = Y(clamp(0, ...d.y))
  const axisX = [area.r, Math.max(area.t + 12, y0 - 8)] as XY
  const axisY = [Math.min(x0, width - widthOf(d.axes[1]) - 3), area.t - 10] as XY
  const occupied: Rect[] = [
    { l: area.r - widthOf(d.axes[0]) - 2, t: axisX[1] - 13, r: area.r + 2, b: axisX[1] + 3 },
    { l: axisY[0], t: axisY[1] - 13, r: axisY[0] + widthOf(d.axes[1]), b: axisY[1] + 2 },
    ...yt.map(y => ({ l: Math.max(0, area.l - widthOf(String(y)) - 9), r: area.l - 4, t: Y(y) - 7, b: Y(y) + 7 })),
    ...xt.map(x => ({ l: X(x) - widthOf(String(x)) / 2, r: X(x) + widthOf(String(x)) / 2, t: area.b + 5, b: area.b + 20 })),
    ...d.points.map(({ p }) => ({ l: X(p[0]) - 5, r: X(p[0]) + 5, t: Y(p[1]) - 5, b: Y(p[1]) + 5 })),
  ]
  occupied.push({ l: area.l, t: y0 - 2, r: area.r, b: y0 + 2 }, { l: x0 - 2, t: area.t, r: x0 + 2, b: area.b })
  // 曲线本身也要避开：沿每条线每隔约 6 像素取一点，标注不能压在线上（阴影的标注例外，见下）
  const strokes: Rect[] = []
  for (const line of d.lines) for (const path of line.paths) {
    const ps = path.map(pixel)
    for (let i = 0; i < ps.length; i++) {
      const [x1, y1] = ps[i], [x2, y2] = ps[i + 1] ?? ps[i]
      const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 6))
      for (let k = 0; k < steps; k++) {
        const x = x1 + (x2 - x1) * k / steps, y = y1 + (y2 - y1) * k / steps
        if (x >= area.l - 4 && x <= area.r + 4 && y >= area.t - 4 && y <= area.b + 4) strokes.push({ l: x - 3, t: y - 3, r: x + 3, b: y + 3 })
      }
    }
  }
  const tags: Tag[] = []
  function place(text: string, anchors: XY[], centered = false) {
    const w = widthOf(text) + 5
    const next = (p: XY, ox: number, oy: number) => {
      const x = clamp(p[0] + ox, w / 2 + 3, width - w / 2 - 3), y = clamp(p[1] + oy, 13, height - 9)
      const box = { l: x - w / 2 - 2, r: x + w / 2 + 2, t: y - 9, b: y + 9 }
      if (w > width - 8 || occupied.some(rect => overlap(rect, box))) return false
      occupied.push(box)
      const distance = Math.hypot(Math.max(0, Math.abs(x - p[0]) - w / 2), y - p[1])
      tags.push({ text, p, x, y, leader: distance > 19 })
      return true
    }
    for (const offset of [0, 14, 30]) {
      for (const p of anchors) {
        if (centered && !offset && next(p, 0, 0)) return
        for (const [ox, oy] of [[w / 2 + 5, -10], [-w / 2 - 5, -10], [0, -17], [0, 17], [w / 2 + 5, 12], [-w / 2 - 5, 12]]) {
          if (next(p, ox, oy + Math.sign(oy) * offset)) return
        }
      }
    }
  }
  for (const f of d.fills) place(f.label.text, [pixel(f.label.p)], true)
  occupied.push(...strokes)
  for (const m of d.points) place(m.text, [pixel(m.p)])
  for (const a of d.arrows) place(a.name + ' ' + coord(a.to), [pixel(a.to)])
  const barEvery = Math.max(1, Math.ceil(d.bars.length * 40 / (area.r - area.l)))
  for (const [i, bar] of d.bars.entries()) if (i % barEvery === 0) {
    const p = pixel(bar.p); place(bar.text, [[p[0], p[1] - 12]], true)
  }
  for (const line of d.lines) {
    // 以屏幕弧长布置标注，切线只有两个端点时也能贴在线段内部。
    const longest = line.paths.reduce((a, b) => b.length > a.length ? b : a, [])
    const ps = longest.map(pixel), lengths = [0]
    for (let i = 1; i < ps.length; i++) lengths.push(lengths[i - 1] + Math.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1]))
    const total = lengths.at(-1) ?? 0
    if (!total) continue
    const anchors = [.74, .28, .53, .88, .12].map(r => {
      const i = Math.max(1, lengths.findIndex(v => v >= r * total)), t = (r * total - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1)
      return [ps[i - 1][0] + t * (ps[i][0] - ps[i - 1][0]), ps[i - 1][1] + t * (ps[i][1] - ps[i - 1][1])] as XY
    })
    place(line.name, anchors)
  }
  return { width, height, area, xt, yt, x0, y0, axisX, axisY, tags, X, Y, pixel, world }
}
