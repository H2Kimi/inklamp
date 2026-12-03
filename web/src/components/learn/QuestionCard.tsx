/** 一道题：出处、分值、题干、选项（只读） */
import { Badge } from '../ui/badge'
import { Card, CardContent, CardHeader } from '../ui/card'
import type { ReactNode } from 'react'
import { Rich } from '../../lib/rich'

export const LETTERS = 'ABCDEFGH'

export function QuestionBody({ stem, options, size = 'md' }: { stem: string; options?: string[]; size?: 'md' | 'sm' }) {
  const text = size === 'md' ? 'text-[15px] leading-[2]' : 'text-[14.5px] leading-[1.95]'
  // 选项都很短才排两列（按原文长度估，公式渲染后比原文宽）
  const short = options?.every((o) => o.length <= (size === 'md' ? 16 : 12))
  // 宽公式横向滚动；纵向不滚（overflow-x 会把 overflow-y 也变成 auto，KaTeX 的矩阵上下多出一两像素就冒出竖滚动条）
  return (
    <div className="min-w-0 overflow-x-auto overflow-y-hidden py-0.5">
      <Rich as="div" className={`font-serif ${text}`}>
        {stem}
      </Rich>
      {options && options.length > 0 && (
        <ol className={`mt-2 grid gap-x-6 gap-y-1 font-serif ${text} ${short ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {options.map((o, i) => (
            <li key={i} className="flex min-w-0 gap-2">
              <span className="flex-none">{LETTERS[i]}.</span>
              <Rich className="min-w-0">{o}</Rich>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** 题目来自还没核对的识别页（照片、扫描件） */
export function UnreviewedChip({ className = '' }: { className?: string }) {
  return (
    <Badge variant="outline" className={`align-middle text-muted-foreground ${className}`}>
      未核对
    </Badge>
  )
}

export function QuestionCard({
  head,
  score,
  stem,
  options,
  action,
  size,
  active,
  unreviewed,
}: {
  head: ReactNode
  score?: number
  stem: string
  options?: string[]
  action?: ReactNode
  size?: 'md' | 'sm'
  active?: boolean
  /** 题目来自还没核对的识别页 */
  unreviewed?: boolean
}) {
  return (
    <Card size="sm" className={`shrink-0 gap-2 bg-muted/50 ${active ? 'ring-primary' : ''}`}>
      <CardHeader className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">
          {head}
          {score !== undefined && <span className="whitespace-nowrap"> · {score} 分</span>}
          {unreviewed && <UnreviewedChip className="ml-2" />}
        </span>
        {action && <div className="flex flex-none items-center gap-2">{action}</div>}
      </CardHeader>
      <CardContent>
        <QuestionBody stem={stem} options={options} size={size} />
      </CardContent>
    </Card>
  )
}
