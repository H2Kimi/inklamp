/**
 * 自测单（屏幕上）：每组一张卡片 —— 先看提问凭记忆想，按「看答案」翻开要点和典型题的答案，再标「会 / 不会」。
 * 「不会」记成一次答错（自评，和练习页一样只算弱证据），这个考点会排进复习；今天标过的进来直接是翻开的。
 */
import { useEffect, useRef, useState } from 'react'
import { type SelfMark, type SelfTestCounts, type SelfTestGroup, markSelfTest } from '../../api'
import { useAction } from '../../api/hooks'
import { streamSolution } from '../../api/solution'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Spinner } from '../ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { Rich } from '../../lib/rich'
import { link, navigate } from '../../lib/router'
import { TIER_LABEL, answerLines, optionLines } from './text'

const MARKS: [SelfMark, string][] = [
  ['know', '会'],
  ['dontknow', '不会'],
]

function GroupCard({
  courseId,
  g,
  n,
  onMarked,
  onReload,
}: {
  courseId: string
  g: SelfTestGroup
  n: number
  onMarked: (g: SelfTestGroup, counts: SelfTestCounts) => void
  onReload: () => Promise<void>
}) {
  const today = g.mark?.today ? g.mark.mark : null
  const [open, setOpen] = useState(!!today)
  // 看到这一组到标完用了多久（记进作答的用时）
  const shownAt = useRef(0)
  useEffect(() => {
    shownAt.current = Date.now()
  }, [])
  const save = useAction((mark: SelfMark) => markSelfTest(courseId, { pointId: g.pointId, mark, seconds: (Date.now() - shownAt.current) / 1000 }), {
    onSuccess: (r) => onMarked({ ...g, mark: r.mark }, r.counts),
  })
  const ex = g.example
  const ans = ex?.answer
  // 往年题还没有答案：让 AI 写一份（和练习页「看答案和思路」是同一份，存下后这里和打印版都能用）
  const solve = useAction(async () => {
    if (!ex) return
    await streamSolution(courseId, ex.questionId, { onDelta: () => {} })
    await onReload()
  })
  return (
    <Card>
      <CardContent className="gap-3">
        <div className="flex items-baseline gap-2 text-sm text-muted-foreground">
          <span className="w-5 flex-none tabular-nums">{n}</span>
          <span className="min-w-0 truncate" title={g.pointName}>
            {g.pointName}
          </span>
          <span className="flex-none text-xs">{TIER_LABEL[g.tier]}</span>
          {g.mark && !g.mark.today && <span className="ml-auto flex-none text-xs">上次{g.mark.mark === 'know' ? '会' : '不会'}</span>}
        </div>
        <Rich as="p" className="pl-7 text-[17px] leading-relaxed font-medium">
          {g.q}
        </Rich>
        {ex && (
          <div className="ml-7 border-l-2 border-border pl-3 text-[14px] leading-relaxed">
            <div className="mb-0.5 text-xs text-muted-foreground">典型题 · {ex.source}</div>
            <Rich as="div">{ex.stem}</Rich>
            {ex.options?.length ? (
              <div className="flex flex-wrap gap-x-6">
                {optionLines(ex.options).map((o) => (
                  <Rich key={o} as="div" className="min-w-[40%]">
                    {o}
                  </Rich>
                ))}
              </div>
            ) : null}
          </div>
        )}
        <div className="pl-7">
          {!open ? (
            <Button size="sm" variant="secondary" onPress={() => setOpen(true)}>
              看答案
            </Button>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="rounded-xl bg-muted px-4 py-3 font-serif text-[15px] leading-[1.85]">
                {answerLines(g.a).map((l, i) => (
                  <Rich key={i} as="div">
                    {l}
                  </Rich>
                ))}
                {ex && (
                  <div className="mt-1.5 border-t border-border pt-1.5 font-sans text-[14px]">
                    <span className="mr-2 text-xs text-muted-foreground">题的答案</span>
                    {ans ? (
                      <>
                        <Rich>{ans.text}</Rich>
                        {ans.by === 'model' && <span className="ml-2 text-xs text-muted-foreground">AI 解答，仅供参考</span>}
                      </>
                    ) : ex.kind === 'past' ? (
                      <Button size="sm" variant="ghost" className="-my-1 text-muted-foreground" isPending={solve.pending} onPress={() => void solve.run()}>
                        {solve.pending && <Spinner data-icon="inline-start" />}
                        {solve.pending ? '正在写答案' : '让 AI 写一份答案'}
                      </Button>
                    ) : null}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-3">
                <ToggleGroup
                  aria-label={`${g.pointName}：会不会`}
                  size="sm"
                  variant="outline"
                  spacing={0}
                  selectionMode="single"
                  disallowEmptySelection
                  isDisabled={save.pending}
                  selectedKeys={today ? [today] : []}
                  onSelectionChange={(k) => {
                    const v = [...k][0]
                    if (v && v !== today) void save.run(String(v) as SelfMark)
                  }}
                  className="w-fit"
                >
                  {MARKS.map(([id, label]) => (
                    <ToggleGroupItem key={id} id={id} className="min-w-16">
                      {label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {today === 'dontknow' && <span className="text-sm text-muted-foreground">已加进复习</span>}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

export default function SelfTestScreen({
  courseId,
  groups,
  counts,
  onMarked,
  onReload,
}: {
  courseId: string
  groups: SelfTestGroup[]
  counts: SelfTestCounts
  onMarked: (g: SelfTestGroup, counts: SelfTestCounts) => void
  onReload: () => Promise<void>
}) {
  const done = counts.groups > 0 && counts.markedToday >= counts.groups
  return (
    <div className="mx-auto flex max-w-[794px] flex-col gap-4">
      {groups.map((g, i) => (
        <GroupCard key={g.id} courseId={courseId} g={g} n={i + 1} onMarked={onMarked} onReload={onReload} />
      ))}
      {done && (
        <Card>
          <CardContent className="flex-row items-center gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium">这一轮标完了</div>
              <div className="mt-0.5 text-sm text-muted-foreground">
                {counts.dontKnowToday ? `不会 ${counts.dontKnowToday} 组，已经排进复习` : '都会了'}
              </div>
            </div>
            <Button variant={counts.dontKnowToday ? 'default' : 'secondary'} onPress={() => navigate(link.plan())}>
              看今天的计划
            </Button>
          </CardContent>
        </Card>
      )}
      <p className="text-center text-xs text-muted-foreground">提问和要点由 AI 按考点整理，拿不准时以课本为准</p>
    </div>
  )
}
