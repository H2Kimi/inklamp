/**
 * 练习页中间和右边：当前考点。入口按 PLAN 3.7 和练习接口的 entry：
 * - 0 基础（teach_first）：「这个考点怎么考」（往年题按年份、只读），上面是主按钮「去上这节课（第 n 课）」；看完记一次 taught 再开始练
 * - 学过一点（choose）：让学生选先上课（或先看怎么考）还是先试
 * - 复习过（pretest_first）：直接试做
 * 讲这个考点的课从课程表推（Learn 传进来）；还没排课程表时主按钮是「先排课程表」，去课堂页。
 * URL 的 ?mode= 优先：teach → 看怎么考；pretest / practice / review → 做题。?family= 指定先出哪个母题的换数题（错题本「再来一道同类题」）。
 * 做题时做错了「让助教讲这道」：中间栏换成这道题的助教（components/tutor/TutorPane），第一次打开自动问一句，「回到题目」换回来。
 * 考点标题旁边写「还没学 / 记得牢 / 快忘了」（练习接口的 state.memory），不写百分比。
 * 有往年卷的课，考点下也可能挂着资料习题（分析时对到考点上的）：一样在这里练，出处写「资料习题」，不写成往年卷。
 */
import { ArrowRight, ArrowsRotateRight } from '@gravity-ui/icons'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardTitle } from '../ui/card'
import { Spinner } from '../ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useAction, useApi } from '../../api/hooks'
import { useModelStatus } from '../../api/modelStore'
import {
  ApiError, type Course, type Entry, type MasteryPhase, type MergedPointError, type PracticePayload, type PracticeQuestion,
  type ScoreForecast, type SyllabusBrief, type TutorSendBody, getPointPractice, getVariant, lessonForPoint, markTaught,
  variantQuestionId,
} from '../../api'
import { type LearnMode, link, navigate, setQuery, useRoute } from '../../lib/router'
import { notify } from '../../lib/notify'
import { Empty, ErrorState, Loading } from '../ui/states'
import { TutorPane } from '../tutor/TutorPane'
import { Hits, TierChip } from '../ui/widgets'
import { AnswerPanel, type Recorded } from './AnswerPanel'
import { MEMORY_TEXT, type MemoryStatus, fmtNum, memoryOf, pauseText, srcLabel, yearText } from './labels'
import { QuestionCard } from './QuestionCard'

type View = 'gate' | 'teach' | 'try'

/** 资料习题（不是往年卷上的题）：分析时存的大题名是「资料习题」，Learn 也按考点给的 sourceRole 传进来 */
const EXERCISE_SECTION = '资料习题'
const isExerciseQ = (q: PracticeQuestion, ids: string[] | undefined) => q.section === EXERCISE_SECTION || !!ids?.includes(q.id)

/** 题目列表的标题：全是往年题「往年题」，全是资料习题「资料习题」，都有「往年题和习题」 */
function questionsLabel(qs: PracticeQuestion[], ids: string[] | undefined): string {
  const ex = qs.filter((q) => isExerciseQ(q, ids)).length
  if (ex === 0) return '往年题'
  return ex === qs.length ? '资料习题' : '往年题和习题'
}

function viewFor(mode: LearnMode | undefined, entry: Entry, phase: MasteryPhase | undefined): View {
  if (mode === 'teach') return 'teach'
  if (mode) return 'try'
  if (!phase || phase === 'unseen' || phase === 'dropped') return entry === 'teach_first' ? 'teach' : entry === 'choose' ? 'gate' : 'try'
  // 冷做答错了：答错再讲
  if (phase === 'pretested') return 'teach'
  return 'try'
}

/** 没做过的在前（年份新的在前），做过的按上次作答从早到晚 */
function practiceOrder(qs: PracticeQuestion[]): PracticeQuestion[] {
  const fresh = qs.filter((q) => q.attempts.total === 0)
  const done = qs.filter((q) => q.attempts.total > 0).sort((a, b) => (a.attempts.lastAt ?? '').localeCompare(b.attempts.lastAt ?? ''))
  return [...fresh, ...done]
}

