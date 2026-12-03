/**
 * 首页「今天」：最上面只有一个「下一步」，通常是今天计划的第一项，
 * 下面是今天的任务（/api/plan，按课程分组，每门课列前几项），右边每门课的考试倒计时和「照现在的进度，考试大约 xx 分」。
 * 「下一步」也可以是模拟卷（M2-E）：有做到一半的接着做；离考试 7 天以内做一套（GET /api/mock/next）。
 * 没有课程时显示三步引导（审查 1-2）：① 接上 AI ② 把往年卷拖进来 ③ 按复习路线上课、做题，当前这一步高亮；
 * 第 1 步里直接放接 AI 的卡片（粘贴 Key 就行）。有课程但还没接上 AI 时，顶上单独一张「先接上 AI」。
 * 0 基础的课按课程表排：「上课」项自带 lessonId，写「第 n 课 · 课名」；其余课的「上课」按课程表找对应的课（课程列表的 currentLesson、
 * GET /api/courses/:id/syllabus）。同一考点当天第二次起的练习写「隔一会儿再练一遍」。时间写「分钟」，分数写「分」。
 * 考完了还没记的课在「考试」卡片里写「考完了？花 2 分钟记一下考了什么」；转了补考的课写「补考 · 日期」（M2-H）。
 * 示例课（M2-F）只是试用：有自己的课以后，「下一步」不推示例课、今天的任务里示例课排最后，考试卡片里写一句可以删掉；
 * 示例课没导入（或删了）时「考试」卡片顶上有个小按钮「看示例课」。
 */
import { ArrowRight, Check, ChevronDown, Plus } from '@gravity-ui/icons'
import { Fragment, type ReactNode, useMemo, useState } from 'react'
import {
  type Course, type DayPlanView, type PlanItemLessonFields, type PlanItemView, type SyllabusBrief, getForecast, getPlan, getSyllabusBriefs,
  lessonForPoint, listMistakes,
} from '../api'
import { useApi } from '../api/hooks'
import { useAfterExamBrief } from '../api/afterexam'
import { RecallPrompt } from '../components/afterexam/HomeRecall'
import { examWhen } from '../components/afterexam/rate'
import { providerName, useModelStatus } from '../api/modelStore'
import { useCourses } from '../api/store'
import { ACTION, REPEAT_HINT, REPEAT_LABEL, lessonActionLabel, planItemHref, repeatFlags } from '../components/course/labels'
import { masteryCopy, usesMaterialBasis } from '../components/course/progress'
import { getMockNext } from '../api/mock'
import { mockNextStep } from '../components/mock/next'
import KeyCard from '../components/settings/KeyCard'
import { DeleteCourse } from '../components/course/DeleteCourse'
import { SampleEntry, SampleLink } from '../components/sample/SampleEntry'
import { isSampleCourse } from '../api/sample'
import { PublicEntry } from '../components/public-courses/PublicCourses'
import { useSheetStep } from '../components/sheets/nextStep'
import { planQuery } from '../lib/planPrefs'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { PageHeader, PredictedScore } from '../components/ui/widgets'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from '../components/ui/card'
import { Separator } from '../components/ui/separator'
import { Skeleton } from '../components/ui/skeleton'
import { formatDayWithWeek } from '../lib/date'
import { link, navigate } from '../lib/router'
import { ExamEveCard } from '../components/home/ExamEve'
import { useExamStages } from '../components/home/useExamStages'
import { dayKey } from '../../../packages/core/src/learner/clock.ts'

const PACK_HREF = `${link.newCourse()}?from=pack`
/** 每门课在首页最多列几项，其余去计划页看 */
const PER_COURSE = 4
const PASS_RATIO = 0.6

type Briefs = Record<string, SyllabusBrief | null> | undefined
type Item = PlanItemView & PlanItemLessonFields

/** 示例课的 id；只有示例课（还没建自己的课）时为空，示例课照常排 */
function sampleIdsWhenReal(courses: Course[]): Set<string> {
  const sample = courses.filter((c) => isSampleCourse(c))
  return sample.length < courses.length ? new Set(sample.map((c) => c.id)) : new Set()
}

