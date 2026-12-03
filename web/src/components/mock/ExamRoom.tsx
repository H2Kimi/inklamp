/**
 * 考场（全屏）：只有卷面、倒计时和答题卡。没有提示、没有助教、没有「看答案」，交卷前不显示对错。
 * - 作答改了 0.8 秒后自动保存；每 15 秒再存一次（心跳，后端靠它判断页面还开着）。刷新、关窗后回来接着做
 *   离开考场、刷新、关窗、切到后台时，没来得及存的马上发出去（keepalive）；浏览器里还有没存的改动时离开前会问一下
 * - 倒计时以后端为准（每次保存都对一次表）；剩 15、5 分钟各提示一次；
 *   页面的表走完时先和后端对一次表（电脑睡着、页面被冻住时页面的表会多走，后端那边可能已经自动暂停了），后端也说到点了才交卷
 * - 暂停：卷面整个遮住，计时停；次数和时长记进成绩单。暂停时可以离开考场，冲刺页上「接着做」回来。页面关了很久，后端会自动记一次暂停
 * - 交卷要确认，写明还有几道没答
 */
import { ArrowsExpand, Bookmark, BookmarkFill, Pause } from '@gravity-ui/icons'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, type Course, errorMessage } from '../../api'
import { launchModeNow } from '../../api/client'
import { useApi } from '../../api/hooks'
import {
  type ExamItem, type MockAnswer, type MockClock, type MockHead, type MockStatus, getMock, pauseMock, resumeMock, saveMockAnswers, submitMock, timeUpRefused,
} from '../../api/mock'
import { ExamPhotos } from '../photo/ExamPhotos'
import { AlertDialog, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Label } from '../ui/label'
import { Spinner } from '../ui/spinner'
import { ErrorState, Loading } from '../ui/states'
import { link, navigate } from '../../lib/router'
import { Rich } from '../../lib/rich'
import { ItemInput } from './ItemInput'
import { LENGTH_NAME, clockText, fmt, isAnswered, minutesText, pauseText, sectionNote, submitWarning } from './labels'

const SAVE_DELAY = 800
const HEARTBEAT = 15_000
const ALERTS = [15 * 60, 5 * 60]
/** 页面的表走完时，后端还剩这么多秒以内才交卷（和后端 mock/exam.ts 的 TIME_UP_GRACE_SEC 一致） */
const TIME_UP_SLACK = 10

type SaveState = 'saved' | 'saving' | 'retry'
type Saved = { status: MockStatus; clock: MockClock | null }

interface Loaded {
  mock: MockHead
  items: ExamItem[]
  clock: MockClock
}

export function ExamRoom({ course, mockId }: { course: Course; mockId: string }) {
  const got = useApi((s) => getMock(mockId, s), [mockId])
  const report = useCallback(() => navigate(link.mock(course.id, { m: mockId }), { replace: true }), [course.id, mockId])
  const status = got.data?.mock.status
  // 还没开考的、已经交了卷的不在考场里：回到这套卷（草稿说明或成绩单）
  useEffect(() => {
    if (status === 'submitted' || status === 'draft') report()
  }, [status, report])

  if (got.error) return <ErrorState error={got.error} onRetry={() => void got.reload()} className="flex-1" />
  const p = got.data
  if (!p || !('items' in p) || !('clock' in p) || p.mock.status === 'submitted') return <Loading className="flex-1" />
  return <Room key={p.mock.id} course={course} initial={{ mock: p.mock, items: p.items as ExamItem[], clock: p.clock }} onSubmitted={report} />
}

