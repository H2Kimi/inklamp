/**
 * 考了哪些考点：按分层列出，每个点一下「考了 / 没考 / 记不清」（再点一次取消）。往年没考过的收起来。
 */
import { ChevronDown } from '@gravity-ui/icons'
import { useState } from 'react'
import type { RecallMark } from '../../api/afterexam'
import type { Tier } from '../../api/types'
import { Button } from '../ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { Collapsible, CollapsibleContent } from '../ui/collapsible'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { MARKS, groupPoints, tierGroup } from './rate'

type Point = { id: string; name: string; tier: Tier }

const SELECTED_HIT = 'data-selected:bg-primary data-selected:text-primary-foreground'
const SELECTED_OTHER = 'data-selected:bg-foreground/15 data-selected:text-foreground'

function Row({ p, mark, fromText, onMark }: { p: Point; mark: RecallMark | undefined; fromText: boolean; onMark: (m: RecallMark | null) => void }) {
  return (
    <div className="flex items-center gap-3 border-b border-border py-2 last:border-b-0">
      <span className="min-w-0 flex-1 truncate" title={p.name}>
        {p.name}
      </span>
      {fromText && mark === 'hit' && <span className="flex-none text-xs text-muted-foreground">补充里提到</span>}
      <ToggleGroup
        aria-label={`${p.name}考了没有`}
        selectionMode="single"
        size="sm"
        variant="outline"
        spacing={0}
        selectedKeys={mark ? [mark] : []}
        onSelectionChange={(k) => onMark(([...k][0] as RecallMark | undefined) ?? null)}
        className="flex-none"
      >
        {MARKS.map(([id, label]) => (
          // 选中的格子一眼能看出来：「考了」黑底白字，「没考」「记不清」深一档的灰
          <ToggleGroupItem key={id} id={id} className={id === 'hit' ? SELECTED_HIT : SELECTED_OTHER}>
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

export default function MarkList({
  points,
  marks,
  fromText,
  onMark,
  onRestMiss,
  materials = false,
}: {
  points: Point[]
  marks: Record<string, RecallMark>
  fromText: Set<string>
  onMark: (pointId: string, mark: RecallMark | null) => void
  /** 没点的都记成没考 */
  onRestMiss: () => void
  /** 只按资料估计的课：分层写「了解」「不考」 */
  materials?: boolean
}) {
  const groups = groupPoints(points)
  const main = groups.filter((g) => g.tier !== 'none')
  const rare = groups.find((g) => g.tier === 'none')
  const [showRare, setShowRare] = useState(() => !!rare?.points.some((p) => marks[p.id]))
  const marked = points.filter((p) => marks[p.id]).length
  const row = (p: Point) => <Row key={p.id} p={p} mark={marks[p.id]} fromText={fromText.has(p.id)} onMark={(m) => onMark(p.id, m)} />

  return (
    <Card>
      <CardHeader className="flex flex-row items-baseline">
        <CardTitle role="heading" aria-level={3} className="text-base">考了哪些考点</CardTitle>
        <span className="ml-auto text-sm text-muted-foreground tabular-nums">
          已记 {marked} / {points.length}
        </span>
      </CardHeader>
      <CardContent className="gap-0">
        {main.map((g) => (
          <div key={g.tier} className="pb-2">
            <div className="pt-2 pb-1 text-xs font-medium text-muted-foreground">
              {tierGroup(g.tier, materials)} · {g.points.length} 个
            </div>
            {g.points.map(row)}
          </div>
        ))}
        {rare && (
          <Collapsible isExpanded={showRare} onExpandedChange={setShowRare}>
            <h3>
              <Button slot="trigger" variant="ghost" size="sm" className="-ml-2 text-muted-foreground">
                {materials ? '不考的' : '往年没考过的'} {rare.points.length} 个
                <ChevronDown aria-hidden className={showRare ? 'rotate-180' : ''} />
              </Button>
            </h3>
            <CollapsibleContent>{rare.points.map(row)}</CollapsibleContent>
          </Collapsible>
        )}
      </CardContent>
      {marked > 0 && marked < points.length && (
        <CardFooter>
          <Button size="sm" variant="ghost" className="-ml-2 text-muted-foreground" onPress={onRestMiss}>
            没点的都记成没考
          </Button>
        </CardFooter>
      )}
    </Card>
  )
}