/** 计划项给学生看的样子：名字（上课写「第 n 课 · 课名」）、动作、链接 */
function rowOf(t: Item, syllabus: SyllabusBrief | null | undefined, again: boolean) {
  const a = ACTION[t.action] ?? { label: t.action, to: 'learn' }
  const lesson = a.to === 'lesson' && !t.lessonId ? lessonForPoint(syllabus ?? undefined, t.pointId) : undefined
  const no = t.lessonNo ?? lesson?.no
  const title = a.to === 'lesson' && no ? `第 ${no} 课 · ${t.lessonTitle ?? lesson?.title ?? t.pointName}` : t.pointName
  // 没上完的课写「接着上课」
  const id = t.lessonId ?? lesson?.id
  const resume = a.to === 'lesson' && syllabus?.lessons.find((l) => l.id === id)?.status === 'doing'
  const label = again ? REPEAT_LABEL : a.to === 'lesson' ? lessonActionLabel(a.label, resume ? 'doing' : undefined) : t.action === 'review' || t.action === 'practice' ? '复测' : a.label
  return { href: planItemHref(t, lesson?.id), title, label, again, toLesson: a.to === 'lesson', resume }
}

/* ============================== 下一步 ============================== */

const VERB: Record<string, string> = { teach: '开始上课', prereq: '开始上课', practice: '去做题', review: '去复习', pretest: '去试一题' }

function NextStep({ plan, courses, briefs, mock }: { plan: DayPlanView | undefined; courses: Course[]; briefs: Briefs; mock: ReturnType<typeof mockNextStep> }) {
  // 模拟卷（做到一半的、考前 7 天）优先
  let step: { course: string; title: string; meta: string; verb: string; href: string } | null = mock
  // 首页和今天的时间线共用第一项，考前优先复测时也能直接进入那道题。
  const sample = sampleIdsWhenReal(courses)
  const first = (plan?.items as Item[] | undefined)?.find(t => !sample.has(t.courseId))
  if (!step && first) {
    const r = rowOf(first, briefs?.[first.courseId], false)
    step = { course: first.courseName, title: r.title, meta: `${r.label} · 大约 ${first.minutes} 分钟`, verb: r.resume ? '接着上课' : (VERB[first.action] ?? '开始'), href: r.href }
  }
  // 离考试 3 天以内、今天还没做完自测单：先做一遍自测单（M2-G），盖过 7 天以内的「去出卷」（M2-E）；
  // 但做到一半的模拟卷（「接着做」）不让
  const sheetStep = useSheetStep(courses)
  if (sheetStep && !(mock && mock.verb === '接着做')) step = sheetStep
  if (!plan && !step) return <Skeleton className="h-[106px] rounded-xl" aria-hidden />
  if (!step) return null
  return (
    <Card className="py-5">
      <CardContent className="flex flex-row items-center gap-5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs text-muted-foreground" title={step.course}>
            下一步 · {step.course}
          </div>
          <a href={step.href} className="mt-1 block truncate text-xl font-semibold hover:underline hover:underline-offset-4" title={step.title}>
            {step.title}
          </a>
          <div className="mt-1 text-sm text-muted-foreground">{step.meta}</div>
        </div>
        <Button size="lg" variant="brand" className="flex-none" onPress={() => navigate(step.href)}>
          {step.verb}
          <ArrowRight data-icon="inline-end" />
        </Button>
      </CardContent>
    </Card>
  )
}

/* ============================== 今天的任务 ============================== */

function TaskRow({ t, again, current, syllabus }: { t: Item; again: boolean; current: boolean; syllabus?: SyllabusBrief | null }) {
  const r = rowOf(t, syllabus, again)
  return (
    <div aria-current={current && r.resume && !again ? 'step' : undefined} className="group -mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted aria-[current=step]:bg-brand/[0.06]">
      <span className="w-11 flex-none text-xs text-muted-foreground tabular-nums">{t.start}</span>
      <a href={r.href} className="min-w-0 flex-1 truncate outline-none hover:underline hover:underline-offset-4 focus-visible:underline" title={r.title}>
        {r.title}
      </a>
      <span className="text-xs whitespace-nowrap text-muted-foreground" title={again ? REPEAT_HINT : undefined}>
        {r.label}
      </span>
      <span className="w-16 text-right text-sm text-muted-foreground tabular-nums">{t.minutes} 分钟</span>
      <div className="w-[60px] text-right">
        <Button size="sm" variant="secondary" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onPress={() => navigate(r.href)}>
          开始
        </Button>
      </div>
    </div>
  )
}

