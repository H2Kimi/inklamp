/** 练习页左栏：按分层列考点，状态点 + 还没学 / 记得牢 / 快忘了 */
import { SelectGroup, SelectItem, SelectLabel, SelectList } from '../ui/select'
import type { MasteryPhase, PointView } from '../../api'
import { StatusDot } from '../ui/widgets'
import { MEMORY_TEXT, type MemoryStatus, TIER_GROUPS, memoryOf, pauseText, phaseStatus } from './labels'

export interface PointRow {
  point: PointView
  phase?: MasteryPhase
  pAtExam?: number
  memory?: MemoryStatus
}

export function PointList({ rows, selected, onSelect }: { rows: PointRow[]; selected?: string; onSelect: (id: string) => void }) {
  return (
    <SelectList
      aria-label="考点"
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={selected ? [selected] : []}
      onSelectionChange={(k) => {
        const id = [...(k as Set<string>)][0]
        if (id) onSelect(String(id))
      }}
      className="p-0"
    >
      {TIER_GROUPS.map(([tier, label]) => {
        const items = rows.filter((r) => r.point.tier === tier)
        if (!items.length) return null
        return (
          <SelectGroup key={tier}>
            <SelectLabel>{label}</SelectLabel>
            {items.map(({ point: p, phase, pAtExam, memory }) => {
              const st = phaseStatus(phase)
              const m = memoryOf({ memory, phase, pAtExam })
              return (
                <SelectItem
                  key={p.id}
                  id={p.id}
                  textValue={p.name}
                  layout="row"
                >
                  <StatusDot s={st} />
                  <span className={`min-w-0 flex-1 truncate ${tier === 'none' ? 'text-muted-foreground' : ''}`} title={p.name}>
                    {p.name}
                  </span>
                  <span className={`flex-none text-xs ${m === 'solid' ? 'text-foreground' : 'text-muted-foreground'}`}>{pauseText(phase) ?? MEMORY_TEXT[m]}</span>
                </SelectItem>
              )
            })}
          </SelectGroup>
        )
      })}
    </SelectList>
  )
}
