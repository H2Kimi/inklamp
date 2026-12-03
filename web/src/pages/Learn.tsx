/**
 * 课程 · 练习。左：预计分 + 考点（按分层，状态点 + 还没学 / 记得牢 / 快忘了）；中、右：当前考点（见 components/learn/PointPane）。
 * 外壳给的是整页高度（main 是 flex 列、不滚动），这里 flex-1 + 各栏自己滚动。
 * 窄屏（< 1440px）收起左栏，考点标题右边的「全部考点」打开同样内容的抽屉，中间栏不至于挤成一条。
 * 从计划页带 ?point=&mode= 进来时直接打开那个考点；?family= 是错题本「再来一道同类题」要出的母题。
 */
import { ListUl, Xmark } from '@gravity-ui/icons'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Sheet, SheetClose, SheetHeader, SheetTitle } from '../components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs'
import { useEffect, useMemo, useState } from 'react'
import { useApi } from '../api/hooks'
import { type Course, type ForecastPayload, getForecast, getPlan, getPoints, getSyllabusBrief, listPapers } from '../api/index'
import { PointList, type PointRow } from '../components/learn/PointList'
import { PointPane } from '../components/learn/PointPane'
import { MaterialPointList } from '../components/course/MaterialPointList'
import { MaterialPractice } from '../components/course/MaterialPractice'
import { masteryCopy, usesMaterialBasis } from '../components/course/progress'
import { isExercise } from '../components/points/format'
import { getMemoryStatus } from '../api/solution'
import { type MemoryStatus, passLine, roundScore } from '../components/learn/labels'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { PredictedScore } from '../components/ui/widgets'
import { planQuery } from '../lib/planPrefs'
import { type LearnMode, link, navigate, setQuery } from '../lib/router'

const FILTERS: { id: string; label: string }[] = [
  { id: 'today', label: '今天' },
  { id: 'all', label: '全部' },
  { id: 'open', label: '没过的' },
]