function PlanList({ plan, briefs, sample }: { plan: DayPlanView; briefs: Briefs; sample: Set<string> }) {
  const current = plan.items.find(t => !sample.has(t.courseId))
  const groups = useMemo(() => {
    const flags = repeatFlags(plan.items)
    const m = new Map<string, { courseId: string; name: string; items: { t: Item; again: boolean }[] }>()
    plan.items.forEach((t, i) => {
      const g = m.get(t.courseId) ?? { courseId: t.courseId, name: t.courseName, items: [] }
      g.items.push({ t, again: flags[i] })
      m.set(t.courseId, g)
    })
    // 示例课排在自己的课后面
    return [...m.values()].sort((a, b) => Number(sample.has(a.courseId)) - Number(sample.has(b.courseId)))
  }, [plan.items, sample])

  return (
    <>
      {groups.map((g, gi) => {
        const shown = g.items.slice(0, PER_COURSE)
        const more = g.items.length - shown.length
        return (
          <Fragment key={g.courseId}>
            {gi > 0 && <Separator className="my-2" />}
            <div className="flex items-center gap-2 pt-2 pb-1 text-xs text-muted-foreground">
              <a href={link.course(g.courseId)} className="min-w-0 truncate hover:underline hover:underline-offset-4" title={g.name}>
                {g.name}
              </a>
              <span className="flex-none tabular-nums">共 {g.items.reduce((n, x) => n + x.t.minutes, 0)} 分钟</span>
            </div>
            {shown.map(({ t, again }, i) => (
              <TaskRow key={`${t.pointId}:${t.action}:${t.start}:${i}`} t={t} again={again} current={t === current} syllabus={briefs?.[t.courseId]} />
            ))}
            {more > 0 && (
              <a href={link.plan()} className="block py-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline hover:underline-offset-4">
                还有 {more} 项
              </a>
            )}
          </Fragment>
        )
      })}
    </>
  )
}

