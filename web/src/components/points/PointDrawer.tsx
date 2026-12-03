/**
 * 右侧抽屉：一个考点的往年题。默认只读，底部是「去上这节课（第 n 课）」「练这类题」；
 * 「整理考点」模式下才有修正（改名、改分层、合并到…、每题挪到…、标为不考）。也用来列「未归类」的题（整理时能挪）。
 */
import { ArrowRight, ChevronDown, Pencil, Xmark } from '@gravity-ui/icons'
import { useRef, useState } from 'react'
import type { PaperSummary, PointView, QuestionRef, Tier } from '../../api/types'
import { ROLE_LABEL } from '../course/labels'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader } from '../ui/card'
import { DropdownMenu, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { Separator } from '../ui/separator'
import { SheetClose, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet'
import { Spinner } from '../ui/spinner'
import { Empty, ErrorState, Loading } from '../ui/states'
import { Hits, TierChip } from '../ui/widgets'
import { navigate } from '../../lib/router'
import { Rich } from '../../lib/rich'
import { groupQuestions, hitsOf, isExercise, num, refLabel, tierLabel, typeLabel, type QuestionGroup } from './format'
import PointMenu from './PointMenu'
import RenameInput from './RenameInput'
import { SwipeableSheet } from './SwipeableSheet'

export type DrawerSubject =
  | { kind: 'point'; point: PointView }
  | { kind: 'unassigned'; questions: QuestionRef[] | undefined; error?: unknown; onRetry: () => void }

const LETTERS = 'ABCDEFGHIJ'

function QuestionCard({
  group,
  points,
  currentId,
  organize,
  onMove,
}: {
  group: QuestionGroup
  points: PointView[]
  currentId: string | null
  organize: boolean
  onMove: (questionId: string, toPointId: string) => void
}) {
  const q = group.first
  const short = q.options?.every((o) => o.length <= 24)
  return (
    <Card size="sm">
      <CardHeader className="flex flex-row items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{group.refs.map(refLabel).join('　')}</span>
        {group.refs.some((ref) => ref.unreviewed) && <Badge variant="outline" className="flex-none text-muted-foreground">未核对</Badge>}
        {isExercise(q) ? <span className="flex-none">资料习题</span> : <span className="flex-none tabular-nums">{num(q.score)} 分</span>}
        {organize && (
          <PointMenu points={points} exclude={currentId ? [currentId] : []} onPick={(to) => onMove(q.id, to)} label="挪到别的考点">
            挪到…
          </PointMenu>
        )}
      </CardHeader>
      <CardContent className="gap-2">
        <Rich as="div" className="font-serif text-[14px] leading-[1.9] break-words">
          {q.stem}
        </Rich>
        {q.options && q.options.length > 0 && (
          <ol className={`grid gap-x-6 gap-y-1 font-serif text-[14px] leading-[1.8] ${short ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {q.options.map((o, i) => (
              <li key={i} className="flex min-w-0 gap-1.5">
                <span className="flex-none">{LETTERS[i] ?? i + 1}.</span>
                <Rich className="min-w-0 break-words">{o}</Rich>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}

export default function PointDrawer({
  subject,
  points,
  papers,
  materials = false,
  fileNames,
  manualTier,
  pending,
  organize,
  lesson,
  onPractice,
  onClose,
  onRename,
  onSetTier,
  onExclude,
  onRestoreTier,
  onMergeInto,
  onMove,
}: {
  subject: DrawerSubject | null
  points: PointView[]
  papers: PaperSummary[] | undefined
  materials?: boolean
  fileNames?: Map<string, string>
  /** 这个考点有手动定层 */
  manualTier: boolean
  /** 有修正在提交（只用来给按钮转圈；重复提交由页面挡掉） */
  pending: boolean
  /** 整理考点模式：显示修正按钮 */
  organize: boolean
  /** 讲这个考点的课（没有课程表或课程表里没有它为 null） */
  lesson: (pointId: string) => { href: string; label: string } | null
  /** 练这类题 */
  onPractice: (pointId: string) => void
  onClose: () => void
  onRename: (pointId: string, name: string) => void
  onSetTier: (pointId: string, tier: Tier) => void
  onExclude: (pointId: string) => Promise<unknown>
  onRestoreTier: (pointId: string) => Promise<unknown>
  onMergeInto: (pointId: string, intoId: string) => void
  onMove: (questionId: string, toPointId: string) => Promise<unknown>
}) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  // 挪走的题卡片会消失，焦点跟着丢到 body 上（Esc 就关不掉抽屉了）；丢了就放回抽屉正文
  const move = async (questionId: string, toPointId: string) => {
    await onMove(questionId, toPointId)
    requestAnimationFrame(() => {
      const el = bodyRef.current
      if (el && !el.closest('[role=dialog]')?.contains(document.activeElement)) el.focus()
    })
  }
  // 「标为不考 / 恢复」按下后转圈，直到这次修正回来
  const [tierBusy, setTierBusy] = useState(false)
  const runTier = async (fn: () => Promise<unknown>) => {
    setTierBusy(true)
    try {
      await fn()
    } finally {
      setTierBusy(false)
    }
  }
  const point = subject?.kind === 'point' ? subject.point : null
  const refs = subject?.kind === 'point' ? subject.point.questions : (subject?.questions ?? [])
  const groups = groupQuestions(refs, papers)

  return (
    <SwipeableSheet
      className="gap-0 data-[side=right]:w-[min(560px,92vw)] data-[side=right]:sm:max-w-none"
      isOpen={!!subject}
      onClose={() => {
        setRenaming(null)
        onClose()
      }}
    >
      <SheetClose size="icon-sm" variant="ghost" aria-label="Close" className="absolute top-4 right-4"><Xmark /></SheetClose>
      {subject && (
        <>
          <SheetHeader className="shrink-0 gap-2 p-5 pr-14">
            {point ? (
              <>
                {renaming === point.id ? (
                  <>
                    <SheetTitle className="sr-only">{point.name}</SheetTitle>
                    <RenameInput
                      key={point.id}
                      value={point.name}
                      onCommit={(name) => {
                        setRenaming(null)
                        onRename(point.id, name)
                      }}
                      onCancel={() => setRenaming(null)}
                    />
                  </>
                ) : (
                  <SheetTitle className="flex min-w-0 items-start gap-2 text-lg">
                    <span className="min-w-0 break-words">{point.name}</span>
                    <span className="mt-[3px] flex-none">
                      {materials && point.tier === 'low' ? <Badge variant="secondary">了解</Badge> : <TierChip tier={point.tier} />}
                    </span>
                  </SheetTitle>
                )}
                {!materials && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                  <Hits h={hitsOf(point, papers)} />
                  <span className="tabular-nums">往年共 {num(point.stats.totalScore)} 分</span>
                  <span className="tabular-nums">每套约 {num(point.stats.avgScorePerPaper)} 分</span>
                  <span>{typeLabel(point)}</span>
                </div>}
                {point.description && <p className="text-sm text-muted-foreground">{point.description}</p>}
                {point.aliases.length > 0 && <div className="text-xs text-muted-foreground">又称 {point.aliases.join('、')}</div>}
              </>
            ) : (
              <SheetTitle className="text-lg">没归到考点的题</SheetTitle>
            )}
          </SheetHeader>
          <div ref={bodyRef} data-sheet-scroll tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-5 py-1 pb-5 outline-none">
            {!!point?.materialRefs?.length && (
              <div className="mb-4 text-sm text-muted-foreground">
                <div className="mb-1 font-medium text-foreground">出处</div>
                <ul className="space-y-1">
                  {point.materialRefs.slice(0, 8).map((r) => (
                    <li key={`${r.sourceId}:${r.page}`}>{fileNames?.get(r.sourceId) ?? ROLE_LABEL[r.role]} · 第 {r.page} 页</li>
                  ))}
                </ul>
              </div>
            )}
            {subject.kind === 'unassigned' && subject.error ? (
              <ErrorState error={subject.error} onRetry={subject.onRetry} />
            ) : subject.kind === 'unassigned' && !subject.questions ? (
              <Loading />
            ) : groups.length === 0 ? (
              <Empty title={point ? '这个知识点还没有题，可以先上课' : '没有这样的题'} className="py-10" />
            ) : (
              <div className="flex flex-col gap-3">
                {groups.map((g) => (
                  <QuestionCard key={g.id} group={g} points={points} currentId={point?.id ?? null} organize={organize} onMove={(id, to) => void move(id, to)} />
                ))}
              </div>
            )}
          </div>
          {point && !organize && (
            <>
              <Separator />
              <SheetFooter className="shrink-0 flex-row flex-wrap items-center justify-start gap-2">
                {(() => {
                  const l = lesson(point.id)
                  return (
                    <>
                      {l && (
                        <Button onPress={() => navigate(l.href)}>
                          {l.label}
                          <ArrowRight className="size-4" />
                        </Button>
                      )}
                      <Button variant={l ? 'secondary' : 'default'} onPress={() => onPractice(point.id)}>
                        练这类题
                      </Button>
                    </>
                  )
                })()}
              </SheetFooter>
            </>
          )}
          {point && organize && (
            <>
              <Separator />
              <SheetFooter className="shrink-0 flex-row flex-wrap items-center justify-start gap-1">
                <Button size="sm" variant="ghost" data-rename-trigger onPress={() => setRenaming(point.id)}>
                  <Pencil className="size-3.5" />
                  改名
                </Button>
                <DropdownMenuTrigger>
                  <Button size="sm" variant="ghost">
                    改成…
                    <ChevronDown className="size-3.5" />
                  </Button>
                  <DropdownMenu
                    placement="top start"
                    aria-label="改成必考、重点或低频"
                    onAction={(key) => {
                      if (key === 'auto') onRestoreTier(point.id)
                      else if (key !== point.tier) onSetTier(point.id, key as Tier)
                    }}
                  >
                    <DropdownMenuGroup selectionMode="single" selectedKeys={[point.tier]}>
                      {(['must', 'key', 'low'] as Tier[]).map((t) => (
                        <DropdownMenuItem key={t} id={t} textValue={tierLabel(t, materials)}>
                          {tierLabel(t, materials)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                    {manualTier ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuItem id="auto" textValue={materials ? '按资料分层' : '按往年考的次数'} className="ps-7">
                            {materials ? '按资料分层' : '按往年考的次数'}
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </>
                    ) : null}
                  </DropdownMenu>
                </DropdownMenuTrigger>
                <PointMenu points={points} exclude={[point.id]} onPick={(into) => onMergeInto(point.id, into)} label="合并到…">
                  合并到…
                </PointMenu>
                {point.tier === 'none' ? (
                  manualTier && (
                    <Button size="sm" variant="secondary" className="ml-auto" isPending={pending && tierBusy} onPress={() => void runTier(() => onRestoreTier(point.id))}>
                      {pending && tierBusy && <Spinner aria-hidden />}
                      恢复
                    </Button>
                  )
                ) : (
                  <Button size="sm" variant="secondary" className="ml-auto" isPending={pending && tierBusy} onPress={() => void runTier(() => onExclude(point.id))}>
                    {pending && tierBusy && <Spinner aria-hidden />}
                    标为不考
                  </Button>
                )}
              </SheetFooter>
            </>
          )}
        </>
      )}
    </SwipeableSheet>
  )
}
