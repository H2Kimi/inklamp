/**
 * 一节课：中间是开场卡片 → 对话流 → 下课卡片，底部动作栏和输入框；顶上一条是课名和「老师记得你」「视频」两个开关，
 * 侧栏默认收起（对话区占主位），点开关、正文里的「联系前面」、「看视频讲这段」才打开。
 * 由页面按课 id 换 key 重建（换课时状态全部重置）；侧栏开着哪一个由页面管（换课不收起）。
 * shadcn 试点：对话区用 MessageScroller（贴着底部时跟着流式内容走、往上翻了就不拽回来、离开底部时出现「回到最新」按钮），
 * 原来手写的 scrollTop / 贴底判断去掉了；发送、下课、重新上课时主动 scrollToEnd。
 */
import type {} from './contract'
import { ArrowDown, Xmark } from '@gravity-ui/icons'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ApiState } from '../../api/hooks'
import {
  type LessonCheckCard, type LessonFinishWritten, type LessonMemoryRef, type LessonRecapItem, type LessonView, type MemPayload,
  deleteCourseMemory, isLessonNeedKey,
} from '../../api/lesson'
import { getForecast } from '../../api'
import type { Course } from '../../api/types'
import { usesMaterialBasis } from '../course/progress'
import { notifyError } from '../../lib/notify'
import { budgetError } from '../../api/budget'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { ErrorState, Loading } from '../ui/states'
import { AlertDialog, AlertDialogCancel, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport, useMessageScroller,
} from '../ui/message-scroller'
import { Composer } from './Composer'
import { FinishCard } from './FinishCard'
import { MEMORY_KIND_LABEL, aboutMinutes, answerOrAsk, memoryCounts, problemOf } from './labels'
import { MemoryDrawer } from './MemoryDrawer'
import { MemoryPanel, type UpcomingItem } from './MemoryPanel'
import { Opening, type OpeningStart } from './Opening'
import { CheckAnswerBubble, CheckCardView, PendingView, StudentBubble, TutorTurn } from './Turns'
import { useLessonSession } from './useLessonSession'
import { clipCount, useLessonClips } from './useLessonClips'
import { VideoPanel } from './VideoPanel'

/**
 * 下课卡片上的「照现在的进度：a → b 分」：进课堂时取一次预计分，这次下课后再取一次。
 * 按资料估掌握度的课没有分数，不取；进来时已经下过课（刷新）就没有「之前」，不显示；没涨不显示。
 */
function useScoreMove(course: Course, finished: boolean): { from: number; to: number } | null {
  const scored = !usesMaterialBasis(course) && course.counts.points > 0
  const before = useRef<number | null>(null)
  const [move, setMove] = useState<{ from: number; to: number } | null>(null)
  useEffect(() => {
    if (!scored || finished || before.current !== null) return
    const ctl = new AbortController()
    getForecast(course.id, ctl.signal).then((f) => { before.current ??= f.forecast.expected }, () => {})
    return () => ctl.abort()
  }, [course.id, scored, finished])
  useEffect(() => {
    const from = before.current
    if (!scored || !finished || from === null) return
    const ctl = new AbortController()
    getForecast(course.id, ctl.signal).then((f) => {
      const to = f.forecast.expected
      before.current = to
      setMove(Math.round(to) > Math.round(from) ? { from: Math.round(from), to: Math.round(to) } : null)
    }, () => {})
    // 重新上课、接着上：旧的那条收起来，下次下课再算
    return () => {
      ctl.abort()
      setMove(null)
    }
  }, [course.id, scored, finished])
  return move
}

