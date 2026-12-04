import { ChevronDown } from '@gravity-ui/icons'
import { useMemo } from 'react'
import { ComboBox, Group } from 'react-aria-components'
import { imeComposing } from '../../lib/ime'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { SelectItem, SelectList, SelectPopover } from '../ui/select'

export default function ModelNameInput({ id, label, value, placeholder, disabled, models, onChange }: {
  id: string
  label: string
  value: string
  placeholder: string
  disabled: boolean
  models?: string[]
  onChange: (name: string) => void
}) {
  const items = useMemo(() => models?.map((name) => ({ name })), [models])
  if (!items) return <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}
    placeholder={placeholder} autoComplete="off" spellCheck={false} />
  return (
    <ComboBox id={id} aria-label={label} defaultItems={items} inputValue={value} onInputChange={onChange}
      menuTrigger="focus" allowsCustomValue allowsEmptyCollection isDisabled={disabled}>
      <Group className="relative">
        <Input placeholder="输入筛选，也可以手填" className="pr-9" autoComplete="off" spellCheck={false}
          onKeyDownCapture={(event) => { if (imeComposing(event)) event.stopPropagation() }} />
        <Button variant="ghost" size="icon-xs" aria-label={`展开${label}列表`}
          className="absolute inset-y-0 right-0.5 my-auto text-muted-foreground">
          <ChevronDown />
        </Button>
      </Group>
      <SelectPopover>
        <SelectList className="max-h-52 overscroll-contain p-1" renderEmptyState={() => (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">没有匹配的型号，可以手填。</p>
        )}>
          {({ name }: { name: string }) => <SelectItem id={name} textValue={name}><span className="truncate">{name}</span></SelectItem>}
        </SelectList>
      </SelectPopover>
    </ComboBox>
  )
}