/** 讲这个考点的课：去上这节课 / 先排课程表；null = 课程表里没有这个考点（或取不到），不给入口 */
interface LessonEntry {
  href: string
  label: string
  title?: string
}

function lessonEntry(courseId: string, pointId: string, syllabus: SyllabusBrief | null | undefined): LessonEntry | null {
  if (!syllabus) return null
  if (!syllabus.exists) return syllabus.ready ? { href: link.lesson(courseId), label: '先排课程表' } : null
  const l = lessonForPoint(syllabus, pointId)
  if (!l) return null
  return { href: link.lesson(courseId, { l: l.id }), label: `去上这节课（第 ${l.no} 课）`, title: l.title }
}

function PointHead({ data, hits, tools }: { data: PracticePayload; hits?: number[]; tools?: ReactNode }) {
  const { point, state } = data
  const s = point.stats
  const phase = state?.effectivePhase ?? 'unseen'
  const memory = memoryOf({ memory: (state as { memory?: MemoryStatus } | null)?.memory, phase, pAtExam: state?.pAtExam })
  const pause = pauseText(phase)
  const per = s.papersHit > 0 ? s.totalScore / s.papersHit : 0
  return (
    <div className="px-6 pt-5">
      <div className="flex items-start gap-3">
        {/* 名字长时换行，标签跟在最后一行后面 */}
        <h2 className="min-w-0 flex-1 text-[22px] leading-snug font-semibold tracking-[-0.01em]">
          {point.name}
          {'\u2002'}
          <span className="inline-flex translate-y-[-3px] items-center gap-1.5 align-middle whitespace-nowrap">
            <TierChip tier={point.tier} />
            <Badge variant="secondary">
              {pause ?? MEMORY_TEXT[memory]}
            </Badge>
          </span>
        </h2>
        {tools && <div className="flex flex-none items-center gap-1 pt-0.5">{tools}</div>}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        {hits && hits.length > 0 && <Hits h={hits} />}
        {s.papersTotal > 0 && (
          <span className="tabular-nums">
            {s.papersHit === 0
              ? `${s.papersTotal} 套卷都没考`
              : `${s.papersTotal} 套卷${s.papersHit === s.papersTotal ? '都考' : `考了 ${s.papersHit} 套`} · 每次约 ${fmtNum(per)} 分`}
          </span>
        )}
      </div>
    </div>
  )
}

/* ------------------------------ 学过一点：先看还是先试 ------------------------------ */

function GateView({ data, hits, lesson, tools }: { data: PracticePayload; hits?: number[]; lesson: LessonEntry | null; tools?: ReactNode }) {
  return (
    <Card className="col-span-2 min-h-0 gap-0 p-0">
      <PointHead data={data} hits={hits} tools={tools} />
      <div className="min-h-0 flex-1 overflow-auto px-6 pt-5 pb-8">
        <div className="mx-auto grid max-w-[720px] grid-cols-2 gap-4 pt-4">
          {lesson ? (
            <Card className="bg-muted/50 gap-3 p-5">
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">先上课</CardTitle>
                <Badge variant="secondary">
                  推荐
                </Badge>
              </div>
              <p className="min-w-0 truncate text-sm text-muted-foreground" title={lesson.title}>
                {lesson.title ?? '按课程表一节一节上，上完再自己做。'}
              </p>
              <div className="mt-auto flex flex-wrap gap-2">
                <Button onPress={() => navigate(lesson.href)}>{lesson.label}</Button>
                <Button variant="secondary" onPress={() => setQuery({ mode: 'teach' })}>
                  看怎么考
                </Button>
              </div>
            </Card>
          ) : (
            <Card className="bg-muted/50 gap-3 p-5">
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">先看怎么考</CardTitle>
                <Badge variant="secondary">
                  推荐
                </Badge>
              </div>
              <p className="text-sm text-muted-foreground">按年份看往年题，看完再自己做。</p>
              <Button className="mt-auto w-fit" onPress={() => setQuery({ mode: 'teach' })}>
                先看怎么考
              </Button>
            </Card>
          )}
          <Card className="bg-muted/50 gap-3 p-5">
            <CardTitle className="text-base">先试一题</CardTitle>
            <p className="text-sm text-muted-foreground">直接做一道题，做对了就不用再看。</p>
            <Button variant="secondary" className="mt-auto w-fit" isDisabled={data.questions.length === 0 && data.variants.length === 0} onPress={() => setQuery({ mode: 'pretest' })}>
              先试一题
            </Button>
          </Card>
        </div>
      </div>
    </Card>
  )
}

