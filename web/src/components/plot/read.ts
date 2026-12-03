import type { PlotData, XY } from '../../../../packages/core/src/plot/data.ts'

const obj = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object'
const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const str = (s: unknown): s is string => typeof s === 'string' && s.length <= 600
const pair = (p: unknown): p is XY => Array.isArray(p) && p.length === 2 && p.every(num)
const range = (p: unknown): p is XY => pair(p) && p[1] - p[0] >= 1e-7 && p.every(n => Math.abs(n) <= 1e6)
const list = (a: unknown, max: number, valid: (v: unknown) => boolean) => Array.isArray(a) && a.length <= max && a.every(valid)
const mark = (m: unknown) => obj(m) && pair(m.p) && str(m.text)

/** 历史、导入的文字也走同一入口。只接收有限坐标，文字通过 React 文本节点呈现。 */
export function readPlot(payload: string): PlotData | null {
  if (!payload.length || payload.length > 180_000) return null
  try {
    // 原有课堂排版可能给 x^4 等文字加上一对美元符；服务端的标注字段不含美元符。
    const d: unknown = JSON.parse(payload.replaceAll('$', ''))
    if (!obj(d) || d.plotVersion !== 1 || !range(d.x) || !range(d.y) || typeof d.equal !== 'boolean' ||
      !Array.isArray(d.axes) || d.axes.length !== 2 || !d.axes.every(str) ||
      typeof d.caption !== 'string' || d.caption.length > 6000 ||
      !list(d.lines, 16, l => obj(l) && str(l.name) && ['curve', 'tangent', 'guide'].includes(String(l.kind)) &&
        list(l.paths, 1600, p => list(p, 8000, pair) && (p as XY[]).length >= 2)) ||
      !list(d.points, 60, mark) || !list(d.fills, 2, s => obj(s) && list(s.polygon, 8000, pair) && mark(s.label) && num(s.area) && num(s.integral)) ||
      !list(d.bars, 41, b => obj(b) && pair(b.p) && num(b.width) && b.width > 0 && str(b.text)) ||
      !list(d.arrows, 4, a => obj(a) && pair(a.from) && pair(a.to) && str(a.name))) return null
    return d as unknown as PlotData
  } catch { return null }
}