function Room({ course, initial, onSubmitted }: { course: Course; initial: Loaded; onSubmitted: () => void }) {
  const id = initial.mock.id
  const [items, setItems] = useState(initial.items)
  const [answers, setAnswers] = useState<Record<number, MockAnswer | null>>(() => Object.fromEntries(initial.items.map((it) => [it.ord, it.answer])))
  const [flags, setFlags] = useState<Record<number, boolean>>(() => Object.fromEntries(initial.items.map((it) => [it.ord, it.flagged])))
  const [paused, setPaused] = useState(initial.mock.status === 'paused')
  const [pauseInfo, setPauseInfo] = useState(initial.clock.pauses)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [banner, setBanner] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [selfGrade, setSelfGrade] = useState(false)
  const [busy, setBusy] = useState<null | 'pause' | 'resume' | 'submit'>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  // 倒计时：后端给的剩余秒数 + 本地单调时钟
  const clockRef = useRef({ remaining: initial.clock.remainingSec, at: 0, running: initial.clock.running && initial.mock.status === 'doing' })
  useEffect(() => {
    clockRef.current.at = performance.now()
  }, [])
  const [remaining, setRemaining] = useState(initial.clock.remainingSec)
  const syncClock = useCallback((c: MockClock | null, running: boolean) => {
    if (!c) return
    clockRef.current = { remaining: c.remainingSec, at: performance.now(), running }
    setRemaining(c.remainingSec)
    setPauseInfo(c.pauses)
  }, [])

  // 要保存的作答（题号 → 最新的作答）和标记
  const dirty = useRef(new Map<number, MockAnswer | null>())
  const dirtyFlags = useRef(new Map<number, boolean>())
  /** 正在存的那一次（同一时间只发一个，后来的等它） */
  const inflight = useRef<Promise<Saved | null> | null>(null)
  const done = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleRef = useRef<() => void>(() => {})
  const isDirty = () => dirty.current.size > 0 || dirtyFlags.current.size > 0

  const finish = useCallback(() => {
    if (done.current) return
    done.current = true
    onSubmitted()
  }, [onSubmitted])

  /** 存过的从「要存的」里去掉（存的时候又改了的留着） */
  const forget = (a: Map<number, MockAnswer | null>, f: Map<number, boolean>) => {
    for (const [k, v] of a) if (dirty.current.get(k) === v) dirty.current.delete(k)
    for (const [k, v] of f) if (dirtyFlags.current.get(k) === v) dirtyFlags.current.delete(k)
  }

  /** 存一次（也是心跳）：返回后端的状态和表，没存上返回 null。正在存时返回那一次；存完还有新改动就再排一次 */
  const save = useCallback((): Promise<Saved | null> => {
    if (done.current) return Promise.resolve(null)
    if (inflight.current) return inflight.current
    const a = new Map(dirty.current)
    const f = new Map(dirtyFlags.current)
    setSaveState('saving')
    const run = (async (): Promise<Saved | null> => {
      let ok = false
      try {
        const r = await saveMockAnswers(id, { answers: Object.fromEntries(a), flags: Object.fromEntries(f) })
        ok = true
        forget(a, f)
        setSaveState(isDirty() ? 'saving' : 'saved')
        if (r.status === 'paused') setPaused(true)
        syncClock(r.clock, r.status === 'doing')
        return r
      } catch (e) {
        if (e instanceof ApiError && (e.data as { submitted?: boolean } | undefined)?.submitted) finish()
        else setSaveState('retry')
        return null
      } finally {
        inflight.current = null
        // 存的时候又改了：接着排下一次，不等 15 秒的心跳（没存上的等重试的心跳）
        if (ok && !done.current && isDirty()) scheduleRef.current()
      }
    })()
    inflight.current = run
    return run
  }, [id, syncClock, finish])

  /** 等正在存的那次回来，再存一次：拿到的是现在后端的表 */
  const syncNow = useCallback(async () => {
    if (inflight.current) await inflight.current
    return save()
  }, [save])

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = null
      void save()
    }, SAVE_DELAY)
  }, [save])
  useEffect(() => {
    scheduleRef.current = schedule
  }, [schedule])

  /** 离开考场、刷新、关窗、切到后台：没存的马上发出去（keepalive：页面没了也发得完） */
  const flush = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    if (done.current || !isDirty()) return
    const a = new Map(dirty.current)
    const f = new Map(dirtyFlags.current)
    saveMockAnswers(id, { answers: Object.fromEntries(a), flags: Object.fromEntries(f) }, { keepalive: true }).then(
      () => forget(a, f),
      () => {
        /* 没发出去：还留在「要存的」里，回到页面时心跳再存 */
      },
    )
  }, [id])

  const setAnswer = (ord: number, a: MockAnswer | null) => {
    setAnswers((x) => ({ ...x, [ord]: a }))
    dirty.current.set(ord, a)
    setSaveState('saving')
    schedule()
  }
  const toggleFlag = (ord: number) => {
    const v = !flags[ord]
    setFlags((x) => ({ ...x, [ord]: v }))
    dirtyFlags.current.set(ord, v)
    schedule()
  }

  // 心跳；切回这个标签页时马上对一次表（期间可能被后端自动暂停或已经到点）；切走时把没存的发出去
  useEffect(() => {
    const t = setInterval(() => void save(), saveState === 'retry' ? 5000 : HEARTBEAT)
    const onVis = () => {
      if (document.visibilityState === 'visible') void save()
      else flush()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [save, flush, saveState])
  // 刷新、关窗：先把没存的发出去；浏览器里还有没存上的改动时问一下（桌面 App 里不拦，拦了窗口会关不掉）
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      const unsaved = isDirty() || !!inflight.current
      flush()
      if (unsaved && !done.current && launchModeNow() !== 'desktop') {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    const onHide = () => flush()
    window.addEventListener('beforeunload', onLeave)
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('beforeunload', onLeave)
      window.removeEventListener('pagehide', onHide)
      // 离开考场（返回、点了「离开考场」、换了地址）：没存的也发出去
      flush()
    }
  }, [flush])

  const doSubmit = useCallback(
    async (opts: { selfGrade?: boolean; timeUp?: boolean } = {}) => {
      if (done.current) return
      setBusy('submit')
      setActionError(null)
      try {
        await submitMock(id, { answers: Object.fromEntries(dirty.current), flags: Object.fromEntries(dirtyFlags.current), ...opts })
        dirty.current.clear()
        dirtyFlags.current.clear()
        finish()
      } catch (e) {
        // 时间其实还没到（后端的表和页面的对不上）：按后端的表接着考
        const refused = opts.timeUp ? timeUpRefused(e) : null
        if (refused) {
          if (refused.status === 'paused') setPaused(true)
          syncClock(refused.clock, refused.status === 'doing')
          setBanner(null)
        } else setActionError(errorMessage(e))
        setBusy(null)
      }
    },
    [id, finish, syncClock],
  )

  /** 页面的表走完了：先和后端对表，后端也说到点了才交卷；后端说暂停着就显示暂停 */
  const checking = useRef(false)
  const timeUp = useCallback(async () => {
    if (done.current || checking.current) return
    checking.current = true
    setBanner('时间到，正在交卷')
    try {
      const r = await syncNow()
      if (done.current) return
      // 后端自动暂停了（页面很久没动静）：save 已经切到暂停
      if (r?.status === 'paused') return setBanner(null)
      // 后端的表还没走完（电脑睡着时页面的表多走了）：save 已经按后端的表重新走
      if (r?.clock && r.clock.remainingSec > TIME_UP_SLACK) return setBanner(null)
      await doSubmit({ timeUp: true })
    } finally {
      checking.current = false
    }
  }, [syncNow, doSubmit])

  // 走表：剩 15、5 分钟各提示一次；到点自动交卷
  const alerted = useRef(new Set(ALERTS.filter((s) => initial.clock.remainingSec <= s)))
  useEffect(() => {
    const t = setInterval(() => {
      const c = clockRef.current
      if (!c.running) return
      const left = Math.max(0, c.remaining - (performance.now() - c.at) / 1000)
      setRemaining(left)
      for (const s of ALERTS) {
        if (left <= s && !alerted.current.has(s) && initial.clock.limitSec > s + 60) {
          alerted.current.add(s)
          setBanner(`还剩 ${s / 60} 分钟`)
          setTimeout(() => setBanner(null), 10_000)
        }
      }
      if (left <= 0) {
        c.running = false
        void timeUp()
      }
    }, 250)
    return () => clearInterval(t)
  }, [timeUp, initial.clock.limitSec])

  const pause = async () => {
    setBusy('pause')
    setActionError(null)
    try {
      await save()
      const p = await pauseMock(id)
      if (p.mock.status === 'submitted') return finish()
      setPaused(true)
      if ('clock' in p) syncClock(p.clock, false)
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  const resume = async () => {
    setBusy('resume')
    setActionError(null)
    try {
      const p = await resumeMock(id)
      if (p.mock.status === 'submitted') return finish()
      if ('items' in p) setItems(p.items as ExamItem[])
      setPaused(false)
      if ('clock' in p) syncClock(p.clock, true)
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const sections = useMemo(() => {
    return initial.mock.sections.map((s, i) => ({ ...s, items: items.filter((it) => it.section === i) }))
  }, [initial.mock.sections, items])
  const withAnswers = items.map((it) => ({ ...it, answer: answers[it.ord] ?? null, flagged: !!flags[it.ord] }))
  const hasText = items.some((it) => it.input.type === 'essay' && answers[it.ord]?.text?.trim() && !answers[it.ord]?.paper)
  const scroller = useRef<HTMLDivElement | null>(null)
  const jump = (ord: number) => {
    const el = document.getElementById(`q-${ord}`)
    if (el && scroller.current) scroller.current.scrollTo({ top: el.offsetTop - 24, behavior: 'smooth' })
  }
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void document.documentElement.requestFullscreen?.().catch(() => {})
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 flex-none items-center gap-3 border-b border-border bg-card px-6">
        <div className="min-w-0 truncate text-sm">
          <span className="font-medium">{course.name}</span>
          <span className="text-muted-foreground"> · 模拟卷 · {LENGTH_NAME[initial.mock.length]}</span>
        </div>
        <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground" aria-live="polite">
          {saveState === 'saving' ? '保存中' : saveState === 'retry' ? '没保存上，稍后再试' : '已保存'}
        </div>
        <div className="ml-3 min-w-[88px] text-right text-[20px] font-semibold tabular-nums" role="timer" aria-label={`剩余 ${minutesText(remaining)}`}>
          {clockText(remaining)}
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="全屏" onPress={fullscreen}>
          <ArrowsExpand className="size-4" />
        </Button>
        <Button size="sm" variant="secondary" isDisabled={paused || !!busy} isPending={busy === 'pause'} onPress={() => void pause()}>
          {busy === 'pause' ? <Spinner aria-hidden /> : <Pause className="size-3.5" />}
          暂停
        </Button>
        <Button size="sm" variant="brand" isDisabled={paused || !!busy} onPress={() => setConfirm(true)}>
          交卷
        </Button>
      </header>
      {(banner || actionError) && (
        <div className={`flex-none border-b border-border px-6 py-2 text-center text-sm ${actionError ? 'text-destructive' : ''}`} role="status">
          {actionError ?? banner}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <div ref={scroller} className="relative min-w-0 flex-1 overflow-y-auto bg-background">
          {/* 暂停时卷面整个藏起来（遮罩盖在外面，不跟着卷面滚动）；继续作答时回到原来看到的地方 */}
          <article className={`mx-auto my-8 max-w-[820px] rounded-xl border border-border bg-card px-12 pt-10 pb-16 ${paused ? 'invisible' : ''}`} aria-hidden={paused || undefined}>
            <div className="mb-8 text-center">
              <h1 className="font-serif text-[22px] font-semibold tracking-wide">{course.name} 模拟卷</h1>
              <p className="mt-1.5 text-sm text-muted-foreground">
                {LENGTH_NAME[initial.mock.length]} · 考试时间 {initial.mock.minutes} 分钟 · 满分 {fmt(initial.mock.totalScore)} 分
              </p>
            </div>
            {sections.map((s, si) => (
              <section key={si} className="mb-8">
                <h2 className="mb-3 font-serif text-[16px] font-semibold">
                  {s.title}
                  <span className="font-normal text-muted-foreground">{sectionNote(s.count, s.total)}</span>
                </h2>
                <ol className="flex flex-col gap-7">
                  {s.items.map((it) => (
                    <li key={it.ord} id={`q-${it.ord}`} className="group">
                      <div className="flex items-start gap-2">
                        <span className="w-6 flex-none pt-[3px] font-serif text-[15px] tabular-nums">{it.no}.</span>
                        <div className="min-w-0 flex-1">
                          <Rich as="div" className="font-serif text-[15px] leading-[2]">
                            {it.stem}
                          </Rich>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {fmt(it.score)} 分{it.ai ? ' · AI 出题' : ''}
                          </div>
                        </div>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={flags[it.ord] ? '取消标记' : '标记，回头再看'}
                          aria-pressed={!!flags[it.ord]}
                          className={flags[it.ord] ? '' : 'opacity-40 group-hover:opacity-100 focus-visible:opacity-100'}
                          onPress={() => toggleFlag(it.ord)}
                        >
                          {flags[it.ord] ? <BookmarkFill className="size-4" /> : <Bookmark className="size-4" />}
                        </Button>
                      </div>
                      <div className="pl-8">
                        <ItemInput label={`${s.title.replace(/[（(].*$/, '')}第 ${it.no} 题`} input={it.input} options={it.options} value={answers[it.ord] ?? null} onChange={(a) => setAnswer(it.ord, a)} disabled={paused} />
                        {it.input.type === 'essay' && <ExamPhotos courseId={course.id} mockId={id} ord={it.ord} disabled={paused} onAttached={() => setAnswer(it.ord, { ...(answers[it.ord] ?? {}), paper: true })} />}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
            <div className="mt-12 flex justify-center">
              <Button variant="secondary" isDisabled={paused || !!busy} onPress={() => setConfirm(true)}>
                检查好了，交卷
              </Button>
            </div>
          </article>
        </div>

        <AnswerCard sections={sections.map((s) => ({ title: s.title, items: s.items.map((it) => ({ ord: it.ord, no: it.no, answered: isAnswered(answers[it.ord]), flagged: !!flags[it.ord] })) }))} onJump={jump} disabled={paused} />

        {paused && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background px-6">
            <div className="flex flex-col items-center gap-3 text-center">
              <p className="text-lg font-semibold">已暂停</p>
              <p className="text-sm text-muted-foreground">
                {/* 和页头的表一致：19:35 写「19 分钟」，不往上凑 */}
                计时停了，还剩 {minutesText(Math.floor(remaining / 60) * 60)}。{pauseText(pauseInfo)}，会记进成绩单。
              </p>
              <div className="mt-2 flex gap-2">
                <Button variant="secondary" isDisabled={busy === 'resume'} onPress={() => navigate(link.mock(course.id))}>
                  离开考场
                </Button>
                <Button isPending={busy === 'resume'} onPress={() => void resume()}>
                  {busy === 'resume' && <Spinner aria-hidden />}
                  继续作答
                </Button>
              </div>
              <p className="text-[13px] text-muted-foreground">离开后在「冲刺」里接着做</p>
            </div>
          </div>
        )}
      </div>

      <AlertDialog isOpen={confirm} isKeyboardDismissDisabled onOpenChange={(o) => !o && busy !== 'submit' && setConfirm(false)} className="data-[size=default]:sm:max-w-[440px]">
        <AlertDialogHeader>
          <AlertDialogTitle>交卷？</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogDescription className="flex flex-col gap-3">
          <p className="text-sm">{submitWarning(withAnswers)}</p>
          {hasText && (
            <div className="flex items-center gap-2">
              <Checkbox className="not-data-selected:border-muted-foreground/75" id="mock-self-grade" isSelected={selfGrade} onChange={setSelfGrade} />
              <Label htmlFor="mock-self-grade" className="min-h-8 text-sm font-normal">大题我自己对照答案打分，不用 AI 判</Label>
            </div>
          )}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <Button variant="outline" isDisabled={busy === 'submit'} onPress={() => setConfirm(false)}>
            再检查一下
          </Button>
          <Button variant="brand" isPending={busy === 'submit'} onPress={() => void doSubmit({ selfGrade })}>
            {busy === 'submit' ? <Spinner aria-hidden /> : null}
            交卷
          </Button>
        </AlertDialogFooter>
      </AlertDialog>
    </div>
  )
}

/** 答题卡：题号格（已答实心、标记带角标、未答空心），点一下跳过去 */
function AnswerCard({
  sections,
  onJump,
  disabled,
}: {
  sections: { title: string; items: { ord: number; no: number; answered: boolean; flagged: boolean }[] }[]
  onJump: (ord: number) => void
  disabled?: boolean
}) {
  const all = sections.flatMap((s) => s.items)
  const answered = all.filter((x) => x.answered).length
  return (
    <aside className="w-[264px] flex-none overflow-y-auto border-l border-border bg-card px-5 py-5" aria-label="答题卡">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold">答题卡</h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          {answered} / {all.length}
        </span>
      </div>
      {sections.map((s, i) => (
        <Fragment key={i}>
          <div className="mt-4 mb-2 truncate text-xs text-muted-foreground" title={s.title}>
            {s.title.replace(/[（(].*$/, '')}
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {s.items.map((x) => (
              <button
                key={x.ord}
                type="button"
                disabled={disabled}
                onClick={() => onJump(x.ord)}
                aria-label={`第 ${x.no} 题，${x.answered ? '已答' : '未答'}${x.flagged ? '，标记了' : ''}`}
                className={`relative flex h-9 items-center justify-center rounded-lg text-[13px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 ${
                  x.answered ? 'bg-foreground text-background' : 'border border-border text-foreground hover:bg-muted/60'
                }`}
              >
                {x.no}
                {x.flagged && <i className={`absolute top-0 right-0 size-0 border-t-[9px] border-l-[9px] border-l-transparent ${x.answered ? 'border-t-background' : 'border-t-foreground'} rounded-tr-lg`} aria-hidden />}
              </button>
            ))}
          </div>
        </Fragment>
      ))}
      <div className="mt-6 flex flex-col gap-1.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-2">
          <i className="size-3 rounded-sm bg-foreground" aria-hidden />
          已答
        </span>
        <span className="flex items-center gap-2">
          <i className="size-3 rounded-sm border border-border" aria-hidden />
          未答
        </span>
        <span className="flex items-center gap-2">
          <i className="relative size-3 rounded-sm border border-border" aria-hidden>
            <i className="absolute top-0 right-0 size-0 border-t-[6px] border-l-[6px] border-t-foreground border-l-transparent" />
          </i>
          标记了
        </span>
      </div>
    </aside>
  )
}
