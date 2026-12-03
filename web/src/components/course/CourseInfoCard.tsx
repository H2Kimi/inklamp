/**
 * 建课只问三件事（PLAN 3.1）：课程名、考试日期（默认「还不知道」）、基础。都能以后在课程页头改。
 * 课程名可以空着：从资料（往年卷卷头）里读到课程名就自动填（建课页管）。
 * 纯展示：值和提示由建课页管。
 */
import { type CalendarDate, getLocalTimeZone, today } from '@internationalized/date'
import { useId, type Ref } from 'react'
import type { Base } from '../../api'
import { Card, CardContent } from '../ui/card'
import { Checkbox } from '../ui/checkbox'
import { DatePicker } from '../ui/date-picker'
import { Field, FieldDescription, FieldError, FieldLabel, FieldTitle } from '../ui/field'
import { Input } from '../ui/input'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { BASES } from './labels'

export interface CourseFormValue {
  name: string
  date: CalendarDate | null
  /** 还不知道考试日期（按建课后两周排） */
  unknown: boolean
  base: Base
}

export interface CourseFormErrors {
  name?: string
  date?: string
}

/** 课程名下面的灰字提示（不是错误），例如「卷子上没读到课程名，填一下」 */
export type CourseNameHint = string | undefined

export function ExamDateField({ date, unknown, onDate, onUnknown, name, minValue, error }: {
  date: CalendarDate | null
  unknown: boolean
  onDate: (date: CalendarDate | null) => void
  onUnknown: (unknown: boolean) => void
  name?: string
  minValue?: CalendarDate
  error?: string
}) {
  const id = useId()
  return (
    <Field className="min-w-0 gap-2" data-invalid={!!error || undefined}>
      <DatePicker label="考试日期" name={name} value={date} onChange={onDate} minValue={minValue}
        isDisabled={unknown} isInvalid={!!error} aria-describedby={error ? `${id}-error` : undefined} />
      <FieldError id={`${id}-error`}>{error}</FieldError>
      <Field orientation="horizontal" className="items-start gap-2">
        <Checkbox id={id} className="mt-px" isSelected={unknown} onChange={onUnknown} />
        <FieldLabel htmlFor={id} className="text-[13px] font-normal text-muted-foreground">还不知道（先按两周后排，以后能改）</FieldLabel>
      </Field>
    </Field>
  )
}

export function BaseField({ value, onChange, showLater = true }: {
  value: Base
  onChange: (base: Base) => void
  showLater?: boolean
}) {
  const entry = BASES.find((b) => b.id === value)?.entry
  return (
    <Field className="gap-2">
      <FieldTitle>你的基础</FieldTitle>
      <ToggleGroup aria-label="你的基础" selectionMode="single" disallowEmptySelection
        variant="outline" spacing={0} className="w-full" selectedKeys={[value]}
        onSelectionChange={(keys) => {
          const [base] = keys
          if (base) onChange(base as Base)
        }}>
        {BASES.map((b) => <ToggleGroupItem key={b.id} id={b.id} className="flex-1">{b.label}</ToggleGroupItem>)}
      </ToggleGroup>
      {entry && <FieldDescription className="text-[13px]">{showLater ? `${entry}。以后能改` : entry}</FieldDescription>}
    </Field>
  )
}

export default function CourseInfoCard({
  value,
  errors,
  onChange,
  onNameBlur,
  nameRef,
  nameHint,
  bare,
}: {
  value: CourseFormValue
  errors: CourseFormErrors
  onChange: (patch: Partial<CourseFormValue>) => void
  onNameBlur?: () => void
  nameRef?: Ref<HTMLInputElement>
  nameHint?: CourseNameHint
  /** 不套卡片（课程页头「改课程信息」弹窗里用） */
  bare?: boolean
}) {
  const id = useId()
  const fields = (
    <>
      <div className="grid grid-cols-2 gap-x-5">
        <Field className="min-w-0 gap-2" data-invalid={!!errors.name || undefined}>
          <FieldLabel htmlFor={id}>课程名</FieldLabel>
          <Input ref={nameRef} id={id} name="course" value={value.name} placeholder="读到课程名会自动填" maxLength={60}
            onChange={(e) => onChange({ name: e.currentTarget.value })} onBlur={onNameBlur}
            aria-invalid={!!errors.name || undefined} aria-describedby={errors.name || nameHint ? `${id}-hint` : undefined} />
          <FieldError id={`${id}-hint`}>{errors.name}</FieldError>
          {!errors.name && nameHint && <FieldDescription id={`${id}-hint`} className="text-[13px]">{nameHint}</FieldDescription>}
        </Field>
        <ExamDateField name="examDate" date={value.date} unknown={value.unknown} error={errors.date}
          minValue={today(getLocalTimeZone())} onDate={(date) => onChange({ date })} onUnknown={(unknown) => onChange({ unknown })} />
      </div>
      <BaseField value={value.base} onChange={(base) => onChange({ base })} showLater={!bare} />
    </>
  )
  if (bare) return <div className="flex flex-col gap-4">{fields}</div>
  return (
    <Card>
      <CardContent className="gap-4">{fields}</CardContent>
    </Card>
  )
}
