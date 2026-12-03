/**
 * 课程 · 冲刺（M2-E 模拟冲刺）。按地址分三种：
 *   #/c/<id>/mock                  选一种卷子出卷；做到一半的接着做；出好了还没开始的「刚出的卷」；做过的模拟卷和分数走势
 *   #/c/<id>/mock?m=<mockId>       这套卷：没开考是卷子说明和报价（开考前 AI 出题、配答案）；交了卷是成绩单和逐题复盘
 *   #/c/<id>/mock?m=…&exam=1       考场（全屏，见 components/mock/ExamRoom）
 */
import { ArrowLeft, ArrowRight } from '@gravity-ui/icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, type Course, errorMessage } from '../api'
import { useAction, useApi } from '../api/hooks'
import { useModelStatus } from '../api/modelStore'
import {
  type MockHistory, type MockLength, type MockPayload, type PrepareProgress, type ReviewItem,
  confirmMock, createMock, deleteMock, getMock, getMockHistory, gradeMock, prepareMock, scoreMockItem, startMock,
} from '../api/mock'
import { usesMaterialBasis } from '../components/course/progress'
import { ExamRoom } from '../components/mock/ExamRoom'
import { LENGTH_NAME, type ReviewFilter, fmt, minutesText, quoteText, reviewMatches } from '../components/mock/labels'
import { PointsCard, ScoreCard, SectionsCard, Trend, WeakestCard } from '../components/mock/Report'
import { ReviewCard } from '../components/mock/Review'
import { SwipeableSheet } from '../components/points/SwipeableSheet'
import { TutorPane } from '../components/tutor/TutorPane'
import { ConnectAiButton } from '../components/ui/ConnectAi'
import { RaiseBudgetButton } from '../components/ui/RaiseBudget'
import { AlertDialog, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../components/ui/alert-dialog'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Meter } from '../components/ui/meter'
import { Separator } from '../components/ui/separator'
import { SheetTitle } from '../components/ui/sheet'
import { Spinner } from '../components/ui/spinner'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs'
import { formatDateTime } from '../lib/date'
import { link, navigate } from '../lib/router'

export default function Mock({ course, mockId, exam }: { course: Course; mockId?: string; exam?: boolean }) {
  if (mockId && exam) return <ExamRoom course={course} mockId={mockId} />
  if (mockId) return <MockDetail key={mockId} course={course} mockId={mockId} />
  return <MockHome course={course} />
}

/* ============================== 冲刺首页 ============================== */

const LENGTHS: MockLength[] = ['full', 'half', 'quick']
const LS_LENGTH = 'ecw.mock.length'

/** 上次选的卷子长度（这台浏览器记住，存不了就用整套） */
function readLength(): MockLength {
  try {
    const v = localStorage.getItem(LS_LENGTH)
    return v === 'full' || v === 'half' || v === 'quick' ? v : 'full'
  } catch {
    return 'full'
  }
}

function writeLength(l: MockLength) {
  try {
    localStorage.setItem(LS_LENGTH, l)
  } catch {
    /* 隐私模式等：不记 */
  }
}

function MockHome({ course }: { course: Course }) {
  const hist = useApi((s) => getMockHistory(course.id, s), [course.id])
  const [length, setLengthState] = useState<MockLength>(readLength)
  const setLength = (l: MockLength) => {
    setLengthState(l)
    writeLength(l)
  }
  const create = useAction((l: MockLength) => createMock(course.id, l), {
    onSuccess: (p) => navigate(link.mock(course.id, { m: p.mock.id })),
  })
  // 换一套：先出新的，再删掉刚才那套（草稿不留着占地方）
  const swap = useAction(
    async (old: { id: string; length: MockLength }) => {
      const p = await createMock(course.id, old.length)
      await deleteMock(old.id).catch(() => {})
      return p
    },
    { onSuccess: (p) => navigate(link.mock(course.id, { m: p.mock.id })) },
  )
  const drop = useAction((id: string) => deleteMock(id), { onSuccess: () => void hist.reload() })
  const [confirmDrop, setConfirmDrop] = useState(false)

  if (hist.error) return <ErrorState error={hist.error} onRetry={() => void hist.reload()} />
  if (!hist.data) return <Loading />
  const h = hist.data
  if (!h.analyzed)
    return (
      <Empty title="分析完资料才能出模拟卷" action={<Button variant="secondary" onPress={() => navigate(link.sources(course.id))}>去分析</Button>} />
    )
  const opt = (l: MockLength) => h.lengths.find((x) => x.length === l)

  return (
    <div className="mx-auto flex max-w-[960px] flex-col gap-5">
      {h.active && (
        <Card>
          <CardContent className="flex-row items-center gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-xs text-muted-foreground">{h.active.status === 'paused' ? '暂停中' : '还没交卷'}</div>
              <div className="mt-0.5 text-lg font-semibold">
                模拟卷 · {LENGTH_NAME[h.active.length]}
              </div>
              <div className="mt-0.5 text-sm text-muted-foreground">还剩 {minutesText(h.active.remainingSec)} · {h.active.questions} 题</div>
            </div>
            <Button variant="ghost" className="text-muted-foreground" onPress={() => setConfirmDrop(true)}>
              放弃这套
            </Button>
            <Button size="lg" onPress={() => navigate(link.mock(course.id, { m: h.active!.id, exam: true }))}>
              接着做
              <ArrowRight className="size-4" />
            </Button>
          </CardContent>
        </Card>
      )}

      {!h.active && h.draft && (
        <Card>
          <CardContent className="flex-row items-center gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-xs text-muted-foreground">刚出的卷，还没开始</div>
              <div className="mt-0.5 text-lg font-semibold">模拟卷 · {LENGTH_NAME[h.draft.length]}</div>
            </div>
            <Button variant="ghost" className="text-muted-foreground" isPending={drop.pending} isDisabled={swap.pending} onPress={() => void drop.run(h.draft!.id)}>
              {drop.pending && <Spinner aria-hidden />}
              不要了
            </Button>
            <Button variant="secondary" isPending={swap.pending} isDisabled={drop.pending} onPress={() => void swap.run(h.draft!)}>
              {swap.pending && <Spinner aria-hidden />}
              换一套
            </Button>
            <Button size="lg" isDisabled={swap.pending || drop.pending} onPress={() => navigate(link.mock(course.id, { m: h.draft!.id }))}>
              去开始
              <ArrowRight className="size-4" />
            </Button>
          </CardContent>
        </Card>
      )}

      {!h.active && !h.draft && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">做一套模拟卷</CardTitle>
            <CardDescription>{h.fromPublicMock ? '按公共课包里模拟卷的题型和分值出。' : h.fromPaper ? '照最近一套往年卷的题型和分值出，必考和你薄弱的考点多出。' : '按常见的题型和分值出。'}</CardDescription>
          </CardHeader>
          <CardContent className="gap-4">
            <div className="grid grid-cols-3 gap-3" role="radiogroup" aria-label="卷子长度">
              {LENGTHS.map((l) => {
                const o = opt(l)
                const on = length === l
                return (
                  <button
                    key={l}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setLength(l)}
                    className={`rounded-2xl px-4 py-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 ${on ? 'bg-foreground text-background' : 'bg-muted hover:bg-muted/70'}`}
                  >
                    <div className="font-semibold">{LENGTH_NAME[l]}</div>
                    <div className={`mt-0.5 text-sm ${on ? 'text-background/75' : 'text-muted-foreground'}`}>
                      {o ? `约 ${o.minutes} 分钟 · ${o.questions} 题 · ${fmt(o.total)} 分` : ''}
                    </div>
                  </button>
                )
              })}
            </div>
            <div>
              <Button size="lg" isPending={create.pending} onPress={() => void create.run(length)}>
                {create.pending && <Spinner aria-hidden />}
                出卷
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <History course={course} h={h} />

      <AlertDialog isOpen={confirmDrop} isKeyboardDismissDisabled onOpenChange={(o) => !o && setConfirmDrop(false)} className="data-[size=default]:sm:max-w-[400px]">
        <AlertDialogHeader>
          <AlertDialogTitle>放弃这套模拟卷？</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogDescription>
          <p className="text-sm text-muted-foreground">写过的答案不留，也不算成绩。</p>
        </AlertDialogDescription>
        <AlertDialogFooter>
          <Button variant="outline" onPress={() => setConfirmDrop(false)}>
            不放弃
          </Button>
          <Button
            variant="default"
            isPending={drop.pending}
            onPress={async () => {
              await drop.run(h.active!.id)
              setConfirmDrop(false)
            }}
          >
            {drop.pending && <Spinner aria-hidden />}
            放弃
          </Button>
        </AlertDialogFooter>
      </AlertDialog>
    </div>
  )
}

function History({ course, h }: { course: Course; h: MockHistory }) {
  const chrono = useMemo(() => [...h.mocks].reverse(), [h.mocks])
  if (h.mocks.length === 0) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">做过的模拟卷</CardTitle>
      </CardHeader>
      <CardContent className="gap-4">
        {chrono.length >= 2 && (
          <Trend points={chrono.map((m) => ({ score: m.score, total: m.total, label: m.submittedAt ? formatDateTime(m.submittedAt).replace(/ \d+:\d+$/, '') : '' }))} />
        )}
        <div className="flex flex-col">
          {h.mocks.map((m, i) => (
            <div key={m.id}>
              {i > 0 && <Separator />}
              <a
                href={link.mock(course.id, { m: m.id })}
                className="-mx-2 flex items-center gap-4 rounded-xl px-2 py-2.5 outline-none hover:bg-muted/60 focus-visible:bg-muted/60"
              >
                <span className="w-28 flex-none text-sm text-muted-foreground">{m.submittedAt ? formatDateTime(m.submittedAt) : ''}</span>
                <span className="min-w-0 flex-1 truncate">
                  {LENGTH_NAME[m.length]}
                  {m.submitReason === 'timeout' && <span className="text-muted-foreground"> · 时间到交的卷</span>}
                  {m.pending > 0 && <span className="text-muted-foreground"> · 还有 {m.pending} 道没定分</span>}
                </span>
                <span className="flex-none text-sm text-muted-foreground">用时 {minutesText(m.usedSec)}</span>
                <span className="w-20 flex-none text-right font-medium tabular-nums">
                  {fmt(m.score)} / {fmt(m.total)}
                </span>
              </a>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

/* ============================== 一套卷：草稿 / 成绩单 ============================== */

function MockDetail({ course, mockId }: { course: Course; mockId: string }) {
  const got = useApi((s) => getMock(mockId, s), [mockId])
  if (got.error) {
    if (got.error.status === 404) return <Empty title="这套卷不存在" action={<Button variant="secondary" onPress={() => navigate(link.mock(course.id))}>回到冲刺</Button>} />
    return <ErrorState error={got.error} onRetry={() => void got.reload()} />
  }
  const p = got.data
  if (!p) return <Loading />
  if (p.mock.status === 'doing' || p.mock.status === 'paused') {
    return (
      <Empty
        title={p.mock.status === 'paused' ? '这套卷暂停着' : '这套卷还没交'}
        action={<Button onPress={() => navigate(link.mock(course.id, { m: mockId, exam: true }), { replace: true })}>接着做</Button>}
      />
    )
  }
  if (p.mock.status === 'draft' && 'draft' in p) return <Draft course={course} payload={p} onChange={(x) => got.setData(x)} />
  if ('report' in p) return <Result course={course} payload={p} setPayload={(x) => got.setData(x)} />
  return <Loading />
}

/* ------------------------------ 草稿：卷子说明、报价、准备、开考 ------------------------------ */

function Draft({ course, payload, onChange }: { course: Course; payload: Extract<MockPayload, { draft: unknown }>; onChange: (p: MockPayload) => void }) {
  const { mock: m, draft } = payload
  const ai = useModelStatus()
  const [progress, setProgress] = useState<PrepareProgress | null>(draft.preparing)
  const [err, setErr] = useState<ApiError | null>(null)
  const [starting, setStarting] = useState(false)
  const ac = useRef<AbortController | null>(null)
  useEffect(() => () => ac.current?.abort(), [])
  // 换一套：出新的，删掉这套草稿（不然冲刺页上「刚出的卷」还是这一套）
  const again = useAction(
    async () => {
      const p = await createMock(course.id, m.length)
      await deleteMock(m.id).catch(() => {})
      return p
    },
    { onSuccess: (p) => navigate(link.mock(course.id, { m: p.mock.id }), { replace: true }) },
  )

  const begin = async () => {
    setErr(null)
    setStarting(true)
    try {
      if (!draft.ready) {
        ac.current = new AbortController()
        const p = await prepareMock(m.id, { onProgress: setProgress, signal: ac.current.signal })
        onChange(p)
      }
      await startMock(m.id)
      navigate(link.mock(course.id, { m: m.id, exam: true }))
    } catch (e) {
      setErr(e instanceof ApiError ? e : new ApiError(0, errorMessage(e)))
      setStarting(false)
      setProgress(null)
    }
  }
  const needKey = draft.quote.needsModel && (ai.ready === false || !draft.aiReady)
  const data = (err?.data ?? {}) as { needKey?: boolean; budget?: boolean }

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-5">
      <Card>
        <CardHeader>
          <div className="text-xs text-muted-foreground">{m.from ? (m.from.publicMock ? `按公共课包里「${m.from.year}」的结构` : `按${[m.from.year, m.from.code, '往年卷'].filter(Boolean).join(' ')}的结构`) : '常见结构'}</div>
          <CardTitle className="text-xl">模拟卷 · {LENGTH_NAME[m.length]}</CardTitle>
          <CardDescription>
            {m.minutes} 分钟 · {m.questions} 题 · 满分 {fmt(m.totalScore)} 分
          </CardDescription>
        </CardHeader>
        <CardContent className="gap-4">
          <ol className="flex flex-col">
            {m.sections.map((s, i) => (
              <li key={i} className="flex items-baseline gap-3 border-b border-border py-2 text-sm last:border-b-0">
                <span className="min-w-0 flex-1">{s.title.replace(/[（(].*$/, '')}</span>
                <span className="text-muted-foreground tabular-nums">{s.count} 题</span>
                <span className="w-14 text-right tabular-nums">{fmt(s.total)} 分</span>
              </li>
            ))}
          </ol>
          <p className="text-sm text-muted-foreground">考到的考点：{draft.points.slice(0, 8).join('、')}{draft.points.length > 8 ? ` 等 ${draft.points.length} 个` : ''}</p>
          <p className="text-sm">{quoteText(draft.quote)}</p>
          <p className="text-sm text-muted-foreground">开始后计时，可以暂停（会记进成绩单）。考场里没有提示，交卷前不显示对错。</p>

          {progress && starting && (
            <div className="flex flex-col gap-1.5" aria-live="polite">
              <div role="progressbar" aria-label="准备卷子" aria-valuemin={0} aria-valuemax={Math.max(1, progress.total)} aria-valuenow={progress.done}>
                <Meter aria-hidden aria-label="准备卷子" value={progress.done} maxValue={Math.max(1, progress.total)} size="sm" />
              </div>
              <span className="text-sm text-muted-foreground">{progress.label}</span>
            </div>
          )}
          {err && (
            <div className="flex flex-wrap items-center gap-2" role="alert">
              <p className={`text-sm ${data.needKey || data.budget ? '' : 'text-destructive'}`}>{data.needKey ? '出题要先接上 AI。' : err.message}</p>
              {data.budget && <RaiseBudgetButton onRaised={() => void begin()} />}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {needKey ? (
              <ConnectAiButton size="lg" />
            ) : (
              <Button size="lg" isPending={starting} onPress={() => void begin()}>
                {starting && <Spinner aria-hidden />}
                {starting && progress ? '正在准备' : '开始'}
              </Button>
            )}
            <Button variant="secondary" size="lg" isDisabled={starting} isPending={again.pending} onPress={() => void again.run()}>
              {again.pending && <Spinner aria-hidden />}
              换一套
            </Button>
            <Button variant="ghost" size="lg" isDisabled={starting} onPress={() => navigate(link.mock(course.id))}>
              返回
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

/* ------------------------------ 成绩单和逐题复盘 ------------------------------ */

type ResultPayload = Extract<MockPayload, { report: unknown }>

function Result({ course, payload, setPayload }: { course: Course; payload: ResultPayload; setPayload: (p: MockPayload) => void }) {
  const { mock: m, report, items } = payload
  const ai = useModelStatus()
  const [filter, setFilter] = useState<ReviewFilter>('all')
  const [tutor, setTutor] = useState<ReviewItem | null>(null)
  const [scoring, setScoring] = useState<number | null>(null)
  const [gradeErr, setGradeErr] = useState<ApiError | null>(null)
  const [grading, setGrading] = useState(false)
  const triedGrade = useRef(false)

  const runGrade = async () => {
    setGradeErr(null)
    setGrading(true)
    try {
      const p = await gradeMock(m.id)
      setPayload(p)
      if ('graded' in p && p.graded?.failed) setGradeErr(new ApiError(0, `有 ${p.graded.failed} 道没判成：${p.graded.error ?? '重试一下'}`))
    } catch (e) {
      setGradeErr(e instanceof ApiError ? e : new ApiError(0, errorMessage(e)))
    } finally {
      setGrading(false)
    }
  }
  // 交卷后有等 AI 判的大题：自动判一次
  useEffect(() => {
    if (triedGrade.current || report.pending.ai === 0 || ai.ready !== true) return
    triedGrade.current = true
    void runGrade()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report.pending.ai, ai.ready])

  const confirm = useAction(() => confirmMock(m.id), { onSuccess: setPayload })
  const score = async (ord: number, v: number) => {
    setScoring(ord)
    try {
      setPayload(await scoreMockItem(m.id, ord, v))
    } catch (e) {
      setGradeErr(e instanceof ApiError ? e : new ApiError(0, errorMessage(e)))
    } finally {
      setScoring(null)
    }
  }

  const shown = items.filter((it) => reviewMatches(it, filter))
  const counts = { all: items.length, wrong: items.filter((it) => reviewMatches(it, 'wrong')).length, todo: items.filter((it) => reviewMatches(it, 'todo')).length }
  const gdata = (gradeErr?.data ?? {}) as { needKey?: boolean; budget?: boolean }

  return (
    <div className="mx-auto flex max-w-[1120px] flex-col gap-5">
      <a href={link.mock(course.id)} className="-mb-1 flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5" />
        全部模拟卷
        {m.submittedAt && <span className="ml-1">· 这一套交于 {formatDateTime(m.submittedAt)}</span>}
      </a>
      <ScoreCard mock={m} report={report} />

      {(report.pending.ai > 0 || report.pending.self > 0 || report.pending.unconfirmed > 0 || gradeErr) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-muted/70 px-4 py-2.5 text-sm">
            {grading || report.aiGrading ? (
              <span className="text-muted-foreground" aria-live="polite">
                AI 正在判 {report.pending.ai} 道大题…
              </span>
            ) : report.pending.ai > 0 ? (
              <>
                <span>{report.pending.ai} 道大题还没判分</span>
                {ai.ready === false ? <ConnectAiButton /> : <Button size="sm" variant="secondary" onPress={() => void runGrade()}>让 AI 判</Button>}
                <Button size="sm" variant="ghost" onPress={() => setFilter('todo')}>
                  自己打分
                </Button>
              </>
            ) : null}
            {report.pending.unconfirmed > 0 && !grading && (
              <>
                <span>{report.pending.unconfirmed} 道大题是 AI 判的分，仅供参考。看一眼，没问题就确认。</span>
                <Button size="sm" variant="secondary" isPending={confirm.pending} onPress={() => void confirm.run()}>
                  {confirm.pending && <Spinner aria-hidden />}
                  都确认
                </Button>
              </>
            )}
            {report.pending.self > 0 && (
              <>
                <span>{report.pending.self} 道题等你打分</span>
                <Button size="sm" variant="ghost" onPress={() => setFilter('todo')}>
                  去打分
                </Button>
              </>
            )}
            {gradeErr && (
              <span className={gdata.needKey || gdata.budget ? '' : 'text-destructive'}>
                {gdata.needKey ? '判分要先接上 AI。' : gradeErr.message}
                {gdata.budget && <RaiseBudgetButton onRaised={() => void runGrade()} />}
              </span>
            )}
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_340px] items-start gap-5">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-semibold">逐题复盘</h2>
            <Tabs selectedKey={filter} onSelectionChange={(k) => setFilter(k as ReviewFilter)} className="ml-auto w-fit">
              <TabsList aria-label="筛选">
                <TabsTrigger id="all">
                  全部 {counts.all}
                </TabsTrigger>
                <TabsTrigger id="wrong">
                  丢分的 {counts.wrong}
                </TabsTrigger>
                <TabsTrigger id="todo">
                  没定分的 {counts.todo}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          {shown.length === 0 ? (
            <Empty title={filter === 'wrong' ? '没有丢分的题' : '都定分了'} className="py-10" />
          ) : (
            shown.map((it) => (
              <ReviewCard
                key={it.ord}
                it={it}
                courseId={course.id}
                sectionTitle={m.sections[it.section]?.title ?? ''}
                aiGrading={grading || report.aiGrading}
                pending={scoring === it.ord}
                onScore={(v) => void score(it.ord, v)}
                onTutor={() => setTutor(it)}
                photo={{ mockId: m.id, onPayload: setPayload }}
              />
            ))
          )}
        </div>
        <div className="sticky top-0 flex flex-col gap-5">
          <WeakestCard courseId={course.id} report={report} />
          <SectionsCard report={report} />
          <PointsCard report={report} materials={usesMaterialBasis(course)} />
        </div>
      </div>

      <SwipeableSheet
        isOpen={!!tutor}
        onClose={() => setTutor(null)}
        className="gap-0 data-[side=right]:w-[min(520px,92vw)] data-[side=right]:sm:max-w-none"
      >
        <SheetTitle className="sr-only">助教</SheetTitle>
        {tutor?.questionId && (
          <TutorPane
            courseId={course.id}
            questionId={tutor.questionId}
            source={`模拟卷 · ${tutor.pointName}`}
            keyMissing={ai.ready === false}
            autoSend={tutor.answer && (tutor.answer.text || tutor.answer.choice || tutor.answer.cells) ? { mode: 'explain', quick: 'where_wrong' } : { mode: 'guide' }}
            onClose={() => setTutor(null)}
            closeLabel="回到复盘"
          />
        )}
      </SwipeableSheet>
    </div>
  )
}

