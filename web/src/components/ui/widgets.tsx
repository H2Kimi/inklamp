import type { ReactNode } from 'react'
import type { Tier } from '../../api/types'
import { Card } from './card'
import { Meter } from './meter'
import { Badge } from './badge'

/** 掌握状态：已过 / 学习中 / 未开始 / 顽固点 */
export type Status = 'done' | 'doing' | 'todo' | 'stuck'

/** 预计卷面分区间：实心到预计值（未传时沿用下限），浅色到上限，可选及格线 */
export function PredictedScore({ low, high, estimate = low, pass, brand = false, label }: { low: number; high: number; estimate?: number; pass?: number; brand?: boolean; label?: string }) {
  return (
    <div className="relative h-2 w-full rounded-full bg-muted" role="img" aria-label={label ?? `预计卷面 ${low} 到 ${high} 分`}>
      <i className={`absolute inset-y-0 left-0 rounded-full ${brand ? 'bg-brand' : 'bg-primary'}`} style={{ width: `${estimate}%` }} />
      <i className={`absolute inset-y-0 rounded-r-full ${brand ? 'bg-brand/35' : 'bg-primary/30'}`} style={{ left: `${estimate}%`, width: `${high - estimate}%` }} />
      {pass !== undefined && (
        <i className="pointer-events-none absolute -top-1 -bottom-1 w-0.5 rounded-full bg-foreground" style={{ left: `calc(${pass}% - 1px)` }} />
      )}
    </div>
  )
}

export const StatusDot = ({ s }: { s: Status }) => <i className={`st st--${s}`} aria-hidden />

export function Coverage({ value, goal, size = 'md', label = '预计卷面分' }: { value: number; goal: number; size?: 'sm' | 'md'; label?: string }) {
  return (
    <Meter aria-label={label} value={value} size={size}>
      <i className="goal-tick" style={{ left: `calc(${goal}% - 1px)` }} />
    </Meter>
  )
}

export function Tag({ children, red }: { children: ReactNode; red?: boolean }) {
  return <Badge variant={red ? 'destructive' : 'secondary'}>{children}</Badge>
}

export function Hits({ h }: { h: number[] }) {
  return (
    <span className={`hits${h.some(Boolean) ? '' : ' dim'}`} aria-label={`${h.length} 套卷里出现 ${h.filter(Boolean).length} 次`}>
      {h.map((x, i) => (
        <i key={i} className={x ? 'on' : ''} />
      ))}
    </span>
  )
}

/** 分层标签；materials（只按资料估计的课，没有往年考频）时低一层写「了解」 */
export function TierChip({ tier, materials = false }: { tier: Tier; materials?: boolean }) {
  if (tier === 'must') return <Badge>必考</Badge>
  if (tier === 'key') return <Badge variant="secondary">重点</Badge>
  if (tier === 'low') return <Badge variant="outline">{materials ? '了解' : '低频'}</Badge>
  return (
    <Badge variant="ghost" className="text-muted-foreground">
      不考
    </Badge>
  )
}

export function PageHeader({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-5 flex items-center gap-3">
      <h1 className="text-[26px] font-semibold tracking-[-0.015em]">{title}</h1>
      {sub && <div className="flex items-center gap-2 pt-1 text-muted-foreground">{sub}</div>}
      {children && <div className="ml-auto flex items-center gap-2">{children}</div>}
    </div>
  )
}

export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-4 z-10 mt-6">
      <Card className="flex-row items-center gap-3 px-5 py-3 shadow-action-bar">{children}</Card>
    </div>
  )
}