/** 还没开课时，开场回顾按课程表和记忆现拼（开课后用后端给的） */
function localRecap(lesson: LessonView, lessons: LessonView[], memory: MemPayload | undefined): LessonRecapItem[] {
  return lesson.prereqs
    .map((id) => lessons.find((l) => l.id === id))
    .filter((l): l is LessonView => !!l)
    .map((l) => {
      if (l.status === 'skip') return { lessonId: l.id, no: l.no, title: l.title, state: 'skip' as const }
      if (l.status !== 'done') return { lessonId: l.id, no: l.no, title: l.title, state: 'todo' as const, note: l.status === 'doing' ? '没上完' : '还没上' }
      const p = problemOf(l, memory)
      return p ? { lessonId: l.id, no: l.no, title: l.title, state: 'problem' as const, note: p } : { lessonId: l.id, no: l.no, title: l.title, state: 'ok' as const }
    })
}

/** 没开课时右栏的记忆：本课和前置课的课堂记录、易错点等（开课时后端从这些和别的候选里挑） */
function nearbyMemories(lesson: LessonView, lessons: LessonView[], memory: MemPayload | undefined): LessonMemoryRef[] {
  if (!memory) return []
  const ids = new Set([lesson.id, ...lesson.prereqs])
  const no = (id: string | null) => lessons.find((l) => l.id === id)?.no
  return [
    ...memory.lessonLogs
      .filter((l) => ids.has(l.lessonId))
      .map((l) => ({ ref: l.id, id: l.id, kind: 'lesson_log', text: l.summary.join('；'), lessonId: l.lessonId, lessonNo: l.lessonNo ?? no(l.lessonId) })),
    ...memory.facts
      .filter((f) => (f.lessonId && ids.has(f.lessonId)) || f.kind === 'preference' || f.kind === 'notation')
      .map((f) => ({ ref: f.id, id: f.id, kind: f.kind, text: f.text, lessonId: f.lessonId ?? undefined, lessonNo: f.lessonNo ?? no(f.lessonId) })),
    ...memory.questions
      .filter((q) => q.status === 'open' && q.lessonId && ids.has(q.lessonId))
      .map((q) => ({ ref: q.id, id: q.id, kind: 'question', text: q.text, lessonId: q.lessonId ?? undefined, lessonNo: q.lessonNo ?? no(q.lessonId) })),
    ...(memory.clipViews ?? [])
      .filter((v) => ids.has(v.lessonId))
      .map((v) => ({ ref: v.id, id: v.id, kind: 'clip_view', text: v.text, lessonId: v.lessonId, lessonNo: v.lessonNo ?? no(v.lessonId) })),
  ]
}

/** 以前上完的课（没有会话）：从记忆里拼出「记下了」 */
function writtenFromMemory(lessonId: string, memory: MemPayload | undefined): LessonFinishWritten | null {
  if (!memory) return null
  const log = memory.lessonLogs.find((l) => l.lessonId === lessonId)
  return {
    log: log ? { id: log.id, summary: log.summary, performance: log.performance } : null,
    facts: memory.facts.filter((f) => f.lessonId === lessonId).map((f) => ({ id: f.id, kind: f.kind, text: f.text })),
    questions: memory.questions.filter((q) => q.lessonId === lessonId && q.status === 'open').map((q) => ({ id: q.id, text: q.text })),
    answered: [],
    taughtPointIds: [],
    costYuan: 0,
  }
}

export type LessonSide = 'memory' | 'video'

/** 开课前的时长说明：「大约 35 分钟」；没上完的课「上次讲完 2 段，还剩 3 段 · 大约 21 分钟」 */
function startNote(minutes: number | undefined, progress: { total: number; answered: number } | null | undefined): string | null {
  const about = aboutMinutes(minutes)
  if (progress && progress.answered > 0 && progress.answered < progress.total)
    return [`上次讲完 ${progress.answered} 段，还剩 ${progress.total - progress.answered} 段`, about].filter(Boolean).join(' · ')
  return about
}

type LessonRoomProps = Parameters<typeof LessonRoomInner>[0]

/** 滚动由 MessageScrollerProvider 管（autoScroll：贴着底部时跟着新内容走） */
export function LessonRoom(props: LessonRoomProps) {
  return (
    <MessageScrollerProvider autoScroll>
      <LessonRoomInner {...props} />
    </MessageScrollerProvider>
  )
}

