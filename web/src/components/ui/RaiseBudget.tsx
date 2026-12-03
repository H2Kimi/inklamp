/**
 * 改花费上限：设置页「上限 ¥2 [改]」和各处「这次要用的额度不够」旁的「调高上限」共用这个弹窗。
 */
import { useState } from 'react'
import { type BudgetInfo, getBudget, setBudget } from '../../api/budget'
import { useAction, useApi } from '../../api/hooks'
import { shouldSaveBudget, suggestBudget } from '../settings/usage'
import { Button } from './button'
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from './dialog'
import { NumberField } from './number-field'
import { Spinner } from './spinner'
import { ErrorState, Loading } from './states'

const money = (n: number) => `¥${n < 1 ? n.toFixed(2) : Number(n.toFixed(2)).toString()}`

function Body({ info, need, onClose, onSaved }: { info: BudgetInfo; need?: number; onClose: () => void; onSaved: (b: BudgetInfo) => void }) {
  const min = info.minYuan ?? 0.01
  const max = info.maxYuan ?? 500
  const [text, setText] = useState(() => String(suggestBudget(info.budgetYuan, info.spentYuan, need, max)))
  const value = Number(text.trim())
  const valid = text.trim() !== '' && Number.isFinite(value) && value >= min && value <= max
  const invalid = text.trim() !== '' && !valid
  const save = useAction((v: number) => setBudget(v), { silent: true, onSuccess: onSaved })
  return (
    <>
      <div className="flex flex-col gap-4">
        <p className="text-muted-foreground">
          已经花了 {money(info.spentYuan)}，现在的上限是 {money(info.budgetYuan)}。到了上限会先停下，不会多扣钱。
          {need ? `这次大约要 ${money(need)}。` : ''}
        </p>
        {info.editable ? (
          <NumberField
            label={`新的上限（元，${money(min)} 到 ${money(max)}）`}
            className="max-w-[240px]"
            defaultValue={suggestBudget(info.budgetYuan, info.spentYuan, need, max)}
            minValue={min}
            maxValue={max}
            step={0.01}
            formatOptions={{ useGrouping: false, maximumFractionDigits: 2 }}
            isInvalid={invalid}
            onChange={(amount) => setText(Number.isFinite(amount) ? String(amount) : '')}
            inputProps={{
              onInput: (event) => setText(event.currentTarget.value),
              onKeyDown: (event) => {
                if (shouldSaveBudget(event, valid, save.pending)) void save.run(value)
              },
            }}
          />
        ) : (
          <p>上限是启动时设好的，这里改不了。</p>
        )}
        {save.error && (
          <p role="alert" className="text-destructive">
            {save.error.message}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" isDisabled={save.pending} onPress={onClose}>
          {info.editable ? '先不改' : '知道了'}
        </Button>
        {info.editable && (
          <Button isDisabled={!valid || save.pending} onPress={() => void save.run(value)}>
            {save.pending && <Spinner data-icon="inline-start" />}
            {valid ? `调到 ${money(value)}` : '调高上限'}
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

export function BudgetDialog({ open, need, onClose, onSaved }: { open: boolean; need?: number; onClose: () => void; onSaved?: (b: BudgetInfo) => void }) {
  const info = useApi((s) => getBudget(s), [open], { enabled: open })
  return (
    <Dialog isOpen={open} onOpenChange={(o) => !o && onClose()} className="sm:max-w-[420px]">
      <DialogHeader>
        <DialogTitle>花费上限</DialogTitle>
      </DialogHeader>
      {info.error ? (
        <ErrorState error={info.error} onRetry={() => void info.reload()} className="py-4" />
      ) : !info.data ? (
        <Loading className="py-4" />
      ) : (
        <Body
          info={info.data}
          need={need}
          onClose={onClose}
          onSaved={(b) => {
            onSaved?.(b)
            onClose()
          }}
        />
      )}
    </Dialog>
  )
}

/** 「调高上限」按钮 + 弹窗；调好以后 onRaised（例如重试刚才那一步） */
export function RaiseBudgetButton({
  need,
  onRaised,
  size = 'sm',
  variant = 'secondary',
}: {
  need?: number
  onRaised?: () => void
  size?: 'sm' | 'default'
  variant?: 'default' | 'secondary'
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size={size} variant={variant} onPress={() => setOpen(true)}>
        调高上限
      </Button>
      <BudgetDialog open={open} need={need} onClose={() => setOpen(false)} onSaved={() => onRaised?.()} />
    </>
  )
}
