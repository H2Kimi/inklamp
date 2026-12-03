/**
 * 考场里一道题的作答：选择题点选项；填空和程序核对的计算题填一行（矩阵按格子填，和练习页一样）；
 * 简答、论述、证明和不能程序核对的计算题写在文本框里，也可以选「在纸上做」（交卷后对照参考答案自己打分）。
 */
import { useId } from 'react'
import type { InputShape, MockAnswer } from '../../api/mock'
import { MatrixInput } from '../learn/MatrixInput'
import { Checkbox } from '../ui/checkbox'
import { FieldDescription } from '../ui/field'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Textarea } from '../ui/textarea'
import { Rich } from '../../lib/rich'
import { LETTERS } from './labels'

function ChoiceOptions({ options, multi, value, onChange, disabled }: { options: string[]; multi: boolean; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  return (
    <ol className="mt-2 flex flex-col gap-1" role={multi ? 'group' : 'radiogroup'}>
      {options.map((o, i) => {
        const l = LETTERS[i]
        const on = value.includes(l)
        return (
          <li key={l}>
            <button
              type="button"
              role={multi ? 'checkbox' : 'radio'}
              aria-checked={on}
              disabled={disabled}
              onClick={() => onChange(multi ? (on ? value.filter((x) => x !== l) : [...value, l].sort()) : on ? [] : [l])}
              className={`flex min-h-8 w-full min-w-0 items-start gap-3 rounded-xl px-2.5 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 ${on ? 'bg-muted' : 'hover:bg-muted/60'}`}
            >
              <span
                className={`mt-[5px] flex size-[22px] flex-none items-center justify-center text-[12px] font-semibold ${multi ? 'rounded-md' : 'rounded-full'} ${on ? 'bg-foreground text-background' : 'border border-foreground/40 text-foreground/70'}`}
                aria-hidden
              >
                {l}
              </span>
              <Rich className="min-w-0 flex-1 font-serif text-[15px] leading-[2]">{o}</Rich>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

export function ItemInput({
  label,
  input,
  options,
  value,
  onChange,
  disabled,
}: {
  /** 读屏用：「第 3 题」 */
  label: string
  input: InputShape
  options?: string[]
  value: MockAnswer | null
  onChange: (a: MockAnswer | null) => void
  disabled?: boolean
}) {
  const fieldId = useId()
  const a = value ?? {}
  if (input.type === 'choice') {
    const opts = options?.length ? options : Array.from({ length: input.count }, (_, i) => LETTERS[i])
    return <ChoiceOptions options={opts} multi={input.multi} value={a.choice ?? []} onChange={(choice) => onChange(choice.length ? { choice } : null)} disabled={disabled} />
  }
  if (input.type === 'matrix') {
    const cells = a.cells && a.cells.length === input.rows ? a.cells : Array.from({ length: input.rows }, () => Array.from({ length: input.cols }, () => ''))
    return (
      <div className="mt-3 flex items-center gap-2">
        {input.prefix && <span className="font-serif text-[15px] italic">{input.prefix} =</span>}
        <div className="overflow-x-auto py-0.5">
          <MatrixInput
            rows={input.rows}
            cols={input.cols}
            value={cells}
            onChange={(c) => onChange(c.some((r) => r.some((x) => x.trim())) ? { cells: c } : null)}
            disabled={disabled}
            label={`${label}答案的各个元素`}
          />
        </div>
      </div>
    )
  }
  if (input.type === 'line' || input.type === 'lines') {
    const field = {
      value: a.text ?? '',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value.trim() ? { text: e.target.value } : null),
      disabled,
      maxLength: 2000,
      'aria-label': `${label}的答案`,
      'aria-describedby': input.rule ? fieldId : undefined,
    }
    return (
      <div className="mt-3 flex max-w-[520px] flex-col gap-1">
        {input.type === 'lines' ? (
          <Textarea {...field} rows={2} placeholder={input.placeholder || '写最后的结果'} className="field-sizing-fixed font-mono text-sm" />
        ) : (
          <Input {...field} placeholder={input.placeholder || '答'} className="font-mono text-sm" />
        )}
        {input.rule && <FieldDescription id={fieldId}>{input.rule}</FieldDescription>}
      </div>
    )
  }
  return (
    <div className="mt-3 flex flex-col gap-2">
      {a.paper ? (
        <p className="rounded-xl bg-muted/60 px-3 py-2.5 text-sm text-muted-foreground">在纸上做，交卷后对照参考答案给自己打分</p>
      ) : (
        <Textarea
          value={a.text ?? ''}
          onChange={(e) => onChange(e.target.value.trim() ? { text: e.target.value } : null)}
          disabled={disabled}
          maxLength={5000}
          aria-label={`${label}的解答`}
          rows={6}
          placeholder="写关键步骤和结果"
          className="field-sizing-fixed text-[15px] leading-relaxed"
        />
      )}
      <div className="flex w-fit items-center gap-2">
        <Checkbox
          className="not-data-selected:border-muted-foreground/75"
          id={fieldId}
          isSelected={!!a.paper}
          isDisabled={disabled}
          onChange={(paper) => onChange(paper ? { paper: true, ...(a.text?.trim() ? { text: a.text } : {}) } : a.text?.trim() ? { text: a.text } : null)}
        />
        <Label htmlFor={fieldId} className="min-h-8 text-[13px] font-normal text-muted-foreground">在纸上做</Label>
      </div>
    </div>
  )
}
