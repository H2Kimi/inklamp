/**
 * 「全部记忆」抽屉：每节课讲过的要点、上次卡住的地方 / 你喜欢的讲法 / 你的写法 / 记一笔、问过的问题、做题情况和看过的片段（这两组只读，是现算的）。
 * 其余每条能改能删；清空这门课的记忆要二次确认（不动作答、掌握度和观看记录）。
 */
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { ApiState } from '../../api/hooks'
import { type MemPayload, clearCourseMemory, deleteCourseMemory, patchCourseMemory } from '../../api/lesson'
import { notifyError } from '../../lib/notify'
import { Rich } from '../../lib/rich'
import { Empty, ErrorState, Loading } from '../ui/states'
import { AlertDialog, AlertDialogCancel, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Sheet, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet'
import { Spinner } from '../ui/spinner'
import { EditableItem } from './EditableItem'
import { FACT_KINDS, MEMORY_KIND_LABEL, memoryCounts } from './labels'

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (!count) return null
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 pb-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
      </div>
      {children}
    </section>
  )
}

const lessonTag = (no?: number) =>
  no ? (
    <Badge variant="outline" className="mt-0.5 flex-none font-normal text-muted-foreground">
      第 {no} 课
    </Badge>
  ) : null

export function MemoryDrawer({
  courseId,
  memory,
  isOpen,
  onOpenChange,
  focusId,
}: {
  courseId: string
  memory: ApiState<MemPayload>
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  /** 打开时滚到这一条 */
  focusId?: string | null
}) {
  const [confirm, setConfirm] = useState(false)
  const [clearing, setClearing] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const { data, error, reload } = memory

  useEffect(() => {
    if (!isOpen || !focusId || !data) return
    const t = setTimeout(() => {
      body.current?.querySelector(`[data-mem="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: 'center' })
    }, 200)
    return () => clearTimeout(t)
  }, [isOpen, focusId, data])

  const patch = async (id: string, p: Parameters<typeof patchCourseMemory>[2]) => {
    await patchCourseMemory(courseId, id, p)
    await reload()
  }
  const del = async (id: string) => {
    await deleteCourseMemory(courseId, id)
    await reload()
  }

  const { editable, total } = data ? memoryCounts(data) : { editable: 0, total: 0 }
  const facts = (k: string) => data?.facts.filter((f) => f.kind === k) ?? []

  return (
    <>
      <Sheet isOpen={isOpen} onOpenChange={onOpenChange} side="right" className="data-[side=right]:w-[520px] data-[side=right]:max-w-[92vw] data-[side=right]:sm:max-w-[520px]">
            <SheetHeader className="pr-10">
              <SheetTitle className="text-lg">全部记忆</SheetTitle>
            </SheetHeader>
            <div ref={body} className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4">
              {error && !data ? (
                <ErrorState error={error} onRetry={() => void reload()} />
              ) : !data ? (
                <Loading />
              ) : total === 0 ? (
                <Empty title="还没有记忆" />
              ) : (
                <>
                  <Group title="每节课讲过的要点" count={data.lessonLogs.length}>
                    {data.lessonLogs.map((l) => (
                      <div key={l.id} data-mem={l.id} className="flex flex-col gap-1 border-b py-2.5 last:border-b-0">
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span className="min-w-0 flex-1 truncate">
                            {l.lessonNo ? `第 ${l.lessonNo} 课 · ` : ''}
                            {l.lessonTitle ?? ''}
                          </span>
                          <Button size="xs" variant="ghost" className="text-muted-foreground" onPress={() => void del(l.id).catch(notifyError)}>
                            删掉这节的记录
                          </Button>
                        </div>
                        {l.summary.map((s, i) => (
                          <EditableItem
                            key={`${i}:${s}`}
                            text={s}
                            maxLength={200}
                            lead={<span className="mt-[3px] flex-none text-muted-foreground">·</span>}
                            textClassName="text-sm leading-relaxed"
                            onSave={(t) => patch(l.id, { summary: l.summary.map((x, j) => (j === i ? t : x)) })}
                            onDelete={() => (l.summary.length > 1 ? patch(l.id, { summary: l.summary.filter((_, j) => j !== i) }) : del(l.id))}
                          />
                        ))}
                        {l.performance && (
                          <EditableItem
                            text={l.performance}
                            maxLength={300}
                            lead={<span className="mt-px flex-none text-xs text-muted-foreground">表现</span>}
                            textClassName="text-sm leading-relaxed text-muted-foreground"
                            onSave={(t) => patch(l.id, { performance: t })}
                            onDelete={() => patch(l.id, { performance: null })}
                          />
                        )}
                      </div>
                    ))}
                  </Group>
                  {FACT_KINDS.map(([k, label]) => (
                    <Group key={k} title={label} count={facts(k).length}>
                      {facts(k).map((f) => (
                        <div key={f.id} data-mem={f.id} className="border-b py-2 last:border-b-0">
                          <EditableItem
                            text={f.text}
                            lead={lessonTag(f.lessonNo)}
                            textClassName="text-sm leading-relaxed"
                            onSave={(t) => patch(f.id, { text: t })}
                            onDelete={() => del(f.id)}
                          />
                        </div>
                      ))}
                    </Group>
                  ))}
                  <Group title={MEMORY_KIND_LABEL.question} count={data.questions.length}>
                    {data.questions.map((q) => (
                      <div key={q.id} data-mem={q.id} className="flex flex-col gap-1 border-b py-2 last:border-b-0">
                        <EditableItem
                          text={q.text}
                          lead={
                            <Badge variant={q.status === 'open' ? 'secondary' : 'outline'} className="mt-0.5 flex-none font-normal text-muted-foreground">
                              {q.status === 'open' ? '没讲透' : '讲过了'}
                            </Badge>
                          }
                          textClassName="text-sm leading-relaxed"
                          onSave={(t) => patch(q.id, { text: t })}
                          onDelete={() => del(q.id)}
                        />
                        {q.answer && (
                          <Rich as="p" className="pl-1 text-xs leading-relaxed text-muted-foreground">
                            {q.answer}
                          </Rich>
                        )}
                      </div>
                    ))}
                  </Group>
                  <Group title="做题情况" count={data.mastery.length}>
                    {data.mastery.map((m) => (
                      <div key={m.id} data-mem={m.id} className="border-b py-2 text-sm leading-relaxed last:border-b-0">
                        <Rich>{m.text}</Rich>
                      </div>
                    ))}
                  </Group>
                  <Group title="看过的片段" count={data.clipViews?.length ?? 0}>
                    {data.clipViews?.map((v) => (
                      <div key={v.id} data-mem={v.id} className="flex items-start gap-1.5 border-b py-2 last:border-b-0">
                        {lessonTag(v.lessonNo)}
                        <Rich as="div" className="min-w-0 flex-1 text-sm leading-relaxed break-words">
                          {v.text}
                        </Rich>
                      </div>
                    ))}
                  </Group>
                </>
              )}
            </div>
            {editable > 0 && (
              <SheetFooter className="items-start border-t">
                <Button size="sm" variant="ghost" className="text-muted-foreground" onPress={() => setConfirm(true)}>
                  清空这门课的记忆
                </Button>
              </SheetFooter>
            )}
      </Sheet>

      <AlertDialog isKeyboardDismissDisabled isOpen={confirm} onOpenChange={(o) => !o && !clearing && setConfirm(false)} className="sm:max-w-[400px]">
            <AlertDialogHeader>
              <AlertDialogTitle>清空这门课的记忆？</AlertDialogTitle>
              <AlertDialogDescription>每节课的要点、卡住的地方、你的习惯和问过的问题都会删掉，做题记录不受影响。</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel isDisabled={clearing}>取消</AlertDialogCancel>
              <Button
                variant="destructive"
                isPending={clearing}
                onPress={async () => {
                  setClearing(true)
                  try {
                    await clearCourseMemory(courseId)
                    await reload()
                    setConfirm(false)
                  } catch (e) {
                    notifyError(e)
                  } finally {
                    setClearing(false)
                  }
                }}
              >
                {clearing && <Spinner data-icon="inline-start" />}
                清空
              </Button>
            </AlertDialogFooter>
      </AlertDialog>
    </>
  )
}
