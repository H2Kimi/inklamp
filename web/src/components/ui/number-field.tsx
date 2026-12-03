import { Minus, Plus } from '@gravity-ui/icons'
import { cn } from 'cn'
import type { ComponentProps, ReactNode } from 'react'
import { Group, Label, NumberField as AriaNumberField, type NumberFieldProps } from 'react-aria-components'
import { Button } from './button'
import { Input } from './input'

/** 键入、方向键和加减按钮共用同一数值、步长和上下限。 */
export function NumberField({ label, className, inputProps, showStepper = true, ...props }: Omit<NumberFieldProps, 'children' | 'className'> & {
  label?: ReactNode
  className?: string
  inputProps?: ComponentProps<typeof Input>
  showStepper?: boolean
}) {
  return (
    <AriaNumberField {...props} data-slot="number-field" className={cn('flex flex-col gap-2', className)}>
      {label && <Label className="text-sm font-medium">{label}</Label>}
      <Group className="flex min-h-9 items-center rounded-lg border border-input bg-card px-0.5 focus-within:border-ring data-invalid:border-destructive">
        {showStepper && <Button slot="decrement" aria-label="减少" variant="ghost" size="icon-sm"><Minus /></Button>}
        <Input className="h-8 flex-1 border-0 bg-transparent px-2 text-center tabular-nums focus-visible:ring-0 dark:bg-transparent" {...inputProps} />
        {showStepper && <Button slot="increment" aria-label="增加" variant="ghost" size="icon-sm"><Plus /></Button>}
      </Group>
    </AriaNumberField>
  )
}
