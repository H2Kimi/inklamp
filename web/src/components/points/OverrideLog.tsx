/**
 * 修正记录：按时间列出学生做过的修正，每条可以撤销。
 */
import { ClockArrowRotateLeft } from '@gravity-ui/icons'
import { Fragment } from 'react'
import type { OverrideRow, PointView } from '../../api/types'
import { whenText } from '../learn/labels'
import { Button } from '../ui/button'
import { Popover, PopoverTitle, PopoverTrigger } from '../ui/popover'
import { Separator } from '../ui/separator'
import { Spinner } from '../ui/spinner'
import { ErrorState, Loading } from '../ui/states'
import { describeRow } from './format'

export default function OverrideLog({
  courseId,
  count,
  rows,
  error,
  onRetry,
  points,
  pending,
  undoing,
  onUndo,
}: {
  courseId: string
  count: number
  rows: OverrideRow[] | undefined
  error: unknown
  onRetry: () => void
  points: PointView[]
  pending: boolean
  /** 正在撤销的序号 */
  undoing: number | null
  onUndo: (seq: number) => void
}) {
  const list = rows ? [...rows].reverse() : undefined
  return (
    <PopoverTrigger>
      <Button size="sm" variant="secondary">
        <ClockArrowRotateLeft className="size-3.5" />
        修正记录
        <span className="tabular-nums text-muted-foreground">{count}</span>
      </Button>
      <Popover aria-label="修正记录" placement="bottom end" className="w-[420px] max-w-[92vw] gap-0 p-0">
        <PopoverTitle className="px-4 pt-3 pb-2 text-sm font-medium">修正记录</PopoverTitle>
        <div className="max-h-[min(420px,60vh)] overflow-y-auto px-2 pb-2">
          {error ? (
            <ErrorState error={error} onRetry={onRetry} className="py-6" />
          ) : !list ? (
            <Loading className="py-6" />
          ) : list.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">还没有修正</p>
          ) : (
            list.map((r, i) => (
              <Fragment key={r.seq}>
                {i > 0 && <Separator className="mx-2 w-auto" />}
                <div className="flex items-center gap-3 px-2 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm break-words">{describeRow(r, { points, courseId })}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">{whenText(r.createdAt)}</div>
                  </div>
                  <Button size="sm" variant="ghost" isPending={undoing === r.seq} isDisabled={pending && undoing !== r.seq} onPress={() => onUndo(r.seq)}>
                    {undoing === r.seq && <Spinner aria-hidden />}
                    撤销
                  </Button>
                </div>
              </Fragment>
            ))
          )}
        </div>
      </Popover>
    </PopoverTrigger>
  )
}