export default function Learn({ course, pointId, mode }: { course: Course; pointId?: string; mode?: LearnMode }) {
  const points = useApi((s) => getPoints(course.id, s), [course.id])
  const fc = useApi((s) => getForecast(course.id, s), [course.id])
  // 每个考点的「还没学 / 记得牢 / 快忘了」（和考点标题旁边的一致）；取不到时按阶段兜底
  const mem = useApi((s) => getMemoryStatus(course.id, s), [course.id])
  const papers = useApi((s) => listPapers(course.id, s), [course.id])
  // 今天的计划（跨课程排的那份，带计划页设的可学时间和睡觉时间，和计划页一致），只取这门课的考点
  const plan = useApi((s) => getPlan(planQuery(), s), [course.id])
  // 课程表（练习页入口的「去上这节课（第 n 课）」）
  const syl = useApi((s) => getSyllabusBrief(course.id, s), [course.id])
  const [filter, setFilter] = useState('all')
  const [listOpen, setListOpen] = useState(false)

  const rows: PointRow[] = useMemo(() => {
    const byId = new Map(fc.data?.points.map((p) => [p.pointId, p]))
    return (points.data?.points ?? []).map((p) => {
      const x = byId.get(p.id) as (ForecastPayload['points'][number] & { memory?: MemoryStatus }) | undefined
      const memory: MemoryStatus | undefined = mem.data ? (mem.data[p.id] ?? 'unlearned') : x?.memory
      return { point: p, phase: x?.phase, pAtExam: x?.pAtExam, memory }
    })
  }, [points.data, fc.data, mem.data])

  const todayIds = useMemo(() => {
    const ids: string[] = []
    for (const it of plan.data?.items ?? []) if (it.courseId === course.id && !ids.includes(it.pointId)) ids.push(it.pointId)
    return ids
  }, [plan.data, course.id])

  // 每个考点在各套卷里有没有出现（卷子按年份从早到晚）
  const hits = useMemo(() => {
    const m = new Map<string, number[]>()
    const ps = [...(papers.data ?? [])].sort((a, b) => (a.year ?? '').localeCompare(b.year ?? '') || (a.code ?? '').localeCompare(b.code ?? ''))
    for (const p of points.data?.points ?? []) {
      if (ps.length) m.set(p.id, ps.map((pp) => (p.questions.some((q) => q.paperId === pp.id) ? 1 : 0)))
      else m.set(p.id, Array.from({ length: p.stats.papersTotal }, (_, i) => (i < p.stats.papersHit ? 1 : 0)))
    }
    return m
  }, [papers.data, points.data])

  const planSettled = !!plan.data || !!plan.error
  const selected = useMemo(() => {
    if (pointId) return pointId
    if (!planSettled || rows.length === 0) return undefined
    const today = todayIds.find((id) => rows.some((r) => r.point.id === id))
    if (today) return today
    const open = rows.find((r) => r.point.tier !== 'none' && r.phase !== 'review')
    return (open ?? rows[0]).point.id
  }, [pointId, planSettled, rows, todayIds])

  // 没带 ?point= 进来时，第一次推算出的考点写进地址固定下来：
  // 作答后计划、阶段会重取，不固定的话默认考点会跟着变，学生被换到别的考点（例如刚被暂停的考点从计划里消失）
  useEffect(() => {
    if (!pointId && selected) setQuery({ point: selected }, { replace: true })
  }, [pointId, selected])

  if (points.error || fc.error) {
    const err = points.error ?? fc.error
    return (
      <ErrorState
        className="flex-1"
        error={err}
        onRetry={() => {
          void points.reload()
          void fc.reload()
        }}
      />
    )
  }
  if (!points.data || !fc.data) return <Loading className="flex-1" />
  if (rows.length === 0) {
    return (
      <Empty
        className="flex-1"
        title="还没有考点"
        action={<Button onPress={() => navigate(link.sources(course.id))}>去看资料</Button>}
      />
    )
  }

  const total = course.examInfo.totalScore || 100
  const f = fc.data.forecast
  const materials = usesMaterialBasis(course)
  const PracticePointList = materials ? MaterialPointList : PointList
  const exerciseIds = (rows.find((r) => r.point.id === selected)?.point.questions ?? []).filter(isExercise).map((q) => q.id)
  const pctOf = (v: number) => Math.max(0, Math.min(100, (v / total) * 100))
  const visible = (id: string) =>
    id === 'today' ? rows.filter((r) => todayIds.includes(r.point.id)) : id === 'open' ? rows.filter((r) => r.phase !== 'review') : rows

  const side = (onPicked?: () => void) => (
    <>
      {materials ? <p className="px-2 pt-1 text-sm text-muted-foreground">{masteryCopy(fc.data!.points)}</p> : <div className="px-2 pt-1">
        <div className="text-xs text-muted-foreground">照现在的进度，考试大约</div>
        <div className="mb-2 flex items-baseline gap-1">
          <b className="text-2xl font-semibold tabular-nums">{roundScore(f.expected)}</b>
          <span className="text-sm">分</span>
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">及格 {passLine(total)}</span>
        </div>
        <PredictedScore low={pctOf(f.low)} high={pctOf(f.high)} pass={60} />
      </div>}
      <Tabs selectedKey={filter} onSelectionChange={(k) => setFilter(String(k))} className="min-h-0 flex-1">
        <TabsList aria-label="筛选考点" className="w-full shrink-0">
          {FILTERS.map((t) => (
            <TabsTrigger key={t.id} id={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {FILTERS.map((t) => {
          const list = visible(t.id)
          return (
            <TabsContent key={t.id} id={t.id} className="min-h-0 overflow-auto pt-1">
              {t.id === 'today' && !planSettled ? (
                <Loading className="py-8" />
              ) : t.id === 'today' && plan.error ? (
                <ErrorState error={plan.error} onRetry={plan.reload} className="py-8" />
              ) : list.length === 0 ? (
                <Empty title={t.id === 'today' ? '今天没有安排这门课' : '都过了'} className="py-10" />
              ) : (
                <PracticePointList
                  rows={list}
                  selected={selected}
                  onSelect={(id) => {
                    setQuery({ point: id, mode: null, family: null })
                    onPicked?.()
                  }}
                />
              )}
            </TabsContent>
          )
        })}
      </Tabs>
    </>
  )

  const tools = (
    <Button size="sm" variant="secondary" className="min-[1440px]:hidden" onPress={() => setListOpen(true)}>
      <ListUl className="size-3.5" />
      全部考点
    </Button>
  )
  const changed = () => {
    void fc.reload()
    void mem.reload()
    void plan.reload()
  }
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_360px] gap-4 min-[1440px]:grid-cols-[264px_minmax(0,1fr)_400px]">
      {/* 左：考点（窄屏收进抽屉） */}
      <Card className="hidden min-h-0 gap-3 p-3 min-[1440px]:flex">{side()}</Card>
      <Sheet isOpen={listOpen} onOpenChange={setListOpen} side="left" showCloseButton={false} className="data-[side=left]:w-[min(320px,88vw)]">
        <SheetClose size="icon-sm" variant="ghost" className="absolute top-3 right-3" aria-label="关闭">
          <Xmark />
        </SheetClose>
        <SheetHeader>
          <SheetTitle className="text-base">全部考点</SheetTitle>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-3 pb-3">{side(() => setListOpen(false))}</div>
      </Sheet>

      {/* 只有资料的课用简化的练习栏；有往年卷的课即使考点下挂了资料习题，也用完整的（试一题 / 讲解 / 练习 / 复习） */}
      {selected && materials ? (
        <MaterialPractice key={selected} course={course} pointId={selected} syllabus={syl.error ? null : syl.data}
          exerciseIds={exerciseIds} tools={tools} onChanged={changed} />
      ) : selected ? (
        <PointPane
          key={selected}
          course={course}
          pointId={selected}
          mode={mode}
          hits={hits.get(selected)}
          exerciseIds={exerciseIds}
          forecast={f}
          syllabus={syl.error ? null : syl.data}
          tools={tools}
          onChanged={changed}
        />
      ) : (
        <Card className="col-span-2 min-h-0">
          <Loading />
        </Card>
      )}
    </div>
  )
}
