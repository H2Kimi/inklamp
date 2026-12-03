/**
 * 计划：今天跨课程的任务（GET /api/plan），能调「今天能学几小时 / 几点开始 / 几点睡」；放弃清单；各门课照现在的进度考试大约几分；
 * 底下折叠的「到考试前每天的安排」（GET /api/plan/outlook，预估：假设照计划做完往后推）。
 * 0 基础的课按课程表排：「上课」写「第 n 课 · 课名」；同一考点当天第二次起的练习写「隔一会儿再练一遍」。
 * 时间写「分钟」，分数写「分」。多门课时每一项下面写课程名（不用颜色区分课程）。
 */
import { ChevronDown } from '@gravity-ui/icons'
import { Time } from '@internationalized/date'
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { DateInput, DateSegment, TimeField } from 'react-aria-components'
import {
  type Course, type DroppedView, type ForecastPayload, type PlanItemLessonFields, type PlanItemView, type SyllabusBrief, getForecast, getPlan,
  getSyllabusBriefs, lessonForPoint,
} from '../api'
import { useApi } from '../api/hooks'
import { type OutlookDay, getPlanOutlook } from '../api/plan'
import { reloadCourses, useCourses } from '../api/store'
import { ACTION, REPEAT_HINT, REPEAT_LABEL, lessonActionLabel, planItemHref, repeatFlags } from '../components/course/labels'
import { masteryCopy, usesMaterialBasis } from '../components/course/progress'
import { examWhen } from '../components/afterexam/rate'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Collapsible, CollapsibleContent } from '../components/ui/collapsible'
import { InputGroup } from '../components/ui/input-group'
import { Label } from '../components/ui/label'
import { NumberField } from '../components/ui/number-field'
import { Separator } from '../components/ui/separator'
import { Spinner } from '../components/ui/spinner'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { PageHeader, PredictedScore } from '../components/ui/widgets'
import { daysUntil, formatDayWithWeek } from '../lib/date'
import { DEFAULT_START, readBedtime, readBudgetMin, readStartTime, writeBedtime, writeBudgetMin, writeStartTime } from '../lib/planPrefs'
import { link, navigate } from '../lib/router'

/** 及格线 = 卷面总分 × 0.6（和后端排程一致） */
const PASS_RATIO = 0.6

const pad = (n: number) => String(n).padStart(2, '0')
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function toTime(s: string | null): Time | null {
  if (!s) return null
  const [h, m] = s.split(':').map(Number)
  return new Time(h, m)
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

const fmt1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1)
/** 「2 小时 10 分钟」「45 分钟」 */
function duration(min: number): string {
  const h = Math.floor(min / 60)
  const m = min % 60
  return h ? (m ? `${h} 小时 ${m} 分钟` : `${h} 小时`) : `${m} 分钟`
}
/** 放弃清单默认显示几条 */
const DROPPED_SHOWN = 6

/* ============================== 页面 ============================== */

export default function Plan() {
  const { courses, error } = useCourses()

  if (!courses) return error ? <ErrorState error={error} onRetry={() => void reloadCourses()} /> : <Loading />
  if (courses.length === 0)
    return (
      <Shell>
        <Empty title="还没有课程" action={<Button onPress={() => navigate(link.newCourse())}>新建课程</Button>} />
      </Shell>
    )
  const analyzed = courses.filter((c) => c.counts.points > 0)
  if (analyzed.length === 0)
    return (
      <Shell>
        <Empty title="还没有分析好的课程" action={<Button onPress={() => navigate(link.sources(courses[0].id))}>去上传资料</Button>} />
      </Shell>
    )
  return <PlanBody courses={courses} analyzed={analyzed} />
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title="计划" sub={formatDayWithWeek()} />
      {children}
    </div>
  )
}

/** 「几点开始」「几点睡」 */
function Clock({ label, value, onChange }: { label: string; value: string | null; onChange: (v: string | null) => void }) {
  return (
    <TimeField
      aria-label={label}
      hourCycle={24}
      granularity="minute"
      value={toTime(value)}
      onChange={(t) => onChange(t ? `${pad(t.hour)}:${pad(t.minute)}` : null)}
      className="flex items-center gap-1.5"
    >
      <Label className="text-sm font-normal whitespace-nowrap text-muted-foreground">{label}</Label>
      <InputGroup className="w-[78px] justify-center focus-within:border-ring">
        <DateInput className="flex items-baseline text-sm tabular-nums">
          {(segment) => <DateSegment segment={segment} className="rounded-sm px-px outline-none data-placeholder:text-muted-foreground focus:bg-primary focus:text-primary-foreground" />}
        </DateInput>
      </InputGroup>
    </TimeField>
  )
}

