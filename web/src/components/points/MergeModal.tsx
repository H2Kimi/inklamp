/**
 * 多选合并：选中的几个考点并成一个，保留其中一个（它的 id、名字和掌握度）。
 */
import { Xmark } from '@gravity-ui/icons'
import { useId, useState } from 'react'
import type { PointView } from '../../api/types'
import { Button } from '../ui/button'
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { FieldSet, FieldLegend } from '../ui/field'
import { Label } from '../ui/label'
import { Spinner } from '../ui/spinner'
import { TierChip } from '../ui/widgets'
import { num } from './format'

export default function MergeModal({
  points,
  materials = false,
  isOpen,
  pending,
  onClose,
  onMerge,
}: {
  /** 选中的考点（按表里的顺序） */
  points: PointView[]
  materials?: boolean
  isOpen: boolean
  pending: boolean
  onClose: () => void
  onMerge: (from: string[], into: string) => void
}) {
  const labelId = useId()
  const [picked, setPicked] = useState<string | null>(null)
  const into = picked && points.some((p) => p.id === picked) ? picked : (points[0]?.id ?? null)

  return (
    <Dialog
      showCloseButton={false}
      isOpen={isOpen}
      onOpenChange={(v) => {
        if (!v) {
          setPicked(null)
          onClose()
        }
      }}
    >
      <DialogClose variant="ghost" size="icon-sm" aria-label="Close" className="absolute top-4 right-4"><Xmark /></DialogClose>
      <DialogHeader>
        <DialogTitle>合并 {points.length} 个考点</DialogTitle>
      </DialogHeader>
      <FieldSet role="radiogroup" aria-labelledby={labelId} className="max-h-[55vh] min-w-0 gap-1 overflow-y-auto">
        <FieldLegend id={labelId} variant="label" className="mb-1 text-sm text-muted-foreground">合并后叫</FieldLegend>
        {points.map((p) => (
          <Label key={p.id} className="min-h-10 min-w-0 rounded-lg px-2 py-1.5 font-normal has-checked:bg-muted focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
            <input type="radio" name="merge-into" value={p.id} checked={into === p.id} onChange={() => setPicked(p.id)} className="size-4 shrink-0 accent-primary" />
            <span className="min-w-0 flex-1 truncate" title={p.name}>{p.name}</span>
            {!materials && <span className="flex-none text-xs text-muted-foreground tabular-nums">每卷 {num(p.stats.avgScorePerPaper)} 分</span>}
            <TierChip tier={p.tier} />
          </Label>
        ))}
      </FieldSet>
      <DialogFooter>
        <Button variant="secondary" slot="close">取消</Button>
        <Button
          isPending={pending}
          isDisabled={!into || points.length < 2}
          onPress={() => {
            if (!into) return
            onMerge(points.map((p) => p.id).filter((id) => id !== into), into)
          }}
        >
          {pending && <Spinner aria-hidden />}
          合并
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
