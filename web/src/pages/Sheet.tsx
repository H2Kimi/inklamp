/**
 * 自测单（M2-G，课程「⋯」→ 自测单，#/c/<id>/sheet）：考前几天快速自测，不是重读笔记。
 * - 在屏幕上自测：每组一句提问 → 看答案 → 标「会 / 不会」（「不会」排进复习）
 * - 打印版：A4 两栏，答案印在每页底部，或「答案另起一页」
 * 内容由 AI 按考点写一次、存下复用；考点变了自动重写（components/sheets/useSheet）。
 */
import { Printer } from '@gravity-ui/icons'
import { useState } from 'react'
import { type Course, type SelfTestCounts, type SelfTestGroup, type SelfTestPayload, generateSelfTest, getSelfTest } from '../api'
import SelfTestPrint from '../components/sheets/SelfTestPrint'
import SelfTestScreen from '../components/sheets/SelfTestScreen'
import { SheetStates, StaleNote } from '../components/sheets/SheetStates'
import { PrintOption } from '../components/sheets/paper'
import { useSheet } from '../components/sheets/useSheet'
import { Button } from '../components/ui/button'
import { ErrorState, Loading } from '../components/ui/states'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs'
import { setQuery, useRoute } from '../lib/router'

type View = 'screen' | 'print'

export default function Sheet({ course }: { course: Course }) {
  const route = useRoute()
  const view: View = route.query.view === 'print' ? 'print' : 'screen'
  const [separate, setSeparate] = useState(false)
  const s = useSheet<SelfTestPayload>(course.id, getSelfTest, generateSelfTest)

  if (s.error && !s.data) return <ErrorState error={s.error} onRetry={() => void s.reload()} />
  if (!s.data) return <Loading />
  const d = s.data
  const groups = d.sheet?.groups ?? []
  const states = (
    <SheetStates
      courseId={course.id}
      data={d}
      content={groups.length > 0}
      writing={s.writing}
      genError={s.genError}
      retry={() => void s.retry()}
      what="自测单"
      seconds={40}
    />
  )
  if (!groups.length) return states

  const onMarked = (g: SelfTestGroup, counts: SelfTestCounts) =>
    s.setData((prev) => (prev?.sheet ? { ...prev, counts, sheet: { ...prev.sheet, groups: prev.sheet.groups.map((x) => (x.id === g.id ? g : x)) } } : prev!))

  return (
    <Tabs className="gap-0 print:block" selectedKey={view} onSelectionChange={(k) => setQuery({ view: k === 'print' ? 'print' : null })}>
      <div className="no-print mx-auto mb-4 flex w-full max-w-[794px] items-center gap-4">
        <TabsList aria-label="自测单" className="mr-auto group-data-horizontal/tabs:h-10">
          <TabsTrigger id="screen" className="h-8">在屏幕上自测</TabsTrigger>
          <TabsTrigger id="print" className="h-8">打印版</TabsTrigger>
        </TabsList>
        {view === 'screen' ? (
          <span className="text-sm text-muted-foreground tabular-nums">
            今天标了 {d.counts.markedToday} / {d.counts.groups} 组{d.counts.dontKnowToday ? ` · 不会 ${d.counts.dontKnowToday} 组` : ''}
          </span>
        ) : (
          <>
            <PrintOption isSelected={separate} onChange={setSeparate}>答案另起一页</PrintOption>
            <Button onPress={() => window.print()}>
              <Printer className="size-4" />
              打印
            </Button>
          </>
        )}
      </div>
      {d.status === 'stale' && <StaleNote writing={s.writing} needKey={d.needKey} failed={!!s.genError} onRetry={() => void s.retry()} />}
      <TabsContent id="screen">
        <SelfTestScreen courseId={course.id} groups={groups} counts={d.counts} onMarked={onMarked} onReload={s.reload} />
      </TabsContent>
      <TabsContent id="print">
        <SelfTestPrint course={course} groups={groups} answersSeparate={separate} />
      </TabsContent>
    </Tabs>
  )
}
