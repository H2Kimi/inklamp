/**
 * 示例课的「示例」标记：页头一个小标签，侧栏课程名右边一个灰字（侧栏只在没有考试日期时写，见 shell/Sidebar）。
 * 不是示例课、或课程名里已经写了「示例」时不显示，免得重复。
 */
import { Badge } from '../ui/badge'
import type { Course } from '../../api/types'
import { showSampleMark } from '../../api/sample'

/** 页头：课程名旁边的小标签 */
export function SampleChip({ course, className = '' }: { course: Course; className?: string }) {
  if (!showSampleMark(course)) return null
  return (
    <Badge variant="secondary" className={`flex-none ${className}`}>
      示例
    </Badge>
  )
}

