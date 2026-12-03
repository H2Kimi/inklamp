import { getLocalTimeZone, today } from '@internationalized/date'
import { useId } from 'react'
import type { Base } from '../../api'
import type { CourseFormErrors, CourseFormValue } from '../course/CourseInfoCard'
import { BASES } from '../course/labels'
import { DatePicker } from './date-picker'
import { Checkbox } from './checkbox'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from './field'
import { Input } from './input'
import { ToggleGroup, ToggleGroupItem } from './toggle-group'

export function CourseInfoForm({
  value,
  errors,
  onChange,
}: {
  value: CourseFormValue
  errors: CourseFormErrors
  onChange: (patch: Partial<CourseFormValue>) => void
}) {
  const id = useId()
  const entry = BASES.find((b) => b.id === value.base)?.entry
  return (
    <FieldGroup className="gap-4">
      <div className="grid grid-cols-2 gap-x-5">
        <Field data-invalid={!!errors.name || undefined}>
          <FieldLabel htmlFor={`${id}-name`}>课程名</FieldLabel>
          <Input
            id={`${id}-name`}
            name="course"
            value={value.name}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder="读到课程名会自动填"
            maxLength={60}
            aria-invalid={!!errors.name || undefined}
            aria-describedby={errors.name ? `${id}-name-error` : undefined}
          />
          <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
        </Field>
        <Field data-invalid={!!errors.date || undefined}>
          <DatePicker
            label="考试日期"
            value={value.date}
            minValue={today(getLocalTimeZone())}
            isDisabled={value.unknown}
            isInvalid={!!errors.date}
            aria-describedby={errors.date ? `${id}-date-error` : undefined}
            onChange={(date) => onChange({ date })}
          />
          <FieldError id={`${id}-date-error`}>{errors.date}</FieldError>
          <Field orientation="horizontal" className="mt-1">
            <Checkbox id={`${id}-unknown`} isSelected={value.unknown} onChange={(unknown) => onChange({ unknown })} />
            <FieldLabel htmlFor={`${id}-unknown`} className="font-normal text-muted-foreground">
              还不知道（先按两周后排，以后能改）
            </FieldLabel>
          </Field>
        </Field>
      </div>

      <Field>
        <FieldTitle>你的基础</FieldTitle>
        <ToggleGroup
          aria-label="你的基础"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[value.base]}
          onSelectionChange={(k) => {
            const b = [...k][0]
            if (b) onChange({ base: b as Base })
          }}
          variant="outline"
          spacing={0}
          className="w-full"
        >
          {BASES.map((o) => (
            <ToggleGroupItem key={o.id} id={o.id} className="flex-1">
              {o.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {entry && <FieldDescription>{entry}</FieldDescription>}
      </Field>
    </FieldGroup>
  )
}
