/**
 * 考点表：点行看出处。「整理考点」模式下才有多选（合并、标为不考）和行内改名。
 */
import { ChevronRight, Pencil } from '@gravity-ui/icons'
import type { ComponentProps } from 'react'
import type { PaperSummary, PointView } from '../../api/types'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableSelectionCheckbox } from '../ui/table'
import { Hits, TierChip } from '../ui/widgets'
import { hitsOf, isExercise, num, tierLabel, typeLabel } from './format'
import RenameInput from './RenameInput'

export default function PointTable({
  rows,
  papers,
  materials = false,
  organize,
  selected,
  onSelectedChange,
  editing,
  onEdit,
  onRename,
  onOpen,
  emptyText,
}: {
  rows: PointView[]
  papers: PaperSummary[] | undefined
  materials?: boolean
  /** 整理考点模式：多选、改名 */
  organize: boolean
  selected: Set<string>
  onSelectedChange: (next: Set<string>) => void
  editing: string | null
  onEdit: (pointId: string | null) => void
  onRename: (pointId: string, name: string) => void
  onOpen: (pointId: string) => void
  emptyText: string
}) {
  const visible = new Set(rows.map((r) => r.id))
  // 只把当前筛选里看得见的行交给表格；看不见的已选项保留
  const selectedVisible = new Set([...selected].filter((id) => visible.has(id)))

  const onSelectionChange: NonNullable<ComponentProps<typeof Table>['onSelectionChange']> = (keys) => {
    const next = new Set([...selected].filter((id) => !visible.has(id)))
    const picked = keys === 'all' ? rows.map((r) => r.id) : [...keys].map(String)
    for (const id of picked) next.add(id)
    onSelectedChange(next)
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card **:data-[slot=checkbox]:not-data-selected:border-muted-foreground/75">
      <Table
        aria-label="考点"
        keyboardNavigationBehavior="tab"
        selectionMode={organize ? 'multiple' : 'none'}
        selectedKeys={organize ? selectedVisible : new Set()}
        onSelectionChange={onSelectionChange}
        onRowAction={(key) => {
          if (editing !== String(key)) onOpen(String(key))
        }}
        className="min-w-[720px] table-fixed [&_td:first-child]:pl-4 [&_th:first-child]:pl-4"
      >
        <TableHeader>
          {organize ? (
            <TableHead className="w-11 pe-0">
              <TableSelectionCheckbox label="全选" />
            </TableHead>
          ) : null}
          <TableHead isRowHeader>考点</TableHead>
          <TableHead className="w-24">
            <span className="sr-only">必考还是重点</span>
          </TableHead>
          <TableHead className="w-32">{materials ? '练习' : '考过几次'}</TableHead>
          {!materials && <TableHead className="w-32 text-right">每套约占几分</TableHead>}
          <TableHead className="w-40">题型</TableHead>
          <TableHead className="w-10">
            <span className="sr-only">查看</span>
          </TableHead>
        </TableHeader>
        <TableBody renderEmptyState={() => <div className="py-10 text-center text-muted-foreground">{emptyText}</div>}>
          {rows.map((p) => {
            const dim = p.tier === 'none'
            const isEditing = editing === p.id
            return (
              <TableRow key={p.id} id={p.id} className="group h-12 cursor-pointer">
                {organize ? (
                  <TableCell className="pe-0">
                    <TableSelectionCheckbox label={`选择 ${p.name}`} />
                  </TableCell>
                ) : null}
                <TableCell>
                  {isEditing && organize ? (
                    <RenameInput
                      value={p.name}
                      onCommit={(name) => {
                        onEdit(null)
                        onRename(p.id, name)
                      }}
                      onCancel={() => onEdit(null)}
                      className="-my-1.5 max-w-md"
                    />
                  ) : (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className={`min-w-0 truncate ${dim ? 'text-muted-foreground' : 'font-medium'}`} title={p.name}>
                        {p.name}
                      </span>
                      {p.outlineFlag === 'must' && (
                        <Badge variant="secondary" className="flex-none">
                          划重点
                        </Badge>
                      )}
                      {organize && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`改名：${p.name}`}
                          data-rename-trigger
                          className="flex-none opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                          onPress={() => onEdit(p.id)}
                        >
                          <Pencil className="size-3.5 text-muted-foreground" />
                        </Button>
                      )}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  {materials && p.tier === 'low' ? <Badge variant="secondary">{tierLabel(p.tier, true)}</Badge> : <TierChip tier={p.tier} />}
                </TableCell>
                <TableCell>
                  {materials ? (
                    <span className="text-xs text-muted-foreground tabular-nums">{new Set(p.questions.filter(isExercise).map((q) => q.id)).size} 道习题</span>
                  ) : <span className="flex items-center gap-2">
                    <Hits h={hitsOf(p, papers)} />
                    <span className="text-xs text-muted-foreground tabular-nums">{p.stats.papersHit} 次</span>
                  </span>}
                </TableCell>
                {!materials && <TableCell className={`text-right tabular-nums ${dim ? 'text-muted-foreground' : ''}`}>
                  {p.stats.avgScorePerPaper ? num(p.stats.avgScorePerPaper) : '—'}
                </TableCell>}
                <TableCell className="text-muted-foreground">
                  <span className="block truncate" title={typeLabel(p)}>
                    {typeLabel(p)}
                  </span>
                </TableCell>
                <TableCell>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
