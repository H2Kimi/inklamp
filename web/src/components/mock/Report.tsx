/**
 * 成绩单：总分（有往年卷时和及格线比）、和上一套比、用时和暂停、各大题、各考点、最该补的 3 个考点（去上课 / 去练）。
 * 还没定分的题（等 AI 判、等自评、AI 判了等确认）单独说一句，不算进丢分。
 */
import { ArrowRight } from '@gravity-ui/icons'
import type { MockHead, MockReport } from '../../api/mock'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import { Separator } from '../ui/separator'
import { TierChip } from '../ui/widgets'
import { link, navigate } from '../../lib/router'
import { LENGTH_NAME, deltaText, fmt, minutesText, pauseText, pctOf } from './labels'

function Bar({ score, total }: { score: number; total: number }) {
  return (
    <div className="h-1.5 w-full rounded-full bg-muted" role="img" aria-label={`${fmt(score)} / ${fmt(total)} 分`}>
      <i className="block h-full rounded-full bg-foreground" style={{ width: `${pctOf(score, total)}%` }} />
    </div>
  )
}

export function ScoreCard({ mock, report }: { mock: MockHead; report: MockReport }) {
  const delta = deltaText(report.delta)
  const pass = report.passLine
  const passed = pass !== null && report.score >= pass
  return (
    <Card>
      <CardContent className="flex-row flex-wrap items-end gap-x-10 gap-y-4">
        <div>
          <div className="text-xs text-muted-foreground">
            模拟卷 · {LENGTH_NAME[mock.length]}
            {mock.submitReason === 'timeout' ? ' · 时间到，自动交卷' : ''}
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-[44px] leading-none font-semibold tabular-nums">{fmt(report.score)}</span>
            <span className="text-lg text-muted-foreground tabular-nums">/ {fmt(report.total)}</span>
          </div>
        </div>
        <div className="flex flex-col gap-1.5 pb-1 text-sm">
          {pass !== null && (
            <span>
              {mock.from?.publicMock ? '模拟卷及格线' : '及格线'} {fmt(pass)} 分 · <span className={passed ? 'font-medium' : ''}>{passed ? '过了' : `还差 ${fmt(Math.max(0, pass - report.score))} 分`}</span>
            </span>
          )}
          {delta && <span className="text-muted-foreground">{delta}</span>}
        </div>
        <div className="flex flex-col gap-1.5 pb-1 text-sm text-muted-foreground">
          <span>
            用时 {minutesText(report.usedSec)}（限时 {minutesText(report.limitSec)}）
          </span>
          <span>{pauseText(report.pauses)}</span>
        </div>
        <div className="ml-auto flex flex-col gap-1.5 pb-1 text-right text-sm text-muted-foreground">
          <span>
            答了 {report.answered} / {report.questions} 题
          </span>
        </div>
      </CardContent>
    </Card>
  )
}

export function SectionsCard({ report }: { report: MockReport }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">各大题</CardTitle>
      </CardHeader>
      <CardContent className="gap-3">
        {report.sections.map((s, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_72px] items-center gap-x-3 gap-y-1">
            <span className="truncate text-sm">{s.title.replace(/[（(].*$/, '')}</span>
            <span className="text-right text-sm tabular-nums">
              {fmt(s.score)} / {fmt(s.total)}
            </span>
            <div className="col-span-2">
              <Bar score={s.score} total={s.total} />
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

/** materials：只按资料估计的课，分层写「了解」不写「低频」（不冒充考频） */
export function PointsCard({ report, materials = false }: { report: MockReport; materials?: boolean }) {
  const rows = [...report.points].sort((a, b) => pctOf(a.score, a.total) - pctOf(b.score, b.total) || b.total - a.total)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">各考点</CardTitle>
      </CardHeader>
      <CardContent className="gap-2.5">
        {rows.map((p) => (
          <div key={p.pointId} className="grid grid-cols-[minmax(0,1fr)_auto_64px] items-center gap-x-3">
            <span className="truncate text-sm" title={p.name}>
              {p.name}
            </span>
            {p.tier ? <TierChip tier={p.tier} materials={materials} /> : <span />}
            <span className="text-right text-sm tabular-nums">
              {fmt(p.score)} / {fmt(p.total)}
            </span>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

export function WeakestCard({ courseId, report }: { courseId: string; report: MockReport }) {
  if (report.weakest.length === 0) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">这套没有丢分的考点。</CardContent>
      </Card>
    )
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">最该补的</CardTitle>
      </CardHeader>
      <CardContent className="gap-0">
        {report.weakest.map((w, i) => (
          <div key={w.pointId}>
            {i > 0 && <Separator className="my-3" />}
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate font-medium" title={w.name}>
                {w.name}
              </span>
              <span className="flex-none text-sm text-muted-foreground tabular-nums">丢了 {fmt(w.lost)} 分</span>
            </div>
            {w.live && (
              <div className="mt-2 flex flex-wrap gap-2">
                {w.lesson && (
                  <Button size="sm" variant="secondary" onPress={() => navigate(link.lesson(courseId, { l: w.lesson!.id }))}>
                    去上这节课
                  </Button>
                )}
                <Button size="sm" variant="secondary" onPress={() => navigate(link.learn(courseId, { point: w.pointId, mode: 'practice' }))}>
                  去练这个考点
                  <ArrowRight className="size-3.5" />
                </Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

/** 分数走势：每套卷的得分率（0–100），横轴按时间先后 */
export function Trend({ points }: { points: { score: number; total: number; label: string }[] }) {
  if (points.length < 2) return null
  const W = 520
  const H = 120
  const pad = { l: 28, r: 12, t: 10, b: 22 }
  const x = (i: number) => pad.l + (i * (W - pad.l - pad.r)) / (points.length - 1)
  const y = (p: number) => pad.t + ((100 - p) * (H - pad.t - pad.b)) / 100
  const ps = points.map((p) => pctOf(p.score, p.total))
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[560px]" role="img" aria-label={`分数走势：${ps.map((p) => `${Math.round(p)}%`).join('、')}`}>
      {[0, 60, 100].map((g) => (
        <g key={g}>
          <line x1={pad.l} x2={W - pad.r} y1={y(g)} y2={y(g)} stroke="var(--border)" strokeDasharray={g === 60 ? '3 3' : undefined} />
          <text x={pad.l - 6} y={y(g) + 3.5} textAnchor="end" fontSize="10" fill="var(--muted-foreground)">
            {g}
          </text>
        </g>
      ))}
      <polyline points={ps.map((p, i) => `${x(i)},${y(p)}`).join(' ')} fill="none" stroke="var(--foreground)" strokeWidth="1.75" />
      {ps.map((p, i) => (
        <circle key={i} cx={x(i)} cy={y(p)} r="3" fill="var(--card)" stroke="var(--foreground)" strokeWidth="1.5" />
      ))}
      {points.map((p, i) => (
        <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'} fontSize="10" fill="var(--muted-foreground)">
          {p.label}
        </text>
      ))}
    </svg>
  )
}