function TodayCard({ courses, briefs, plan, error, reload }: { courses: Course[]; briefs: Briefs; plan: DayPlanView | undefined; error: unknown; reload: () => void }) {
  const minutes = plan?.items.reduce((n, t) => n + t.minutes, 0) ?? 0
  const unanalyzed = courses.find((c) => c.counts.points === 0)
  const anyAnalyzed = courses.some((c) => c.counts.points > 0)
  const sample = useMemo(() => sampleIdsWhenReal(courses), [courses])

  return (
    <Card>
      <CardHeader>
        <CardTitle>今天的任务</CardTitle>
        {plan && plan.items.length > 0 && (
          <CardAction className="self-center text-sm text-muted-foreground tabular-nums">
            一共 <b className="text-lg font-semibold text-foreground">{minutes}</b> 分钟
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="block flex-1">
        {error ? (
          <ErrorState error={error} onRetry={reload} className="py-10" />
        ) : !plan ? (
          <Loading className="py-10" />
        ) : plan.items.length > 0 ? (
          <PlanList plan={plan} briefs={briefs} sample={sample} />
        ) : !anyAnalyzed && unanalyzed ? (
          <Empty
            title="分析完资料就能排计划"
            className="py-10"
            action={
              <Button variant="secondary" onPress={() => navigate(link.sources(unanalyzed.id))}>
                上传资料
              </Button>
            }
          />
        ) : (
          <Empty title="今天没有要做的" className="py-10" />
        )}
      </CardContent>
      {plan && plan.items.length > 0 && (
        <CardFooter>
          <a href={link.plan()} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            完整计划
            <ArrowRight className="size-3.5" />
          </a>
        </CardFooter>
      )}
    </Card>
  )
}

/* ============================== 考试 ============================== */

/** 「照现在的进度，考试大约 13 分（及格 60）」+ 进度条和及格线 */
function Forecast({ course, featured }: { course: Course; featured: boolean }) {
  const { data, error, reload } = useApi((s) => getForecast(course.id, s), [course.id])
  const total = course.examInfo.totalScore || 100
  const pass = Math.round(total * PASS_RATIO)
  if (error)
    return (
      <button type="button" className="mt-2.5 text-xs text-destructive hover:underline" onClick={() => void reload()}>
        学习进度没取到，点这里重试
      </button>
    )
  if (!data)
    return (
      <div className="mt-2.5" aria-hidden>
        <div className="mb-1.5 h-4" />
        <div className="h-2 rounded-full bg-muted" />
      </div>
    )
  if (usesMaterialBasis(course)) return <p className="mt-2.5 text-sm text-muted-foreground">{masteryCopy(data.points)}</p>
  const { low, high, expected } = data.forecast
  const pct = (x: number) => Math.max(0, Math.min(100, (x / total) * 100))
  return (
    <details name="exam-forecast" open={featured} className="group/forecast mt-2.5">
      <summary className="flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs text-muted-foreground focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <span>照现在的进度，考试大约 <b className="text-base font-semibold text-foreground tabular-nums group-open/forecast:text-brand">{Math.round(expected)}</b> 分（及格 {pass} 分）</span>
        <ChevronDown className="ml-auto size-3.5 shrink-0 group-open/forecast:rotate-180" />
      </summary>
      <div className="mt-2">
        <PredictedScore brand low={pct(low)} estimate={pct(expected)} high={pct(high)} pass={pct(pass)} label={`预计 ${Math.round(expected)} 分，范围 ${low} 到 ${high} 分，及格 ${pass} 分`} />
        <p className="mt-2 text-xs text-muted-foreground">预计范围 {low}–{high} 分</p>
      </div>
    </details>
  )
}

function ExamRow({ c, brief, featured, over }: { c: Course; brief?: SyllabusBrief | null; featured: boolean; over: boolean }) {
  const after = useAfterExamBrief(c.id)
  const when = examWhen(c, c.examAt)
  const days = when.days
  const sample = isSampleCourse(c)
  const [deleting, setDeleting] = useState(false)
  if (over) return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <a className="font-medium hover:underline" href={link.course(c.id)}>{c.name}</a>
        <span className="text-sm text-muted-foreground">已考完</span>
      </div>
      {after?.recall?.status === 'done' || after?.recall?.status === 'skipped'
        ? <a href={link.afterExam(c.id)} className="mt-2 w-fit text-sm underline underline-offset-2">查看考后记录</a>
        : <RecallPrompt courseId={c.id} />}
    </>
  )
  return (
    <>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <a href={link.course(c.id)} className="block truncate font-medium hover:underline hover:underline-offset-4" title={c.name}>
            {c.name}
          </a>
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>{sample && !c.examAt ? '示例课' : when.line}</span>
            {sample && <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setDeleting(true)}>删掉示例课</button>}
          </div>
          {deleting && <DeleteCourse course={c} onClose={() => setDeleting(false)} />}
        </div>
        {days !== null && (
          <div className="flex-none text-right">
            {days > 0 ? (
              <>
                <span className="mr-0.5 text-xs text-muted-foreground">还有</span>
                <b className="text-xl leading-none font-semibold tabular-nums">{days}</b>
                <span className="ml-0.5 text-xs text-muted-foreground">天</span>
              </>
            ) : (
              <span className="text-sm text-muted-foreground">{days === 0 ? '今天考' : '已考完'}</span>
            )}
          </div>
        )}
      </div>
      {c.counts.points > 0 ? (
        <>
          {after?.due ? <RecallPrompt courseId={c.id} /> : <Forecast course={c} featured={featured} />}
          {c.passOnly && (
            <div className="mt-2 flex gap-1.5">
              <Badge variant="secondary">只求及格</Badge>
            </div>
          )}
        </>
      ) : (
        <Button size="sm" variant="secondary" className="mt-2.5" onPress={() => navigate(link.sources(c.id))}>
          {c.activeJobId ? '分析中' : c.counts.sources > 0 ? '分析资料' : '上传资料'}
          <ArrowRight data-icon="inline-end" />
        </Button>
      )}
      {c.counts.points > 0 && (
        <div className="mt-4 flex items-baseline justify-between gap-2 text-xs">
          <span className="text-muted-foreground">复习范围</span>
          <a href={link.points(c.id)} className="hover:underline">{c.counts.points} 个考点{c.counts.papers > 0 && ` · ${c.counts.papers} 套卷`}</a>
        </div>
      )}
      {brief?.exists && (
        <div className="mt-auto pt-4">
          <div className="flex items-baseline border-t pt-4 justify-between gap-2 text-xs text-muted-foreground">
            <span>课程表</span><span className="tabular-nums">已上 {brief.counts.done} / {brief.counts.lessons} 节</span>
          </div>
          {brief.current && (
            <a href={link.lesson(c.id, { l: brief.current.id })} className="mt-2 flex items-center justify-between gap-2 rounded-sm hover:underline focus-visible:underline">
              <span>下一节 · 第 {brief.current.no} 课 {brief.current.title}</span>
              <ArrowRight className="size-4 shrink-0" />
            </a>
          )}
        </div>
      )}
    </>
  )
}

