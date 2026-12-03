import { SelectGroup, SelectItem, SelectLabel, SelectList } from '../ui/select'
import { MEMORY_TEXT, memoryOf, pauseText, phaseStatus, TIER_GROUPS } from '../learn/labels'
import type { PointRow } from '../learn/PointList'
import { StatusDot } from '../ui/widgets'

export function MaterialPointList({ rows, selected, onSelect }: { rows: PointRow[]; selected?: string; onSelect: (id: string) => void }) {
  return (
    <SelectList aria-label="知识点" selectionMode="single" disallowEmptySelection selectedKeys={selected ? [selected] : []}
      onSelectionChange={(keys) => {
        const [id] = keys
        if (id !== undefined) onSelect(String(id))
      }} className="p-0 [&_.st--stuck]:bg-muted-foreground">
      {TIER_GROUPS.map(([tier, label]) => {
        const items = rows.filter((r) => r.point.tier === tier)
        if (!items.length) return null
        return (
          <SelectGroup key={tier}>
            <SelectLabel>{tier === 'low' ? '了解' : label}</SelectLabel>
            {items.map(({ point, phase, memory, pAtExam }) => (
              <SelectItem key={point.id} id={point.id} textValue={point.name}
                layout="row">
                <StatusDot s={phaseStatus(phase)} />
                <span className={`min-w-0 flex-1 truncate ${tier === 'none' ? 'text-muted-foreground' : ''}`} title={point.name}>{point.name}</span>
                <span className="flex-none text-xs text-muted-foreground">{pauseText(phase) ?? MEMORY_TEXT[memoryOf({ memory, phase, pAtExam })]}</span>
              </SelectItem>
            ))}
          </SelectGroup>
        )
      })}
    </SelectList>
  )
}
