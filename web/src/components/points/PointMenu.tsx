/**
 * 选一个考点（挪题、合并到…）：按钮 + 下拉菜单，列出可选的考点。
 */
import type { ReactNode } from 'react'
import type { PointView } from '../../api/types'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { TierChip } from '../ui/widgets'

export default function PointMenu({
  points,
  exclude = [],
  onPick,
  children,
  label,
  isDisabled,
  size = 'sm',
  variant = 'ghost',
}: {
  points: PointView[]
  exclude?: string[]
  onPick: (pointId: string) => void
  children: ReactNode
  label: string
  isDisabled?: boolean
  size?: 'sm' | 'md'
  variant?: 'ghost' | 'secondary' | 'tertiary'
}) {
  const items = points.filter((p) => !exclude.includes(p.id))
  return (
    <DropdownMenuTrigger>
      <Button size={size === 'md' ? 'default' : size} variant={variant === 'tertiary' ? 'outline' : variant} isDisabled={isDisabled || items.length === 0} aria-label={label}>
        {children}
      </Button>
      <DropdownMenu aria-label={label} onAction={(key) => onPick(String(key))} className="max-h-[min(360px,50vh)] min-w-[280px]">
        {items.map((p) => (
          <DropdownMenuItem key={p.id} id={p.id} textValue={p.name}>
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            <TierChip tier={p.tier} />
          </DropdownMenuItem>
        ))}
      </DropdownMenu>
    </DropdownMenuTrigger>
  )
}