function LessonRoomInner({
  course,
  lesson,
  chapter,
  lessons,
  memory,
  needKey,
  side,
  onSide,
  onNeedKey,
  onChanged,
  onOpenLesson,
}: {
  course: Course
  lesson: LessonView
  chapter?: string
  lessons: LessonView[]
  memory: ApiState<MemPayload>
  needKey: boolean
  /** 侧栏开着哪一个；null 收起 */
  side: LessonSide | null
  onSide: (s: LessonSide | null) => void
  onNeedKey: () => void
  /** 课的状态、记忆可能变了（重取课程表和记忆） */
  onChanged: () => void
  onOpenLesson: (lessonId: string) => void
}) {
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const s = useLessonSession(course.id, lesson, {
    onChanged,
    onNeedKey,
    onStopped: (t) => setInput((v) => v || t),
  })
  const { payload, pending } = s
  const session = payload?.session
  const open = session?.status === 'open'
  const streaming = !!pending?.streaming
  const segments = payload?.plan.segments ?? null
  const segIndex = session ? Math.min(session.segment, Math.max(0, (segments?.length ?? 1) - 1)) : 0
  const currentKey = session?.segmentKey ?? segments?.[segIndex]?.key ?? null
  // 整节课还有几段没答过检查（含跳过的、以前没上完的）；旧会话按段落指针算
  const progress = session?.progress
  const unfinished = progress ? progress.total - progress.answered : 0

  const clips = useLessonClips(course.id, lesson.id, !!payload || lesson.hasPlan)
  const [focusRef, setFocusRef] = useState<{ ref: string; n: number } | null>(null)
  const [focusSeg, setFocusSeg] = useState<{ key: string; n: number } | null>(null)
  const [drawer, setDrawer] = useState(false)
  const [undone, setUndone] = useState<Set<string>>(() => new Set())
  const [confirm, setConfirm] = useState<'finish' | 'restart' | null>(null)
  const [doneWritten, setDoneWritten] = useState<LessonFinishWritten | null>(null)
  // 下课那一刻手上的记忆是下课前取的，没有刚写下的条目；等重取回来的新对象才拿来对照下课卡片
  const [memAtFinish, setMemAtFinish] = useState<MemPayload | undefined>()
  const liveMemory = memory.data && memory.data !== memAtFinish ? memory.data : undefined
  const scoreMove = useScoreMove(course, !!payload?.finish)

  /* ---------------- 滚动：跟着新内容走由 MessageScroller 管；自己发了东西就回到底部 ---------------- */
  const scroller = useMessageScroller()
  const toEnd = useCallback(() => {
    scroller.scrollToEnd()
  }, [scroller])

  const lastTutor = useMemo(() => [...(payload?.turns ?? [])].reverse().find((t) => t.role === 'tutor'), [payload?.turns])

  const send = useCallback(
    (body: Parameters<typeof s.send>[0]) => {
      toEnd()
      void s.send(body)
    },
    [s, toEnd],
  )

  const sendInput = () => {
    const t = input.trim()
    if (!t || streaming || !open) return
    setInput('')
    const action = answerOrAsk(t, lastTutor)
    send({ action, text: t, ...(session?.gate?.checkId ? { checkId: session.gate.checkId } : {}) })
  }

  const gate = session?.gate
  const activeCard = open && gate?.status === 'open' && gate.checkId ? payload?.turns.findLast(t => t.checkCard?.checkId === gate.checkId)?.checkCard ?? {
    checkId: gate.checkId, family: '', label: '随堂题', stem: gate.stem ?? '', seed: -1, segmentKey: gate.segmentKey,
    questionId: gate.checkId, pointId: null, answered: false, step: gate.step, inputKind: gate.inputKind,
  } : null
  const onCheck = (card: LessonCheckCard, answer: string, seconds: number) => send({
    action: card.family ? 'check' : 'answer', checkId: card.checkId, ...(card.family ? { answer } : { text: answer }), seconds,
  })
  const focusCheck = () => {
    const field = document.querySelector<HTMLElement>('[data-current-check] input, [data-current-check] textarea')
    field?.scrollIntoView({ block: 'center' })
    field?.focus({ preventScroll: true })
  }

  const undo = async (id: string) => {
    try {
      await deleteCourseMemory(course.id, id)
      setUndone((u) => new Set(u).add(id))
      void memory.reload()
    } catch (e) {
      notifyError(e)
    }
  }

  const doFinish = async () => {
    setConfirm(null)
    const before = memory.data
    try {
      await s.finish()
      setMemAtFinish(before)
      toEnd()
      void memory.reload()
    } catch (e) {
      notifyError(e)
    }
  }

  const doRestart = async () => {
    setConfirm(null)
    toEnd()
    await s.begin(true)
  }

  const showVideo = () => {
    onSide('video')
    if (currentKey) setFocusSeg((f) => ({ key: currentKey, n: (f?.n ?? 0) + 1 }))
  }

  const backToClass = () => {
    scroller.scrollToEnd({ behavior: 'smooth' })
    inputRef.current?.focus()
  }

  /* ---------------- 下一节课 ---------------- */
  const next = useMemo(() => {
    const i = lessons.findIndex((l) => l.id === lesson.id)
    const after = lessons.slice(i + 1)
    return after.find((l) => l.status !== 'done' && l.status !== 'skip') ?? after[0] ?? null
  }, [lessons, lesson.id])

  /* ---------------- 已经撤销 / 删掉的「已记下」（本页撤销的 + 记忆里已经没有的） ---------------- */
  const gone = useMemo(() => {
    const set = new Set(undone)
    const m = memory.data
    if (m) {
      const live = new Set([...m.facts.map((f) => f.id), ...m.questions.map((q) => q.id)])
      for (const t of payload?.turns ?? []) {
        if (t.seq > s.adoptedSeq) continue
        if (t.remembered && !live.has(t.remembered.id)) set.add(t.remembered.id)
        if (t.openQuestion && !live.has(t.openQuestion.id)) set.add(t.openQuestion.id)
      }
    }
    return set
  }, [undone, memory.data, payload?.turns, s.adoptedSeq])

  /* ---------------- 右栏「下课时会记下」 ---------------- */
  const upcoming: UpcomingItem[] = useMemo(() => {
    const out: UpcomingItem[] = []
    for (const t of payload?.turns ?? []) {
      if (t.remembered)
        out.push({ key: t.remembered.id, id: t.remembered.id, label: MEMORY_KIND_LABEL[t.remembered.kind] ?? '记下', text: t.remembered.text, undone: gone.has(t.remembered.id) })
      if (t.openQuestion) out.push({ key: t.openQuestion.id, id: t.openQuestion.id, label: MEMORY_KIND_LABEL.question, text: t.openQuestion.text, undone: gone.has(t.openQuestion.id) })
    }
    return out
  }, [payload?.turns, gone])

  const pendingCheckId = s.pendingBody?.action === 'check' ? s.pendingBody.checkId : undefined
  const family = (checkId: string) => payload?.turns.find((t) => t.checkCard?.checkId === checkId)?.checkCard?.family

  /* ---------------- 中间 ---------------- */
  let center: ReactNode
  let footer: ReactNode = null
  const recapItems = payload ? payload.recap.items : localRecap(lesson, lessons, memory.data)
  const view = payload?.lesson ?? lesson
  // 卡片底部的「开始上课」：还没开课（上完了的课除外）；开了课还没上第一轮
  let start: OpeningStart | undefined
  if (s.load.status === 'idle' && !payload && lesson.status !== 'done')
    start = {
      label: lesson.status === 'doing' ? '接着上课' : '开始上课',
      note: startNote(lesson.minutes, lesson.progress),
      busy: s.openBusy === 'start',
      disabled: needKey,
      // 没接上 AI 不写红字（底部那条「先接上 AI」就够了，审查：同屏只留一处）
      error: s.openError && !isLessonNeedKey(s.openError) ? s.openError.message : null,
      errorAction: budgetError(s.openError) ? <RaiseBudgetButton onRaised={() => void s.begin(false)} /> : null,
      onStart: () => void s.begin(false),
    }
  else if (payload && session?.status === 'open' && payload.turns.length === 0 && !pending)
    start = {
      label: session.resumed ? '接着上课' : '开始上课',
      note: startNote(view.minutes, session.progress),
      busy: false,
      disabled: needKey,
      onStart: () => send({ action: 'start' }),
    }
  const opening = (
    <Opening
      courseId={course.id}
      lesson={view}
      chapter={chapter}
      anchor={payload ? payload.anchor : view.anchor}
      items={recapItems}
      goal={payload ? payload.recap.goal || lesson.goal : lesson.goal}
      memories={payload?.memories}
      live={!!payload}
      start={start}
      onOpenLesson={onOpenLesson}
      onShowMemory={() => onSide('memory')}
      onRecapStale={s.reload}
    />
  )
  // 没接上 AI：整页只在底部说一次（开场卡片、对话里都不再写红字）；接好会回到这节课
  const keyNotice = (
    <div className="flex flex-none items-center gap-3 border-t px-5 py-3">
      <span className="min-w-0 flex-1 text-[15px]">上课要先接上 AI，接好会回到这节课</span>
      <ConnectAiButton />
    </div>
  )

  if (s.load.status === 'loading') center = <Loading className="flex-1" />
  else if (s.load.status === 'error') center = <ErrorState className="flex-1" error={s.load.error} onRetry={() => void s.boot()} />
  else if (!payload) {
    // 没有会话：上完了的课显示记下的内容；其余显示开课
    const written = lesson.status === 'done' ? (doneWritten ?? writtenFromMemory(lesson.id, memory.data)) : null
    center = (
      <>
        <MessageScrollerItem messageId="opening">{opening}</MessageScrollerItem>
        {written && (
          <MessageScrollerItem messageId="finish">
          <FinishCard
            courseId={course.id}
            title={`第 ${lesson.no} 课上完了`}
            written={written}
            memory={liveMemory}
            onChange={setDoneWritten}
            onSaved={memory.reload}
            next={next}
            onNext={() => next && onOpenLesson(next.id)}
            onRestart={() => void s.begin(true)}
            restarting={s.openBusy === 'restart'}
            restartDisabled={needKey && !lesson.hasPlan}
          />
          </MessageScrollerItem>
        )}
      </>
    )
    if (lesson.status !== 'done') footer = needKey || isLessonNeedKey(s.openError) ? keyNotice : null
    else if (s.openError) footer = isLessonNeedKey(s.openError) ? keyNotice : <div className="flex-none border-t p-3 text-sm text-destructive">{s.openError.message}</div>
  } else {
    const turns = payload.turns
    const visible = turns.filter((t) => !(t.role === 'student' && t.action === 'start'))
    center = (
      <>
        <MessageScrollerItem messageId="opening">{opening}</MessageScrollerItem>
        {visible.map((t) => {
          if (t.role === 'student') {
            return (
              <MessageScrollerItem key={t.seq} messageId={`t${t.seq}`}>
                {t.check || t.action === 'check' ? (
                  <CheckAnswerBubble turn={t} family={t.check ? family(t.check.checkId) : undefined} />
                ) : (
                  <StudentBubble text={t.text} />
                )}
              </MessageScrollerItem>
            )
          }
          const prev = turns.find((x) => x.seq === t.seq - 1)
          return (
            <MessageScrollerItem key={t.seq} messageId={`t${t.seq}`}>
            <TutorTurn
              turn={activeCard?.checkId === t.checkCard?.checkId && t.checkCard ? { ...t, checkCard: undefined } :
                activeCard && !activeCard.family && t.gateFor && activeCard.checkId === `Q${t.seq}` && t.text.endsWith(activeCard.stem)
                  ? { ...t, text: t.text.slice(0, -activeCard.stem.length).replace(/单步题 \d+ \/ \d+\s*$/, '').trim() } : t}
              lessonNo={lesson.no}
              memories={payload.memories}
              excerpts={payload.excerpts}
              showJudge={prev?.action === 'answer' && !prev.check}
              isLast={t === lastTutor && open && !pending}
              busy={streaming || !open || needKey}
              undone={!!t.remembered && gone.has(t.remembered.id)}
              onRef={(ref) => {
                onSide('memory')
                setFocusRef((f) => ({ ref, n: (f?.n ?? 0) + 1 }))
              }}
              onOption={(o) => send({ action: 'answer', text: o, ...(gate?.checkId ? { checkId: gate.checkId } : {}) })}
              onUndo={() => t.remembered && void undo(t.remembered.id)}
              onCheck={onCheck}
              pendingCheckId={pending ? pendingCheckId : undefined}
            />
            </MessageScrollerItem>
          )
        })}
        {activeCard && !pending && (
          <MessageScrollerItem messageId={`current-${activeCard.checkId}`}>
            <div data-current-check className="max-w-[92%]">
              <CheckCardView key={activeCard.checkId} card={activeCard} active disabled={needKey}
                onReport={() => send({ action: 'ask', text: '这题有问题', checkId: activeCard.checkId })}
                onSubmit={(answer, seconds) => onCheck(activeCard, answer, seconds)} />
            </div>
          </MessageScrollerItem>
        )}
        {pending && (
          <MessageScrollerItem messageId="pending" className="flex flex-col gap-6">
            <PendingView
              p={pending}
              family={pending.student?.check ? family(pending.student.check.checkId) : undefined}
              hideStudent={pending.studentText === '开始上课' && !pending.student?.check}
              onRetry={s.retry}
              onDismiss={s.dismiss}
            />
            {pending.check && (
              <div className="max-w-[92%]">
                <CheckCardView card={pending.check} disabled onSubmit={() => {}} />
              </div>
            )}
          </MessageScrollerItem>
        )}
        {payload.finish && (
          <MessageScrollerItem messageId="finish">
          <FinishCard
            courseId={course.id}
            title={unfinished > 0 ? '下课了，这节课还没上完' : '下课了'}
            written={payload.finish}
            memory={liveMemory}
            onChange={s.setFinish}
            onSaved={memory.reload}
            next={next}
            onNext={() => next && onOpenLesson(next.id)}
            onRestart={() => void s.begin(true)}
            restarting={s.openBusy === 'restart'}
            left={unfinished}
            unpassed={progress?.unpassed}
            scoreMove={scoreMove}
            onResume={() => void s.begin(false)}
            resuming={s.openBusy === 'start'}
          />
          </MessageScrollerItem>
        )}
      </>
    )
    // 没接上 AI：会话开着就在底部说（开了课还没上第一轮、开课按钮灰着时也要说，不然只剩一个灰按钮）；
    // 开了课还没上第一轮：开课按钮在开场卡片里，先不出动作栏和输入框
    if (open && needKey) footer = keyNotice
    else if (open && (turns.length > 0 || pending))
      footer = (
        <Composer
          segIndex={segIndex}
          segCount={segments?.length ?? 0}
          segTitle={segments?.[segIndex]?.title ?? ''}
          segReviewed={!!currentKey && !!payload?.scripted?.includes(currentKey)}
          resumed={!!session.resumed}
          costYuan={session.costYuan}
          ended={session.end}
          gate={session.gate}
          streaming={streaming}
          disabled={turns.length === 0}
          value={input}
          onChange={setInput}
          onSend={sendInput}
          onStop={s.stop}
          onPractice={focusCheck}
          onAction={(a) => send({ action: a, ...(gate?.checkId ? { checkId: gate.checkId } : {}) })}
          onVideo={showVideo}
          onFinish={() => (session.end || (session.progress && session.progress.answered >= session.progress.total) ? void doFinish() : setConfirm('finish'))}
          onRestart={() => setConfirm('restart')}
          finishing={s.finishing}
          inputRef={inputRef}
        />
      )
  }

  const left = segments ? segments.length - segIndex - 1 : 0
  const finishText = progress
    ? unfinished > 0
      ? `还有 ${unfinished} 段没讲完${progress.skipped ? `（含跳过的 ${progress.skipped} 段）` : ''}。下次进这节课接着讲，课程表上会标「没上完」。`
      : '这节课的每一段都讲完了。'
    : left > 0
      ? `还有 ${left} 段没讲。`
      : '这一段还没讲完。'
  const total = memory.data ? memoryCounts(memory.data).total : undefined
  const videoCount = clips.data ? clipCount(clips.data) : 0

  return (
    <>
      <Card className="min-h-0 gap-0 py-0">
        <div className="flex flex-none items-center gap-2 border-b py-1.5 pr-2 pl-5">
          <span className="min-w-0 truncate text-sm text-muted-foreground" title={`第 ${lesson.no} 课 · ${lesson.title}`}>
            第 {lesson.no} 课 · {lesson.title}
          </span>
          <div className="ml-auto flex flex-none gap-1">
            <Button size="sm" variant={side === 'memory' ? 'secondary' : 'ghost'} aria-pressed={side === 'memory'} onPress={() => onSide(side === 'memory' ? null : 'memory')}>
              老师记得你
            </Button>
            <Button size="sm" variant={side === 'video' ? 'secondary' : 'ghost'} aria-pressed={side === 'video'} onPress={() => onSide(side === 'video' ? null : 'video')}>
              视频{videoCount ? ` ${videoCount}` : ''}
            </Button>
          </div>
        </div>
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport>
            <MessageScrollerContent className="px-6 py-5">{center}</MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton>
            <ArrowDown />
            <span className="sr-only">回到最新</span>
          </MessageScrollerButton>
        </MessageScroller>
        {footer}
      </Card>

      {side && (
        <Card className="min-h-0 gap-0 py-0">
          <div className="flex flex-none items-center gap-2 border-b py-1.5 pr-2 pl-4">
            <span className="text-sm font-medium">{side === 'memory' ? '老师记得你' : '视频'}</span>
            <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="收起" onPress={() => onSide(null)}>
              <Xmark />
            </Button>
          </div>
          <div className={`min-h-0 flex-1 overflow-auto px-4 pt-2 pb-4 ${side === 'memory' ? '' : 'hidden'}`}>
            <MemoryPanel
              memories={payload ? payload.memories : nearbyMemories(lesson, lessons, memory.data)}
              live={!!payload && !payload.finish}
              focus={focusRef}
              upcoming={upcoming}
              total={total}
              onOpenAll={() => setDrawer(true)}
            />
          </div>
          <div className={`min-h-0 flex-1 overflow-auto px-4 pt-3 pb-4 ${side === 'video' ? '' : 'hidden'}`}>
            {payload || lesson.hasPlan ? (
              <VideoPanel clips={clips} segments={segments} currentKey={open ? currentKey : null} focus={focusSeg} onReturn={backToClass} />
            ) : (
              <p className="py-2 text-sm text-muted-foreground">开始上课后，这里按段放讲这一段的视频</p>
            )}
          </div>
        </Card>
      )}

      <MemoryDrawer courseId={course.id} memory={memory} isOpen={drawer} onOpenChange={setDrawer} />

      <AlertDialog isKeyboardDismissDisabled isOpen={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)} className="sm:max-w-[400px]">
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm === 'restart' ? '重新上这节课？' : '现在下课？'}</AlertDialogTitle>
          <AlertDialogDescription>{confirm === 'restart' ? '这次的对话不再接着上，已经记下的不受影响。' : finishText}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <Button onPress={() => void (confirm === 'restart' ? doRestart() : doFinish())}>{confirm === 'restart' ? '重新上' : '下课'}</Button>
        </AlertDialogFooter>
      </AlertDialog>
    </>
  )
}
