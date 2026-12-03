import { Calendar as CalendarIcon } from '@gravity-ui/icons'
import { cn } from 'cn'
import { lazy, Suspense, type ComponentProps, type ReactNode } from 'react'
import { DateInput, DatePicker as AriaDatePicker, DateSegment, Dialog, Group, Label, type DatePickerProps, type DateValue } from 'react-aria-components'
import { Button } from './button'
import { Popover } from './popover'

const Calendar = lazy(() => import('./calendar').then(({ Calendar }) => ({ default: Calendar })))

/** 可以逐段键入年、月、日，也可以展开日历选择。语言和日期顺序跟随应用。 */
export function DatePicker<T extends DateValue>({ label, className, captionLayout = 'dropdown', ...props }: Omit<DatePickerProps<T>, 'children' | 'className'> & {
  label?: ReactNode
  captionLayout?: ComponentProps<typeof Calendar>['captionLayout']
  className?: string
}) {
  const calendarLabel = typeof label === 'string' ? `选择${label}` : '选择日期'
  return (
    <AriaDatePicker {...props} data-slot="date-picker" className={cn('flex flex-col gap-2', className)}>
      {label && <Label className="text-sm font-medium">{label}</Label>}
      <Group className="flex min-h-9 items-center justify-between rounded-lg border border-input bg-card pr-0.5 pl-3 focus-within:border-ring data-disabled:opacity-50 data-invalid:border-destructive">
        <DateInput className="flex items-baseline text-sm tabular-nums">
          {segment => (
            <DateSegment segment={segment} className="rounded-sm px-px outline-none data-placeholder:text-muted-foreground focus:bg-primary focus:text-primary-foreground" />
          )}
        </DateInput>
        <Button size="icon-sm" variant="ghost" aria-label={calendarLabel}><CalendarIcon /></Button>
      </Group>
      <Suspense fallback={null}>
        <Popover placement="bottom start" className="w-auto p-0">
          <Dialog aria-label={calendarLabel} className="outline-none"><Calendar captionLayout={captionLayout} /></Dialog>
        </Popover>
      </Suspense>
    </AriaDatePicker>
  )
}
