/** 已算好的平面图。浏览器只读这些坐标和文字。 */
export type XY = [number, number]
export type Segment = XY[]
export type Stroke = { name: string; kind: 'curve' | 'tangent' | 'guide'; paths: Segment[]; slope?: number | null; mrs?: boolean }
export type Mark = { p: XY; text: string }
export interface PlotData {
  plotVersion: 1
  x: XY
  y: XY
  axes: [string, string]
  equal: boolean
  lines: Stroke[]
  points: Mark[]
  fills: { polygon: XY[]; label: Mark; area: number; integral: number }[]
  bars: { p: XY; width: number; text: string }[]
  arrows: { from: XY; to: XY; name: string }[]
  caption: string
}

/** 同一套显示规则用于图注、关键点和指针读数。只把足够接近的简单分数写成分数。 */
export function numberText(n: number): string {
  if (n === 0) return '0'
  const sign = n < 0 ? '−' : ''
  const v = Math.abs(n)
  for (let d = 1; d <= 64; d++) {
    const a = Math.round(v * d)
    if (a !== 0 && Math.abs(v - a / d) <= Math.max(1e-12, Math.min(1e-8, v * 1e-9))) {
      return sign + (d === 1 ? String(a) : a + '/' + d)
    }
  }
  return sign + String(+v.toPrecision(6))
}

export function coord(p: XY): string {
  return '(' + numberText(p[0]) + ', ' + numberText(p[1]) + ')'
}

/** 改写在公开正文中的 UTF-16 区间，右端不含。 */
export interface PlotRange { start: number; end: number }