function PlanBody({ courses, analyzed }: { courses: Course[]; analyzed: Course[] }) {
  const [budgetMin, setBudgetMin] = useState(readBudgetMin)
  const [bedtime, setBedtime] = useState<string | null>(readBedtime)
  const [startTime, setStartTime] = useState<string | null>(readStartTime)
  const query = useMemo(() => ({ budgetMin, ...(bedtime ? { bedtime } : {}), ...(startTime ? { startTime } : {}) }), [budgetMin, bedtime, startTime])
  const appliedKey = useDebounced(JSON.stringify(query), 350)

  const plan = useApi((s) => getPlan(query, s), [])
  // 改了时间：保留现有任务直到新计划回来（不闪加载中）
  const fetchedKey = useRef(appliedKey)
  const { reload } = plan
  useEffect(() => {
    if (fetchedKey.current === appliedKey) return
    fetchedKey.current = appliedKey
    void reload()
  }, [appliedKey, reload])

  // 「上课」的计划项：后端没带 lessonId 时从课程表推是哪一节；没上完的课写「接着上课」
  const lessonCourses = useMemo(() => {
    const ids = (plan.data?.items ?? [])
      .filter((x) => ACTION[x.action]?.to === 'lesson')
      .map((x) => x.courseId)
    return [...new Set(ids)].sort().join(',')
  }, [plan.data])
  const syl = useApi((s) => getSyllabusBriefs(lessonCourses.split(','), s), [lessonCourses], { enabled: !!lessonCourses })

  const idsKey = analyzed.map((c) => c.id).join(',')
  const forecasts = useApi((s) => Promise.all(analyzed.map((c) => getForecast(c.id, s))), [idsKey])
  const flags = useMemo(() => repeatFlags(plan.data?.items ?? []), [plan.data])
  const showCourse = analyzed.length > 1
  const materialCourses = new Set(analyzed.filter(usesMaterialBasis).map((c) => c.id))

  return (
    <Shell>
      <div className="grid xl:grid-cols-[minmax(0,1fr)_340px] min-[1000px]:grid-cols-[minmax(0,1fr)_300px] items-start gap-5">
        <div className="flex min-w-0 flex-col gap-5">
          <Card>
            <CardHeader className="gap-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <CardTitle className="text-base">今天的任务</CardTitle>
                {plan.data && plan.data.items.length > 0 && <Totals items={plan.data.items} showGain={!plan.data.items.some((it) => materialCourses.has(it.courseId))} />}
              </div>
              {plan.data && showCourse && <Tradeoff items={plan.data.items} horizons={plan.data.horizons} courses={analyzed} />}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <div className="flex items-center gap-1.5">
                  <NumberField
                    label="今天能学"
                    value={budgetMin / 60}
                    minValue={0}
                    maxValue={12}
                    step={0.5}
                    onChange={(v) => {
                      if (!Number.isFinite(v)) return
                      const min = Math.round(v * 60)
                      setBudgetMin(min)
                      writeBudgetMin(min)
                    }}
                    className="flex-row items-center gap-1.5 [&>label]:font-normal [&>label]:whitespace-nowrap [&>label]:text-muted-foreground [&>[role=group]]:w-28"
                  />
                  <span className="text-sm text-muted-foreground">小时</span>
                </div>
                <Clock
                  label="几点开始"
                  value={startTime ?? DEFAULT_START}
                  onChange={(v) => {
                    setStartTime(v)
                    writeStartTime(v)
                  }}
                />
                <Clock
                  label="几点睡"
                  value={bedtime}
                  onChange={(v) => {
                    setBedtime(v)
                    writeBedtime(v)
                  }}
                />
              </div>
            </CardHeader>
            <CardContent className="gap-0 pt-1">
              {plan.error ? (
                <ErrorState error={plan.error} onRetry={() => void plan.reload()} className="py-10!" />
              ) : !plan.data ? (
                <Loading className="py-10!" />
              ) : plan.data.items.length === 0 ? (
                <Empty title="今天没有安排" className="py-10!" />
              ) : (
                <div className={`transition-opacity ${plan.loading ? 'opacity-60' : ''}`} aria-busy={plan.loading}>
                  {plan.data.items.map((it, i) => (
                    <TaskRow
                      key={`${it.courseId}:${it.pointId}:${it.start}:${i}`}
                      item={it}
                      again={flags[i]}
                      syllabus={syl.data?.[it.courseId] ?? undefined}
                      showCourse={showCourse}
                      showGain={!materialCourses.has(it.courseId)}
                    />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <OutlookCard query={appliedKey} showCourse={showCourse} />
        </div>

        <div className="flex flex-col gap-5">
          <ExamCard courses={courses} forecasts={forecasts.data} error={forecasts.error} onRetry={() => void forecasts.reload()} />
          {plan.data && plan.data.dropped.length > 0 && <DroppedCard dropped={plan.data.dropped} showCourse={showCourse} materialCourses={materialCourses} />}
        </div>
      </div>
    </Shell>
  )
}

/**
 * 多门课抢时间时，一句话说清今天怎么分。排程规则：3 天内要考的课排在前面，
 * 其余按同样时间能多拿的分排。只在有课进了 3 天内、而且今天确实排了它时才说，别的情况不说。
 */
function Tradeoff({ items, horizons, courses }: { items: PlanItemView[]; horizons: Record<string, string>; courses: Course[] }) {
  const minutes = new Map<string, number>()
  for (const it of items) minutes.set(it.courseId, (minutes.get(it.courseId) ?? 0) + it.minutes)
  const open = courses.filter((c) => c.examAt && horizons[c.id] && horizons[c.id] !== 'over')
  const days = (c: Course) => daysUntil(c.examAt) ?? 0
  const first = open.filter((c) => horizons[c.id] === 'short' && minutes.get(c.id)).sort((a, b) => days(a) - days(b))
  const rest = open.filter((c) => horizons[c.id] !== 'short')
  if (!first.length || !rest.length) return null
  const when = (c: Course) => (days(c) <= 0 ? '今天考' : days(c) === 1 ? '明天考' : ` ${days(c)} 天后考`)
  const some = rest.filter((c) => minutes.get(c.id)).map((c) => `${c.name}排 ${duration(minutes.get(c.id)!)}`)
  const none = rest.filter((c) => !minutes.get(c.id)).map((c) => c.name)
  const after = [...some, ...(none.length ? [`${none.join('、')}今天不排`] : [])].join('，')
  return (
    <p className="text-sm text-muted-foreground">
      {first.map((c) => `${c.name}${when(c)}`).join('、')}，先排；{after}。
    </p>
  )
}

function Totals({ items, showGain }: { items: PlanItemView[]; showGain: boolean }) {
  const minutes = items.reduce((a, x) => a + x.minutes, 0)
  const gain = items.reduce((a, x) => a + x.gain, 0)
  return (
    <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
      一共 {duration(minutes)}{showGain && `，做完考试大约多拿 ${fmt1(gain)} 分`}
    </span>
  )
}

function TaskRow({
  item,
  again,
  syllabus,
  showCourse,
  showGain,
}: {
  item: PlanItemView & PlanItemLessonFields
  again: boolean
  syllabus?: SyllabusBrief
  showCourse: boolean
  showGain: boolean
}) {
  const a = ACTION[item.action] ?? { label: item.action, to: 'learn' }
  const lesson = a.to === 'lesson' && !item.lessonId ? lessonForPoint(syllabus, item.pointId) : undefined
  const href = planItemHref(item, lesson?.id)
  const no = item.lessonNo ?? lesson?.no
  const title = a.to === 'lesson' && no ? `第 ${no} 课 · ${item.lessonTitle ?? lesson?.title ?? item.pointName}` : item.pointName
  return (
    <div className="group -mx-2 flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-muted/60">
      <span className="w-11 flex-none text-sm text-muted-foreground tabular-nums">{item.start}</span>
      <a href={href} className="min-w-0 flex-1 outline-none focus-visible:underline">
        <span className="block truncate" title={title}>
          {title}
        </span>
        {showCourse && <span className="block truncate text-xs text-muted-foreground">{item.courseName}</span>}
      </a>
      <span className="text-xs whitespace-nowrap text-muted-foreground" title={again ? REPEAT_HINT : undefined}>
        {again ? REPEAT_LABEL : a.to === 'lesson' ? lessonActionLabel(a.label, syllabus?.lessons.find((l) => l.id === (item.lessonId ?? lesson?.id))?.status) : item.action === 'review' || item.action === 'practice' ? '复测' : a.label}
      </span>
      <span className="w-16 flex-none text-right text-sm text-muted-foreground tabular-nums">{item.minutes} 分钟</span>
      <span className="w-16 flex-none text-right text-sm tabular-nums">{showGain && `+${fmt1(item.gain)} 分`}</span>
      <div className="w-[60px] flex-none text-right">
        <Button size="sm" variant="secondary" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onPress={() => navigate(href)}>
          开始
        </Button>
      </div>
    </div>
  )
}

/* ============================== 到考试前每天的安排 ============================== */

function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return `${m}月${d}日 ${WEEK[dt.getDay()]}`
}

function OutlookRow({ day, showCourse }: { day: OutlookDay; showCourse: boolean }) {
  const parts = day.courses.flatMap((c) => {
    const bits: string[] = []
    if (c.lessonNos.length) bits.push(`上第 ${c.lessonNos.join('、')} 课`)
    if (c.pretests) bits.push(`先试 ${c.pretests} 题`)
    const taught = c.newPoints - (c.pretests ?? 0)
    if (taught) bits.push(`学 ${taught} 个考点`)
    if (c.retrievals) bits.push(`复测 ${c.retrievals} 次`)
    if (!bits.length) return []
    return [showCourse ? `${c.courseName}：${bits.join('，')}` : bits.join('，')]
  })
  return (
    <div className="flex items-baseline gap-3 py-1.5 text-sm">
      <span className="w-[92px] flex-none text-muted-foreground tabular-nums">{dayLabel(day.date)}</span>
      <span className="min-w-0 flex-1">{parts.length ? parts.join('；') : <span className="text-muted-foreground">没有安排</span>}</span>
      {day.minutes > 0 && <span className="flex-none text-muted-foreground tabular-nums">{duration(day.minutes)}</span>}
    </div>
  )
}

/** 折叠的「到考试前每天的安排」：展开时才取 */
function OutlookCard({ query, showCourse }: { query: string; showCourse: boolean }) {
  const [open, setOpen] = useState(false)
  const outlook = useApi((s) => getPlanOutlook(JSON.parse(query), s), [query], { enabled: open })
  const days = outlook.data ?? []
  const lessonsLeft = days.reduce((n, d) => n + d.courses.reduce((a, c) => a + c.lessonIds.length, 0), 0)
  const lastLessonDay = [...days].reverse().find((d) => d.courses.some((c) => c.lessonIds.length))
  return (
    <Card>
      <Collapsible className="px-(--card-spacing)" isExpanded={open} onExpandedChange={setOpen}>
        <h2>
          <Button slot="trigger" variant="ghost" className="-mx-2 w-[calc(100%+16px)] justify-start px-2">
            <span className="text-base font-medium">到考试前每天的安排</span>
            <ChevronDown className={`ml-auto size-4 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
          </Button>
        </h2>
        <CollapsibleContent className="pt-2">
          {outlook.error ? (
            <ErrorState error={outlook.error} onRetry={() => void outlook.reload()} className="py-6!" />
          ) : !outlook.data ? (
            <div className="flex justify-center py-6">
              <Spinner className="text-muted-foreground" />
            </div>
          ) : (
            <>
              <p className="pb-2 text-sm text-muted-foreground">
                按每天能学的时间、照计划做完往后推{lastLessonDay ? `：还要上 ${lessonsLeft} 节课，大约 ${dayLabel(lastLessonDay.date)}上完，之后做题复习` : ''}。进度变了，路线会重排。
              </p>
              {days.map((d) => (
                <OutlookRow key={d.date} day={d} showCourse={showCourse} />
              ))}
            </>
          )}
        </CollapsibleContent>
      </Collapsible>
    </Card>
  )
}

/* ============================== 右栏 ============================== */

function ExamCard({
  courses,
  forecasts,
  error,
  onRetry,
}: {
  courses: Course[]
  forecasts: ForecastPayload[] | undefined
  error: unknown
  onRetry: () => void
}) {
  const byId = new Map((forecasts ?? []).map((f) => [f.forecast.courseId, f]))
  // 转了补考的课按补考写（日期还不知道时不写天数），和首页、页头一致（M2-H）
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">考试</CardTitle>
      </CardHeader>
      <CardContent className="gap-0">
        {error ? (
          <ErrorState error={error} onRetry={onRetry} className="py-6!" />
        ) : (
          courses.map((c, i) => {
            const when = examWhen(c, c.examAt)
            const days = when.days
            const f = byId.get(c.id)
            const total = c.examInfo.totalScore || 100
            const pass = Math.round(total * PASS_RATIO)
            const pct = (x: number) => Math.max(0, Math.min(100, (x / total) * 100))
            return (
              <Fragment key={c.id}>
                {i > 0 && <Separator className="my-3" />}
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <a href={link.course(c.id)} className="block truncate font-medium hover:underline hover:underline-offset-4" title={c.name}>
                      {c.name}
                    </a>
                    <div className="text-xs text-muted-foreground">{when.line}</div>
                  </div>
                  {days !== null && days >= 0 && (
                    <div className="text-right whitespace-nowrap">
                      {days === 0 ? (
                        <span className="text-sm font-semibold">{when.makeup ? '今天补考' : '今天考'}</span>
                      ) : (
                        <>
                          <span className="mr-0.5 text-xs text-muted-foreground">还有</span>
                          <b className="text-xl leading-none font-semibold tabular-nums">{days}</b>
                          <span className="ml-0.5 text-xs text-muted-foreground">天</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {c.counts.points === 0 ? (
                  <div className="mt-2 text-xs text-muted-foreground">还没分析</div>
                ) : f && usesMaterialBasis(c) ? (
                  <p className="mt-2.5 text-sm text-muted-foreground">{masteryCopy(f.points)}</p>
                ) : f ? (
                  <div className="mt-2.5">
                    <div className="mb-1.5 text-xs text-muted-foreground">
                      照现在的进度，{when.makeup ? '补考' : '考试'}大约 <b className="text-sm font-semibold text-foreground tabular-nums">{Math.round(f.forecast.expected)}</b> 分（及格 {pass} 分）
                    </div>
                    <PredictedScore low={pct(f.forecast.low)} high={pct(f.forecast.high)} pass={pct(pass)} />
                  </div>
                ) : (
                  <div className="mt-2.5 h-[34px] animate-pulse rounded-lg bg-muted/60" aria-hidden />
                )}
              </Fragment>
            )
          })
        )}
      </CardContent>
    </Card>
  )
}

function DroppedCard({ dropped, showCourse, materialCourses }: { dropped: DroppedView[]; showCourse: boolean; materialCourses: Set<string> }) {
  const [all, setAll] = useState(false)
  const loss = dropped.reduce((a, d) => a + d.expectedLoss, 0)
  const sorted = [...dropped].sort((a, b) => b.expectedLoss - a.expectedLoss)
  const shown = all ? sorted : sorted.slice(0, DROPPED_SHOWN)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">时间不够，先放</CardTitle>
        {!dropped.some((d) => materialCourses.has(d.courseId)) && <CardDescription className="tabular-nums">考试大约少 {fmt1(loss)} 分</CardDescription>}
      </CardHeader>
      <CardContent className="gap-0">
        {shown.map((d) => (
          <a
            key={`${d.courseId}:${d.pointId}`}
            href={link.learn(d.courseId, { point: d.pointId })}
            className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/60"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{d.pointName}</span>
              {showCourse && <span className="block truncate text-xs text-muted-foreground">{d.courseName}</span>}
            </span>
            {!materialCourses.has(d.courseId) && <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">少 {fmt1(d.expectedLoss)} 分</span>}
          </a>
        ))}
        {sorted.length > DROPPED_SHOWN && (
          <Button size="sm" variant="ghost" className="mt-1 -ml-3 self-start" onPress={() => setAll((v) => !v)}>
            {all ? '收起' : `其余 ${sorted.length - DROPPED_SHOWN} 个`}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
