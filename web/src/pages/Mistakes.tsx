/**
 * 错题本（跨课程）：左边列表按 全部 / 待复测 / 顽固点 / 已纠正 过滤，中间是详情和复测，右边是挂在当前这道题上的 AI 助教
 * （components/tutor，换题时对话跟着换）。详情和助教各占一半宽，助教里的长公式不至于被挤掉。
 * 外壳给的是整页高度（main 是 flex 列、不滚动）。
 * ?course= 只看一门课，?q= 选中某道题，?qc= 是那道题所在的课程。
 * 题目 id 按题干算哈希，同一套卷在两门课里 id 相同（例如导入同学的课程包），所以选题要连课程一起记。
 */
import { ArrowRotateRight } from '@gravity-ui/icons'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Label } from '../components/ui/label'
import { Select, SelectContent, SelectItem, SelectList, SelectTrigger, SelectValue } from '../components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs'
import { useMemo, useState } from 'react'
import { useApi } from '../api/hooks'
import { type MistakeItem, listMistakes, listVariantFamilies } from '../api/index'
import { useModelStatus } from '../api/modelStore'
import { useCourses } from '../api/store'
import { CAUSE_LABEL, whenText } from '../components/learn/labels'
import { MistakeDetail } from '../components/learn/MistakeDetail'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { mistakeSource } from '../components/tutor/source'
import { TutorPane } from '../components/tutor/TutorPane'
import { PageHeader } from '../components/ui/widgets'
import { link, navigate, setQuery } from '../lib/router'

type Filter = 'all' | 'due' | 'stuck' | 'fixed'
const FILTERS: { id: Filter; label: string; pick: (m: MistakeItem) => boolean }[] = [
  { id: 'all', label: '全部', pick: () => true },
  { id: 'due', label: '待复测', pick: (m) => m.status !== 'fixed' },
  { id: 'stuck', label: '顽固点', pick: (m) => m.status === 'stuck' },
  { id: 'fixed', label: '已纠正', pick: (m) => m.status === 'fixed' },
]
const EMPTY_TEXT: Record<Filter, string> = { all: '还没有错题', due: '没有要复测的', stuck: '没有顽固点', fixed: '还没有纠正过的' }

/** 作答记录的对错（从早到晚）：对是实心点，错是空心圈（红色只给出错提示，审查 11-2） */
function Tries({ m }: { m: MistakeItem }) {
  const list = [...m.attempts].reverse().slice(-8)
  return (
    <span className="inline-flex flex-none items-center gap-0.5" aria-label={`作答 ${m.attempts.length} 次，错 ${m.wrongCount} 次`}>
      {list.map((a, i) => (
        <i key={i} className={`size-1.5 rounded-full ${a.correct ? 'bg-foreground' : 'shadow-[inset_0_0_0_1px_var(--muted-foreground)]'}`} />
      ))}
    </span>
  )
}

const keyOf = (m: MistakeItem) => `${m.courseId}|${m.questionId}`

/**
 * showCourse：错题来自不止一门课时才写课程名，而且放在标签后面、给够最小宽度（1280 宽时不再被挤成半个字）。
 */
function MistakeList({ items, selected, showCourse, onSelect }: { items: MistakeItem[]; selected?: string; showCourse: boolean; onSelect: (k: string) => void }) {
  return (
    <SelectList
      aria-label="错题"
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={selected ? [selected] : []}
      onSelectionChange={(k) => {
        const id = [...(k as Set<string>)][0]
        if (id) onSelect(String(id))
      }}
      className="p-0"
    >
      {items.map((m) => (
        <SelectItem
          key={keyOf(m)}
          id={keyOf(m)}
          textValue={m.pointName}
          layout="stacked"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium" title={m.pointName}>
              {m.pointName}
            </span>
            <Tries m={m} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
            <span className="flex-none">{[m.variant ? '换数字' : m.questionId.startsWith('lesson:') ? '课堂题' : '往年题', m.lastCause ? CAUSE_LABEL[m.lastCause] : null].filter(Boolean).join(' · ')}</span>
            {showCourse && (
              <span className="min-w-[3.5em] truncate" title={m.courseName}>
                · {m.courseName}
              </span>
            )}
            <span className="ml-auto flex-none pl-1 tabular-nums">{whenText(m.lastAt)}</span>
          </div>
        </SelectItem>
      ))}
    </SelectList>
  )
}

