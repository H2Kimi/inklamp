import { Check } from '@gravity-ui/icons'
import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { coord, type PlotData, type XY } from '../../../../packages/core/src/plot/data.ts'
import { layout } from './layout.ts'
import { readPlot } from './read.ts'
import './plot.css'

type Hit = { p: XY; name: string }

function Drawing({ data: d }: { data: PlotData }) {
  const frame = useRef<HTMLSpanElement>(null)
  const id = useId()
  const [width, setWidth] = useState(480)
  const [hit, setHit] = useState<Hit | null>(null)
  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = () => { const w = el.clientWidth; if (w) setWidth(w) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const g = useMemo(() => layout(d, width), [d, width])
  const features = useMemo(() => [
    ...d.points.map(m => ({ p: m.p, name: m.text.replace(/\s*\([^()]+\)$/, '') })),
    ...d.bars.map(b => ({ p: b.p, name: '概率' })),
    ...d.arrows.map(a => ({ p: a.to, name: a.name })),
  ], [d])
  const samples = useMemo(() => d.lines.flatMap(l => l.paths.flatMap(path => path.map(p => ({ p, name: l.name })))), [d])
  const accessible = features.length ? features : samples
  const path = (ps: XY[]) => ps.map((p, i) => (i ? 'L' : 'M') + +g.X(p[0]).toFixed(2) + ',' + +g.Y(p[1]).toFixed(2)).join('')
  const { area, X, Y } = g
  function point(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) * width / rect.width, y = (e.clientY - rect.top) * g.height / rect.height
    if (x < area.l - 4 || x > area.r + 4 || y < area.t - 4 || y > area.b + 4) { setHit(null); return }
    const bar = d.bars.find(b => Math.abs(x - X(b.p[0])) <= Math.abs(X(b.width) - X(0)) / 2 && y >= Y(b.p[1]) && y <= Y(0))
    if (bar) { setHit({ p: bar.p, name: '概率' }); return }
    const near = (items: Hit[], max: number) => {
      let best: Hit | undefined
      for (const h of items) {
        const dist = Math.hypot(x - X(h.p[0]), y - Y(h.p[1]))
        if (dist < max) { best = h; max = dist }
      }
      return best
    }
    setHit(near(features, 15) ?? near(samples, 12) ?? { name: '坐标约为', p: g.world([x, y]) })
  }
  const step = (direction: number) => {
    if (accessible.length) {
      const i = hit ? accessible.indexOf(hit) : -1
      setHit(accessible[(Math.max(-1, i) + direction + accessible.length) % accessible.length])
    }
  }
  const readout = hit ? (hit.name ? hit.name + ' ' : '') + coord(hit.p) : '点按或悬停看坐标'
  const curves = d.lines.filter(l => l.kind === 'curve')
  return <span className="lesson-plot" role="figure" aria-labelledby={id + '-caption'} ref={frame}>
    <svg viewBox={`0 0 ${width} ${g.height}`} width={width} height={g.height}
      role="img" aria-labelledby={id + '-title'} aria-describedby={id + '-caption'} tabIndex={0}
      onPointerMove={point} onPointerDown={point} onPointerLeave={e => { if (e.pointerType === 'mouse') setHit(null) }}
      onBlur={() => setHit(null)} onKeyDown={e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1) }
        if (e.key === 'Escape') setHit(null)
      }}>
      <title id={id + '-title'}>{d.axes[0]}与{d.axes[1]}的关系，左右方向键查看坐标</title>
      <defs>
        <clipPath id={id + '-clip'}><rect x={area.l} y={area.t} width={area.r - area.l} height={area.b - area.t}/></clipPath>
        {d.arrows.map((_, i) => <marker key={i} id={id + '-arrow' + i} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 1 L10 5 L0 9 L2 5 Z" className={'plot-arrowhead plot-ink-' + i}/>
        </marker>)}
      </defs>
      <g className="plot-grid">
        {g.xt.map(v => <line key={v} x1={X(v)} x2={X(v)} y1={area.t} y2={area.b}/>)}
        {g.yt.map(v => <line key={v} y1={Y(v)} y2={Y(v)} x1={area.l} x2={area.r}/>)}
      </g>
      <g clipPath={'url(#' + id + '-clip)'}>
        {d.fills.map((s, i) => <path key={i} d={path(s.polygon) + 'Z'} className="plot-fill"/>)}
        {d.bars.map(b => <rect key={b.p[0]} x={X(b.p[0] - b.width / 2)} y={Y(b.p[1])} width={X(b.width) - X(0)} height={Y(0) - Y(b.p[1])} className="plot-bar"/>)}
      </g>
      <path d={`M${area.l} ${g.y0}H${area.r} M${g.x0} ${area.t}V${area.b}`} className="plot-axis"/>
      <g className="plot-ticks">
        {g.xt.map(v => <text key={v} x={X(v)} y={area.b + 16} textAnchor="middle">{String(v).replace('-', '−')}</text>)}
        {g.yt.map(v => <text key={v} x={area.l - 7} y={Y(v) + 4} textAnchor="end">{String(v).replace('-', '−')}</text>)}
      </g>
      <g clipPath={'url(#' + id + '-clip)'}>
        {d.lines.map((l, i) => <path key={i} d={l.paths.map(path).join('')} className={'plot-stroke plot-' + l.kind + (l.kind === 'curve' ? ' plot-ink-' + curves.indexOf(l) : '')}/>)}
      </g>
      {d.arrows.map((a, i) => <g key={i} className={'plot-ink-' + i}>{a.from[0] === a.to[0] && a.from[1] === a.to[1] ?
        <circle cx={X(a.to[0])} cy={Y(a.to[1])} r="3" className="plot-point"/> :
        <path d={path([a.from, a.to])} className={'plot-stroke plot-ink-' + i} markerEnd={'url(#' + id + '-arrow' + i + ')'}/>}</g>)}
      {d.points.map(({ p }, i) => <circle key={i} cx={X(p[0])} cy={Y(p[1])} r="3.6" className="plot-point"/>)}
      <g className="plot-names">
        <text x={g.axisX[0]} y={g.axisX[1]} textAnchor="end">{d.axes[0]}</text>
        <text x={g.axisY[0]} y={g.axisY[1]}>{d.axes[1]}</text>
      </g>
      {g.tags.map((t, i) => <g key={i}>
        {t.leader && <line x1={t.p[0]} y1={t.p[1]} x2={t.x} y2={t.y} className="plot-leader"/>}
        <text className="plot-label" textAnchor="middle" x={t.x} y={t.y + 4}>{t.text}</text>
      </g>)}
      {hit && <circle className="plot-cursor" cx={X(hit.p[0])} cy={Y(hit.p[1])} r="5"/>}
    </svg>
    <span className="plot-readout" aria-live="polite">{readout}</span>
    <span className="plot-caption" id={id + '-caption'}><Check aria-hidden="true" className="plot-caption-check" width={13} height={13} />{d.caption}</span>
  </span>
}

export default function Plot({ payload }: { payload: string }) {
  const data = useMemo(() => readPlot(payload), [payload])
  return data ? <Drawing data={data}/> : null
}