/** 有考试日期的按日期排，没定的放后面；示例课最后 */
const byExam = (a: Course, b: Course) =>
  Number(isSampleCourse(a)) - Number(isSampleCourse(b)) || (a.examAt ? 0 : 1) - (b.examAt ? 0 : 1) || a.examAtEffective.localeCompare(b.examAtEffective)

function ExamCard({ courses, briefs, over, courseCount }: { courses: Course[]; briefs: Briefs; over: Set<string>; courseCount: number }) {
  const list = useMemo(() => [...courses].sort(byExam), [courses])
  const featured = list.find(c => !over.has(c.id) && c.counts.points > 0 && !usesMaterialBasis(c))
  return (
    <Card>
      <CardHeader>
        <CardTitle className="self-center">考试</CardTitle>
        <CardAction className="-my-1 flex items-center">
          <SampleLink courseCount={courseCount} />
          <Button size="sm" variant="ghost" onPress={() => navigate(link.newCourse())}>
            <Plus data-icon="inline-start" />
            新建课程
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex-1 gap-4">
        {list.map((c, i) => (
          <Fragment key={c.id}>
            {i > 0 && <Separator className="my-3" />}
            <section className="flex flex-1 flex-col"><ExamRow c={c} brief={briefs?.[c.id]} featured={featured?.id === c.id} over={over.has(c.id)} /></section>
          </Fragment>
        ))}
      </CardContent>
    </Card>
  )
}

/** 答错两次以上、最近一次还是错的题（不抢「下一步」，用中性色） */
function StuckAlert({ courses }: { courses: Course[] }) {
  const { data } = useApi((s) => listMistakes({ status: 'stuck' }, s), [])
  const ids = new Set(courses.map(c => c.id))
  const items = data?.items.filter(m => ids.has(m.courseId)) ?? []
  if (items.length === 0) return null
  const first = items[0]
  return (
    <Alert>
      <AlertTitle>{items.length === 1 ? `「${first.pointName}」错了 ${first.wrongCount} 次` : `${items.length} 道题反复做错`}</AlertTitle>
      <AlertDescription>
        <a href={link.mistakes({ course: first.courseId, q: first.questionId })}>有空去错题本再做一遍</a>
      </AlertDescription>
    </Alert>
  )
}

/* ============================== 第一次用：三步 ============================== */

type StepState = 'done' | 'current' | 'todo'

function Step({ n, state, title, desc, children }: { n: number; state: StepState; title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex gap-4" aria-current={state === 'current' ? 'step' : undefined}>
      <span
        className={`flex size-7 flex-none items-center justify-center rounded-full text-sm font-semibold tabular-nums ${
          state === 'current' ? 'bg-primary text-primary-foreground' : state === 'done' ? 'bg-secondary text-secondary-foreground' : 'border text-muted-foreground'
        }`}
        aria-hidden
      >
        {state === 'done' ? <Check className="size-3.5" /> : n}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className={`text-[15px] ${state === 'current' ? 'font-semibold' : state === 'todo' ? 'text-muted-foreground' : ''}`}>{title}</div>
        {desc && <div className="mt-0.5 text-sm text-muted-foreground">{desc}</div>}
        {children && <div className="mt-3">{children}</div>}
      </div>
    </li>
  )
}

