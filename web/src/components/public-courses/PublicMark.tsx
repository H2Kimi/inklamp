/**
 * 公共课的标记：页头课程名旁边一个「公共课包」小标签（悬停看「按常见考法估计，以你们的教材和老师为准」），
 * 侧栏课程名右边一个灰字。不是公共课不显示。悬停说明用 title（同全站的做法）。
 */
import type { Course } from '../../api/types'
import { publicMark } from './api'
import { Badge } from '../ui/badge'

const NOTE = '知识点和分层按常见考法估计，以你们的教材和老师为准'

/** 页头：课程名旁边的小标签 */
export function PublicChip({ course, className = '' }: { course: Course; className?: string }) {
  const m = publicMark(course)
  if (!m) return null
  return (
    <Badge variant="secondary" className={`flex-none ${className}`} title={m.note || NOTE}>
      公共课包
    </Badge>
  )
}

/** 侧栏：课程名右边的灰字 */
export function PublicTag({ course }: { course: Course }) {
  if (!publicMark(course)) return null
  return (
    <span className="flex-none text-xs text-muted-foreground" title="公共课包">
      公共课
    </span>
  )
}