export default function Mistakes({ courseId, questionId, questionCourseId }: { courseId?: string; questionId?: string; questionCourseId?: string }) {
  const { courses } = useCourses()
  const { data, error, reload } = useApi((s) => listMistakes({ courseId }, s), [courseId])
  const fam = useApi((s) => listVariantFamilies(s), [])
  const ai = useModelStatus()
  const [filter, setFilter] = useState<Filter>('all')
  // 复测：哪道题、第几次（换题或再测时重置作答区）、这次是否已记下
  const [retest, setRetest] = useState<{ key: string; n: number; done: boolean } | null>(null)

  const familyLabel = (f: string) => fam.data?.find((x) => x.id === f)?.label
  const items = useMemo(() => data?.items ?? [], [data])
  const pick = FILTERS.find((f) => f.id === filter)!.pick
  const visible = items.filter(pick)

  // 选中：?q= 指定的（不受过滤影响，复测后改成已纠正也留在详情里），否则当前列表第一道
  const qCourse = questionCourseId ?? courseId
  const current =
    (questionId ? items.find((m) => m.questionId === questionId && (!qCourse || m.courseId === qCourse)) : undefined) ?? visible[0]
  const currentKey = current ? keyOf(current) : undefined
  const due = items.filter((m) => m.status !== 'fixed')
  const manyCourses = new Set(items.map((m) => m.courseId)).size > 1

  const select = (k: string) => {
    const m = items.find((x) => keyOf(x) === k)
    if (!m) return
    setRetest(null)
    setQuery({ q: m.questionId, qc: m.courseId })
  }
  const startRetest = (m: MistakeItem) => {
    setRetest((r) => ({ key: keyOf(m), n: (r?.n ?? 0) + 1, done: false }))
    // 复测的题写进地址：记下后它可能变成已纠正、不在当前筛选里，详情也要留在这道题上
    if (m.questionId !== questionId || m.courseId !== qCourse) setQuery({ q: m.questionId, qc: m.courseId })
  }
  const nextDue = current ? due.find((m) => keyOf(m) !== keyOf(current)) : due[0]

  const counts = data?.counts
  const total = counts ? counts.pending + counts.stuck + counts.fixed : 0
  const courseList = courses ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="错题本"
        sub={
          counts && total > 0 ? (
            <span className="text-sm tabular-nums">
              共 {total} 道 · 待复测 {counts.pending + counts.stuck} · 顽固点 {counts.stuck} · 已纠正 {counts.fixed}
            </span>
          ) : undefined
        }
      >
        {courseList.length > 1 && (
          <Select
            aria-label="课程"
            className="w-[220px]"
            value={courseId ?? 'all'}
            onChange={(v) => {
              setRetest(null)
              setQuery({ course: v && v !== 'all' ? String(v) : null, q: null, qc: null })
            }}
          >
            <Label className="sr-only">课程</Label>
            <SelectTrigger><SelectValue className="min-w-0 truncate" /></SelectTrigger>
            <SelectContent>
              <SelectItem id="all" textValue="全部课程">全部课程</SelectItem>
              {courseList.map((c) => (
                <SelectItem key={c.id} id={c.id} textValue={c.name}>
                  <span className="min-w-0 truncate">{c.name}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {due.length > 0 && (
          <Button onPress={() => startRetest(current && current.status !== 'fixed' ? current : due[0])}>
            <ArrowRotateRight className="size-4" />
            复测没纠正的 {due.length} 道
          </Button>
        )}
      </PageHeader>

      {error ? (
        <ErrorState error={error} onRetry={reload} className="flex-1" />
      ) : !data ? (
        <Loading className="flex-1" />
      ) : items.length === 0 ? (
        <Empty
          className="flex-1"
          title={courseId ? '这门课还没有错题' : '还没有错题'}
          action={
            <Button variant="secondary" onPress={() => navigate(courseId ? link.learn(courseId) : link.plan())}>
              去做题
            </Button>
          }
        />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[252px_minmax(0,1fr)_minmax(0,1fr)] gap-4 min-[1440px]:grid-cols-[264px_minmax(0,1fr)_minmax(0,1fr)]">
          {/* 左：错题列表 */}
          <Card className="min-h-0 gap-3 p-3">
            <Tabs selectedKey={filter} onSelectionChange={(k) => setFilter(String(k) as Filter)} className="min-h-0 flex-1">
              <TabsList aria-label="筛选错题" className="w-full shrink-0">
                {FILTERS.map((f) => (
                  <TabsTrigger key={f.id} id={f.id} className="px-1.5">
                    {f.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {FILTERS.map((f) => {
                const list = items.filter(f.pick)
                return (
                  <TabsContent key={f.id} id={f.id} className="min-h-0 overflow-auto pt-2">
                    {list.length === 0 ? <Empty title={EMPTY_TEXT[f.id]} className="py-10" /> : <MistakeList items={list} selected={currentKey} showCourse={manyCourses} onSelect={select} />}
                  </TabsContent>
                )
              })}
            </Tabs>
          </Card>

          {/* 中：详情 */}
          {current ? (
            <MistakeDetail
              key={currentKey}
              item={current}
              familyLabel={familyLabel}
              retest={retest && retest.key === currentKey ? retest.n : null}
              retestDone={!!retest && retest.key === currentKey && retest.done}
              onRetest={() => startRetest(current)}
              onRecorded={() => {
                setRetest((r) => (r ? { ...r, done: true } : r))
                void reload()
              }}
              onNext={nextDue ? () => startRetest(nextDue) : undefined}
            />
          ) : (
            <Card className="min-h-0">
              <Empty title={EMPTY_TEXT[filter]} />
            </Card>
          )}

          {/* 右：AI 助教，挂在当前这道题上 */}
          {current ? (
            <TutorPane
              key={`tutor:${currentKey}`}
              courseId={current.courseId}
              questionId={current.questionId}
              source={mistakeSource(current, familyLabel)}
              keyMissing={ai.ready === false}
            />
          ) : (
            <div aria-hidden />
          )}
        </div>
      )}
    </div>
  )
}