function FirstSteps() {
  const store = useModelStatus()
  const ai = store.ready
  const name = providerName(store)
  return (
    <Card>
      <CardHeader>
        <CardTitle>第一次用，三步开始</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-6 pt-1">
          <Step
            n={1}
            state={ai ? 'done' : 'current'}
            title={ai ? `已接上 AI${name ? `（${name}）` : ''}` : '接上 AI'}
            desc={ai ? undefined : '分析资料、上课讲题都靠它。把在 AI 网站拿到的 Key 粘贴进来就行。'}
          >
            {ai === false && <KeyCard firstUse bare />}
          </Step>
          <Step
            n={2}
            state={ai ? 'current' : 'todo'}
            title="把课程资料拖进来"
            desc="课件、习题、笔记或往年卷都行，会自动找出值得复习的知识点。"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button variant={ai ? 'default' : 'secondary'} onPress={() => navigate(link.newCourse())}>
                新建课程
              </Button>
              <Button variant="ghost" onPress={() => navigate(PACK_HREF)}>
                导入同学的课程包
              </Button>
              <span className="text-[13px] text-muted-foreground">课程包是同学发给你的 .cpack 文件</span>
            </div>
          </Step>
          <Step n={3} state="todo" title="按复习路线上课、做题" desc="分析完会排好复习路线。每讲完一段做一道题，做错的进错题本。" />
        </ol>
      </CardContent>
    </Card>
  )
}

/* ============================== 页面 ============================== */

export default function Home() {
  const { courses, error, reload } = useCourses()
  const { stages, now } = useExamStages(courses)
  const regular = (courses ?? []).filter(c => stages.get(c.id)?.phase === 'regular')
  const eve = (courses ?? []).filter(c => stages.get(c.id)?.phase === 'eve').sort(byExam)
  const exams = (courses ?? []).filter(c => stages.get(c.id)?.phase !== 'eve')
  const over = new Set(exams.filter(c => stages.get(c.id)?.phase === 'over').map(c => c.id))
  const regularIds = new Set(regular.map(c => c.id))
  const planKey = JSON.stringify([dayKey(now), ...(courses ?? []).map(c => [c.id, c.updatedAt, stages.get(c.id)?.phase])])
  // 课程表摘要：「上课」计划项点进哪节课（不是按课程表排的）、这节课是不是没上完（写「接着上课」）
  const analyzedKey = (courses ?? [])
    .filter((c) => c.counts.points > 0)
    .map((c) => c.id)
    .join(',')
  const briefs = useApi((s) => getSyllabusBriefs(analyzedKey.split(','), s), [analyzedKey], { enabled: !!analyzedKey })
  const plan = useApi((s) => getPlan(planQuery(), s), [planKey], { enabled: regular.length > 0 })
  const mockNext = useApi((s) => getMockNext(s, true), [planKey], { enabled: regular.length > 0 })
  const regularPlan = plan.data && { ...plan.data, items: plan.data.items.filter(t => regularIds.has(t.courseId)) }

  let body
  if (error && !courses) body = <ErrorState error={error} onRetry={() => void reload()} />
  else if (!courses) body = <Loading />
  else if (courses.length === 0)
    body = (
      <>
        {/* 题词：陶渊明《归去来兮辞》。只放在这一处 */}
        <p className="mb-6 font-serif text-lg tracking-[0.08em] text-muted-foreground">悟已往之不谏，知来者之可追。</p>
        <SampleEntry />
        <PublicEntry />
        <FirstSteps />
      </>
    )
  else
    body = (
      <div className="flex flex-col gap-5">
        {eve.map(c => <ExamEveCard key={c.id} course={c} label={stages.get(c.id)!.label} brief={briefs.data?.[c.id]} />)}
        {regular.length > 0 && <>
          <KeyCard firstUse />
          <NextStep plan={regularPlan} courses={regular} briefs={briefs.data} mock={mockNextStep(mockNext.data && regularIds.has(mockNext.data.courseId) ? mockNext.data : null)} />
        </>}
        {exams.length > 0 && <div className={regular.length ? 'grid grid-cols-[minmax(0,1.65fr)_minmax(320px,1fr)] gap-5' : ''}>
          {regular.length > 0 && <TodayCard courses={regular} briefs={briefs.data} plan={regularPlan} error={plan.error} reload={() => void plan.reload()} />}
          <ExamCard courses={exams} briefs={briefs.data} over={over} courseCount={courses.length} />
        </div>}
        {regular.length > 0 && <StuckAlert courses={regular} />}
      </div>
    )

  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title="今天" sub={formatDayWithWeek()}>
        {eve.length > 0 && !exams.length && <>
          <SampleLink courseCount={eve.length} />
          <Button size="sm" variant="ghost" onPress={() => navigate(link.newCourse())}>新建课程</Button>
        </>}
      </PageHeader>
      {body}
    </div>
  )
}
