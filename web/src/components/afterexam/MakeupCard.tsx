/**
 * 补考复习：没转时给「转成补考复习」（估分在及格线以下时是主按钮）；转了以后写补考日期和还有几天，能改日期、能不转。
 * 语气平和：只说「补考复习」，不出现刺眼的字。
 */
import { Check, Xmark } from '@gravity-ui/icons'
import { type CalendarDate, getLocalTimeZone, parseDate, today } from '@internationalized/date'
import { useId, useState } from 'react'
import type { MakeupView } from '../../api/afterexam'
import { Button } from '../ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { Checkbox } from '../ui/checkbox'
import { DatePicker } from '../ui/date-picker'
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Field, FieldError, FieldLabel } from '../ui/field'
import { Spinner } from '../ui/spinner'
import { daysUntil, formatDay } from '../../lib/date'

const POINTS = ['目标放在及格线，难拿分的先放一放', '这次考了的考点排在前面', '考点、做过的题、错题和记忆都留着']

export function MakeupDialog({
  makeup,
  assumedDays,
  pending,
  onClose,
  onSave,
}: {
  makeup: MakeupView | null
  assumedDays: number
  pending: boolean
  onClose: () => void
  onSave: (examAt: string | null) => void
}) {
  const initial = (() => {
    if (!makeup?.known || !makeup.examAt) return null
    try {
      return parseDate(makeup.examAt.slice(0, 10))
    } catch {
      return null
    }
  })()
  const id = useId()
  const [date, setDate] = useState<CalendarDate | null>(initial)
  const [unknown, setUnknown] = useState(!!makeup && !makeup.known)
  const [error, setError] = useState<string | null>(null)
  const submit = () => {
    if (!unknown && !date) return setError('选一个日期，或者勾「还不知道」')
    onSave(unknown ? null : date!.toString())
  }
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => !open && !pending && onClose()}
      showCloseButton={false}
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[460px]"
    >
      <DialogClose aria-label="关闭" variant="ghost" size="icon-sm" className="absolute top-4 right-4">
        <Xmark />
      </DialogClose>
      <DialogHeader className="pr-8">
        <DialogTitle className="text-lg">{makeup ? '改补考日期' : '转成补考复习'}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-col gap-4">
        <Field className="gap-2">
          <DatePicker
            label="补考日期"
            name="makeupDate"
            value={date}
            onChange={(d) => {
              setDate(d)
              setError(null)
            }}
            minValue={today(getLocalTimeZone())}
            isDisabled={unknown}
            isInvalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          <FieldError id={`${id}-error`}>{error}</FieldError>
          <Field orientation="horizontal" className="mt-1 gap-2">
            <Checkbox
              id={`${id}-unknown`}
              isSelected={unknown}
              onChange={(v) => {
                setUnknown(v)
                setError(null)
              }}
            />
            <FieldLabel htmlFor={`${id}-unknown`} className="text-[13px] font-normal text-muted-foreground">
              还不知道（先按 {Math.round(assumedDays / 7)} 周后排，以后能改）
            </FieldLabel>
          </Field>
        </Field>
        {!makeup && (
          <ul className="flex flex-col gap-1.5 border-t pt-4 text-sm">
            {POINTS.map((p) => (
              <li key={p} className="flex items-start gap-2">
                <Check className="mt-0.5 size-3.5 flex-none text-muted-foreground" />
                {p}
              </li>
            ))}
          </ul>
        )}
      </div>
      <DialogFooter>
        <Button variant="secondary" isDisabled={pending} onPress={onClose}>
          取消
        </Button>
        <Button isPending={pending} onPress={submit}>
          {pending && <Spinner data-icon="inline-start" />}
          {makeup ? '保存' : '转成补考复习'}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

export default function MakeupCard({
  makeup,
  low,
  passLine,
  pending,
  onConvert,
  onEditDate,
  onUndo,
}: {
  makeup: MakeupView | null
  /** 估分在及格线以下 */
  low: boolean
  passLine: number
  pending: boolean
  onConvert: () => void
  onEditDate: () => void
  onUndo: () => void
}) {
  if (!makeup) {
    return (
      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={3} className="text-base">要准备补考的话</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            {low ? `估分在及格线（${passLine} 分）以下，可以转成补考复习，从这次考的接着复习。` : '出分后需要补考，可以转成补考复习，考点和做过的题都留着。'}
          </p>
        </CardContent>
        <CardFooter>
          <Button variant={low ? 'default' : 'secondary'} isDisabled={pending} onPress={onConvert}>
            转成补考复习
          </Button>
        </CardFooter>
      </Card>
    )
  }
  const days = makeup.known ? daysUntil(makeup.examAt) : null
  return (
    <Card>
      <CardHeader className="flex flex-row items-baseline">
        <CardTitle role="heading" aria-level={3} className="text-base">补考复习</CardTitle>
        {days !== null && days > 0 && (
          <span className="ml-auto text-sm text-muted-foreground">
            还有 <b className="text-lg font-semibold text-foreground tabular-nums">{days}</b> 天
          </span>
        )}
      </CardHeader>
      <CardContent className="gap-2 text-sm">
        <p>{makeup.known && makeup.examAt ? `${formatDay(makeup.examAt)}补考` : `补考日期还不知道，先按 ${Math.round(makeup.assumedDays / 7)} 周后排`}</p>
        <p className="text-muted-foreground">只求及格，这次考了的考点排在前面。</p>
      </CardContent>
      <CardFooter className="flex gap-2">
        <Button size="sm" variant="secondary" isDisabled={pending} onPress={onEditDate}>
          {makeup.known ? '改日期' : '定日期'}
        </Button>
        <Button size="sm" variant="ghost" className="text-muted-foreground" isDisabled={pending} onPress={onUndo}>
          不转了
        </Button>
      </CardFooter>
    </Card>
  )
}