/* ------------------------------ 这个考点怎么考 ------------------------------ */

function TeachView({
  course,
  data,
  hits,
  exerciseIds,
  lesson,
  onTaught,
  tools,
}: {
  course: Course
  data: PracticePayload
  hits?: number[]
  exerciseIds?: string[]
  lesson: LessonEntry | null
  onTaught: () => void
  tools?: ReactNode
}) {
  const taught = useAction(() => markTaught(course.id, data.point.id), {
    onSuccess: () => {
      setQuery({ mode: 'practice' })
      onTaught()
    },
  })
  // 按卷子分组，年份新的在前（接口已排好序）；资料习题单独一组
  const groups = useMemo(() => {
    const out: { key: string; title: string; items: PracticeQuestion[] }[] = []
    for (const q of data.questions) {
      const title = isExerciseQ(q, exerciseIds) ? EXERCISE_SECTION : [yearText(q.year), q.code].filter(Boolean).join(' ') || '往年卷'
      const g = out.find((x) => x.key === q.paperId)
      if (g) g.items.push(q)
      else out.push({ key: q.paperId, title, items: [q] })
    }
    return out
  }, [data.questions, exerciseIds])
  const canPractice = data.questions.length > 0 || data.variants.length > 0

  return (
    <Card className="col-span-2 min-h-0 gap-0 p-0">
      <PointHead data={data} hits={hits} tools={tools} />
      <div className="min-h-0 flex-1 overflow-auto px-6 pt-5 pb-8">
        <div className="mx-auto max-w-[760px]">
          {lesson && (
            <Card className="bg-muted/50 mb-6 flex-row items-center gap-4 px-5 py-4">
              <div className="min-w-0 flex-1 truncate font-medium" title={lesson.title}>
                {lesson.title ?? '还没有课程表'}
              </div>
              <Button className="flex-none" onPress={() => navigate(lesson.href)}>
                {lesson.label}
                <ArrowRight className="size-4" />
              </Button>
            </Card>
          )}
          <h3 className="mb-3 text-base font-medium">这个考点怎么考</h3>
          {groups.length === 0 ? (
            <Empty title="这个考点还没有题" className="py-10" />
          ) : (
            <div className="flex flex-col gap-6">
              {groups.map((g) => (
                <section key={g.key}>
                  <div className="mb-2 text-sm font-medium">{g.title}</div>
                  <div className="flex flex-col gap-3">
                    {g.items.map((q) => (
                      <QuestionCard
                        key={q.id}
                        head={`${q.section} 第 ${q.no} 题${q.occurrences > 1 ? ` · 出现过 ${q.occurrences} 次` : ''}`}
                        score={isExerciseQ(q, exerciseIds) ? undefined : q.score}
                        stem={q.stem}
                        options={q.options}
                        unreviewed={q.unreviewed}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-border px-6 py-3">
        <Button variant={lesson ? 'secondary' : 'default'} isDisabled={!canPractice} isPending={taught.pending} onPress={() => void taught.run()}>
          {taught.pending && <Spinner />}
          看完了，开始练
          <ArrowRight className="size-4" />
        </Button>
      </div>
    </Card>
  )
}

/* ------------------------------ 做题 ------------------------------ */

function VariantQuestion({
  course,
  data,
  family,
  nonce,
  forecast,
  total,
  onRecorded,
  onNext,
  onAskTutor,
}: {
  course: Course
  data: PracticePayload
  family: string
  nonce: number
  forecast?: ScoreForecast | null
  total?: number
  onRecorded: (r: Recorded) => void
  onNext: () => void
  onAskTutor: (questionId: string, r: Recorded, source: string) => void
}) {
  const v = useApi((s) => getVariant(family, undefined, s), [family, nonce])
  if (v.error) return <ErrorState error={v.error} onRetry={v.reload} className="py-10" />
  if (!v.data) return <Loading className="py-10" />
  const label = data.variants.find((x) => x.family === family)?.label
  const head = `换数字的同类题${label ? ` · ${label}` : ''}`
  const qid = variantQuestionId(v.data.family, v.data.seed)
  return (
    <>
      <QuestionCard head={head} stem={v.data.stem} size="sm" />
      <div className="mt-4">
        <AnswerPanel
          key={`${v.data.family}:${v.data.seed}`}
          courseId={course.id}
          pointId={data.point.id}
          target={{ kind: 'variant', family: v.data.family, seed: v.data.seed, answer: v.data.answer }}
          novel
          before={forecast}
          total={total}
          onRecorded={onRecorded}
          onAskTutor={(r) => onAskTutor(qid, r, head)}
          after={(r) => (
            <Button variant={r.correct ? 'default' : 'secondary'} onPress={onNext}>
              <ArrowsRotateRight className="size-4" />
              再换一道
            </Button>
          )}
        />
      </div>
    </>
  )
}

/** 练习页中间栏换成助教（「让助教讲这道」）：第一次打开时自动发一条 */
function PracticeTutor({ courseId, ask, onClose }: { courseId: string; ask: TutorAsk; onClose: () => void }) {
  const ai = useModelStatus()
  return (
    <TutorPane
      courseId={courseId}
      questionId={ask.questionId}
      source={ask.source}
      keyMissing={ai.ready === false}
      autoSend={ask.first}
      onClose={onClose}
      closeLabel="回到题目"
    />
  )
}

interface TutorAsk {
  questionId: string
  source: string
  /** 对话还空着时自动发的第一条：写了答案的问「我错在哪」，没写的从第一步引导 */
  first: TutorSendBody
}

function TryView({
  course,
  data,
  mode,
  hits,
  exerciseIds,
  forecast,
  tools,
  onRecorded,
}: {
  course: Course
  data: PracticePayload
  mode?: LearnMode
  hits?: number[]
  exerciseIds?: string[]
  forecast?: ScoreForecast | null
  tools?: ReactNode
  onRecorded: () => void
}) {
  const order = practiceOrder(data.questions)
  const hasPast = data.questions.length > 0
  const listLabel = questionsLabel(data.questions, exerciseIds)
  // ?family=：从错题本「再来一道同类题」进来，先出这个母题的换数题
  const want = useRoute().query.family
  const wantFamily = want && data.variants.some((v) => v.family === want) ? want : undefined
  const [src, setSrc] = useState<'past' | 'variant'>(wantFamily || !hasPast ? 'variant' : 'past')
  const [qid, setQid] = useState<string | undefined>(order[0]?.id)
  const [round, setRound] = useState(0)
  const [family, setFamily] = useState(wantFamily ?? data.variants[0]?.family)
  const [nonce, setNonce] = useState(0)
  // 记下之后接口会重取（作答次数变了），预计分对比用作答前的
  const [before, setBefore] = useState(forecast)
  // 「让助教讲这道」：中间栏换成助教
  const [tutor, setTutor] = useState<TutorAsk | null>(null)
  const total = course.examInfo.totalScore || 100

  const current = data.questions.find((q) => q.id === qid) ?? order[0]
  const canVariant = data.variants.length > 0 && !!family

  const startPast = (id: string) => {
    setSrc('past')
    setQid(id)
    setRound((n) => n + 1)
    setBefore(forecast)
    setTutor(null)
  }
  const nextPast = () => {
    const next = practiceOrder(data.questions).find((q) => q.id !== current?.id) ?? current
    if (next) startPast(next.id)
  }
  const newVariant = (f = family) => {
    setSrc('variant')
    setFamily(f)
    setNonce((n) => n + 1)
    setBefore(forecast)
    setTutor(null)
  }

  const recorded = () => onRecorded()
  const askTutor = (questionId: string, r: Recorded, source: string) => {
    const wrote = !!r.result.attempt.input
    setTutor({ questionId, source, first: wrote ? { mode: 'explain', quick: 'where_wrong' } : { mode: 'guide' } })
  }

  const after = (r: Recorded) => (
    <>
      {mode === 'pretest' && !r.correct && (
        <Button variant="secondary" onPress={() => setQuery({ mode: 'teach' })}>
          先看怎么考
        </Button>
      )}
      {data.questions.length > 1 && (
        <Button variant={r.correct ? 'default' : 'secondary'} onPress={nextPast}>
          下一题
          <ArrowRight className="size-4" />
        </Button>
      )}
      {canVariant && (
        <Button variant="secondary" onPress={() => newVariant()}>
          <ArrowsRotateRight className="size-4" />
          换一道数字不同的题
        </Button>
      )}
      {data.questions.length === 1 && !canVariant && (
        <Button variant="secondary" onPress={() => startPast(current!.id)}>
          再做一次
        </Button>
      )}
    </>
  )

  const modeChip = mode === 'pretest' ? '试做' : mode === 'review' ? '复习' : null

  return (
    <>
      {/* 中：往年题；「让助教讲这道」时换成助教 */}
      {tutor ? (
        <PracticeTutor key={tutor.questionId} courseId={course.id} ask={tutor} onClose={() => setTutor(null)} />
      ) : (
        <Card className="min-h-0 gap-0 p-0">
          <PointHead data={data} hits={hits} tools={tools} />
          <div className="mt-3 flex items-center gap-2 border-b border-border px-6 pb-2.5 text-sm">
            <span className="font-medium">{listLabel}</span>
            <span className="text-muted-foreground tabular-nums">{data.questions.length}</span>
            <Button size="sm" variant="ghost" className="ml-auto -mr-2 text-muted-foreground" onPress={() => setQuery({ mode: 'teach' })}>
              先看怎么考
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-6 py-4">
            {data.questions.length === 0 ? (
              <Empty title="这个考点还没有题" className="py-10" />
            ) : (
              data.questions.map((q) => {
                const active = src === 'past' && q.id === current?.id
                const a = q.attempts
                return (
                  <QuestionCard
                    key={q.id}
                    active={active}
                    head={srcLabel(q)}
                    score={isExerciseQ(q, exerciseIds) ? undefined : q.score}
                    stem={q.stem}
                    options={q.options}
                    unreviewed={q.unreviewed}
                    action={
                      <>
                        {a.total > 0 && (
                          <span className="whitespace-nowrap tabular-nums">
                            做过 {a.total} 次{a.wrong > 0 && ` · 错 ${a.wrong} 次`}
                          </span>
                        )}
                        {active ? (
                          <Badge variant="secondary">
                            正在做
                          </Badge>
                        ) : (
                          <Button size="sm" variant="secondary" onPress={() => startPast(q.id)}>
                            做这道
                          </Button>
                        )}
                      </>
                    }
                  />
                )
              })
            )}
          </div>
        </Card>
      )}

      {/* 右：作答 */}
      <Card className="min-h-0 gap-0 p-0">
        <div className="flex min-h-[52px] items-center gap-2 border-b border-border px-4 py-2.5">
          {canVariant && hasPast ? (
            <ToggleGroup
              variant="outline"
              spacing={0}
              aria-label="题目来源"
              size="sm"
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[src]}
              onSelectionChange={(k) => {
                const v = String([...k][0])
                if (v === 'variant') newVariant()
                else if (current) startPast(current.id)
              }}
            >
              <ToggleGroupItem id="past">{listLabel === '往年题和习题' ? '原题' : listLabel}</ToggleGroupItem>
              <ToggleGroupItem id="variant">
                换数字
              </ToggleGroupItem>
            </ToggleGroup>
          ) : (
            <span className="text-sm font-medium">{hasPast ? listLabel : '换数字的同类题'}</span>
          )}
          {modeChip && (
            <Badge variant="secondary" className="ml-auto">
              {modeChip}
            </Badge>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
          {src === 'variant' && canVariant ? (
            <>
              {data.variants.length > 1 && (
                <ToggleGroup
                  variant="outline"
                  spacing={0}
                  aria-label="母题"
                  size="sm"
                  selectionMode="single"
                  disallowEmptySelection
                  selectedKeys={[family!]}
                  onSelectionChange={(k) => newVariant(String([...k][0]))}
                  className="mb-3 flex-wrap"
                >
                  {data.variants.map((f) => (
                    <ToggleGroupItem key={f.family} id={f.family}>
                      {f.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
              <VariantQuestion
                course={course}
                data={data}
                family={family!}
                nonce={nonce}
                forecast={before}
                total={total}
                onRecorded={recorded}
                onNext={() => newVariant()}
                onAskTutor={askTutor}
              />
            </>
          ) : current ? (
            <>
              <QuestionCard head={srcLabel(current)} score={isExerciseQ(current, exerciseIds) ? undefined : current.score} stem={current.stem} options={current.options} unreviewed={current.unreviewed} size="sm" />
              <div className="mt-4">
                <AnswerPanel
                  key={`${current.id}:${round}`}
                  courseId={course.id}
                  pointId={data.point.id}
                  target={{ kind: 'past', id: current.id, options: current.options }}
                  novel={current.attempts.total === 0}
                  before={before}
                  total={total}
                  onRecorded={recorded}
                  onAskTutor={(r) => askTutor(current.id, r, srcLabel(current))}
                  after={after}
                />
              </div>
            </>
          ) : (
            <Empty title="这个考点还没有题可以做" className="py-10" />
          )}
        </div>
      </Card>
    </>
  )
}

/* ------------------------------ 入口 ------------------------------ */

export function PointPane({
  course,
  pointId,
  mode,
  hits,
  exerciseIds,
  forecast,
  syllabus,
  tools,
  onChanged,
}: {
  course: Course
  pointId: string
  mode?: LearnMode
  hits?: number[]
  /** 这个考点下挂的资料习题（出处写「资料习题」） */
  exerciseIds?: string[]
  forecast?: ScoreForecast | null
  /** 课程表摘要（找讲这个考点的课）；取不到是 null，还在取是 undefined */
  syllabus?: SyllabusBrief | null
  /** 考点标题右边的按钮（窄屏时打开考点列表） */
  tools?: ReactNode
  /** 作答、看完讲解之后：让左栏重取掌握状态和预计分 */
  onChanged: () => void
}) {
  const { data, error, reload } = useApi((s) => getPointPractice(course.id, pointId, s), [course.id, pointId])
  const mergedInto = error instanceof ApiError ? (error.data as MergedPointError | undefined)?.mergedInto : undefined

  // 考点被合并掉了：跳到现在的考点
  useEffect(() => {
    if (!mergedInto) return
    notify(error?.message ?? '这个考点已经合并')
    setQuery({ point: mergedInto, mode: null })
  }, [mergedInto, error])

  if (error) {
    if (mergedInto) return <Loading className="col-span-2" />
    return (
      <Card className="col-span-2 min-h-0">
        {error.status === 404 ? (
          <Empty
            title={error.message}
            action={
              <Button variant="secondary" onPress={() => setQuery({ point: null, mode: null })}>
                看别的考点
              </Button>
            }
          />
        ) : (
          <ErrorState error={error} onRetry={reload} />
        )}
      </Card>
    )
  }
  if (!data) {
    return (
      <Card className="col-span-2 min-h-0">
        <Loading />
      </Card>
    )
  }

  const view = viewFor(mode, data.entry, data.state?.effectivePhase)
  const changed = () => {
    void reload()
    onChanged()
  }
  const lesson = lessonEntry(course.id, data.point.id, syllabus)
  if (view === 'gate') return <GateView data={data} hits={hits} lesson={lesson} tools={tools} />
  if (view === 'teach') return <TeachView course={course} data={data} hits={hits} exerciseIds={exerciseIds} lesson={lesson} onTaught={changed} tools={tools} />
  return <TryView key={mode ?? 'try'} course={course} data={data} mode={mode} hits={hits} exerciseIds={exerciseIds} forecast={forecast} tools={tools} onRecorded={changed} />
}
