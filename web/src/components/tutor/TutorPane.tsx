/**
 * AI 助教：挂在一道题上（错题本右栏；练习页做错后「让助教讲这道」换掉中间栏）。
 * - 还没聊时只给「引导我想 / 直接讲」两个按钮；聊起来以后标题栏里切换方式（不重复出现两组）
 * - 快捷追问；有母题时「再来一道同类题」跳练习页出换数题
 * - 流式：正文约 50 ms 刷一次（store.ts）；出错这一条没保存，可以重试
 * - 往年题没有标准答案：模型给的解答标「AI 解答，仅供参考」
 * - remember：「已记下：… 撤销」；追问按钮、记下的话里裸写的公式也渲染（blocks.ts 的 autoMath）
 * - autoSend：对话还空着时自动发一条（练习页「让助教讲这道」）
 * 对话状态在 store.ts（按课程 + 题目一份），换题时流不停，回来接着聊。
 */
import { ArrowLeft, ArrowRight, ClockArrowRotateLeft, PaperPlane } from '@gravity-ui/icons'
import { Badge } from '../ui/badge'
import { ReplyFlag } from '../flag/ReplyFlag'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '../ui/input-group'
import { Spinner } from '../ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type TutorMessage, type TutorMode, type TutorQuick, type TutorSendBody, type TutorThread, TUTOR_MODEL_NOTE, TUTOR_QUICK_LABEL } from '../../api'
import { link, navigate } from '../../lib/router'
import { imeComposing } from '../../lib/ime'
import { Rich } from '../../lib/rich'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { Empty, ErrorState, Loading } from '../ui/states'
import { type TutorConv, type TutorStream, dismissError, loadConv, retryMessage, sendMessage, undoRemember, useTutorConv } from './store'
import { autoMath, clipMathText } from './blocks'
import { TutorText } from './TutorText'

/** 模型解答的标签（往年题没有标准答案；后端提示词里仍让模型写「模型解答，可能有错」，这里统一换成这句） */
const AI_NOTE = 'AI 解答，仅供参考'

const QUICK: TutorQuick[] = ['where_wrong', 'why_step', 'explain_point']
const MODES: { id: TutorMode; label: string }[] = [
  { id: 'guide', label: '引导我想' },
  { id: 'explain', label: '直接讲' },
]

const norm = (s: string) => s.replace(/[\s*_「」『』"“”'：:。.，,、（）()【】>#-]/g, '')
const NOTE = norm(TUTOR_MODEL_NOTE)

/** 「模型解答，可能有错」写在第一行时拿出来做成标签；流式时这一行还没写完就先不显示 */
function splitNote(text: string, streaming = false): { note: boolean; body: string } {
  const t = text.replace(/^\s+/, '')
  const nl = t.indexOf('\n')
  const first = nl < 0 ? t : t.slice(0, nl)
  const f = norm(first)
  if (f === NOTE) return { note: true, body: nl < 0 ? '' : t.slice(nl + 1) }
  if (streaming && nl < 0 && f && NOTE.startsWith(f)) return { note: false, body: '' }
  const i = first.indexOf(TUTOR_MODEL_NOTE)
  if (i >= 0 && i <= 3) return { note: true, body: t.slice(i + TUTOR_MODEL_NOTE.length).replace(/^[*」』"”。.，,：:\s]+/, '') }
  return { note: false, body: text }
}

function yuan(n: number): string {
  if (n <= 0) return '¥0'
  if (n < 0.001) return '不到 ¥0.001'
  return `¥${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`
}

/* ------------------------------ 消息 ------------------------------ */

function StudentBubble({ m }: { m: Pick<TutorMessage, 'text'> }) {
  return (
    <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-muted px-3.5 py-2 text-sm break-words whitespace-pre-wrap">
      <Rich>{autoMath(m.text)}</Rich>
    </div>
  )
}

function TutorHead({ note }: { note?: boolean }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>助教</span>
      {note && (
        <Badge variant="outline">
          {AI_NOTE}
        </Badge>
      )}
    </div>
  )
}

function Refs({ refs, thread }: { refs: string[]; thread: TutorThread | null }) {
  const items = refs.map((r) => thread?.memories.find((m) => m.ref === r)).filter((m): m is NonNullable<typeof m> => !!m)
  if (items.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      {items.slice(0, 2).map((m) => (
        <span key={m.ref} className="inline-flex w-fit max-w-full items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground" title={m.text.replace(/\$/g, '')}>
          <ClockArrowRotateLeft className="size-3 flex-none" />
          <span className="min-w-0 truncate">
            上次记下的：<Rich>{clipMathText(m.text, 28)}</Rich>
          </span>
        </span>
      ))}
    </div>
  )
}

function TutorBubble({
  m,
  asked,
  conv,
  last,
  busy,
  onOption,
}: {
  m: TutorMessage
  /** 这条回复对应的学生消息 */
  asked?: TutorMessage
  conv: TutorConv
  last: boolean
  busy: boolean
  onOption: (text: string) => void
}) {
  const modelAnswer = conv.thread?.question.answerBy === 'model'
  const { note, body } = splitNote(m.text)
  // 往年题、课堂题「直接讲」整道题时给的就是模型的解答：模型忘了写那一行也标上（快捷追问讲的是考点、某一步，不算）
  const tag = modelAnswer && (note || (m.mode === 'explain' && !asked?.quick))
  const r = m.remembered
  const undone = r ? conv.undone.includes(r.id) : false
  const undoing = r ? conv.undoing.includes(r.id) : false
  const options = last && !busy ? (m.meta?.options ?? []).slice(0, 3) : []
  return (
    <div data-flag-message className="flex max-w-full flex-col gap-2">
      <TutorHead note={tag} />
      <TutorText text={body} className="text-sm leading-[1.85]" />
      <ReplyFlag flag={m.flag} seq={m.seq} />
      {m.meta?.refs && m.meta.refs.length > 0 && <Refs refs={m.meta.refs} thread={conv.thread} />}
      {r && (
        <div className={`flex min-w-0 items-baseline gap-2 text-xs ${undone ? 'text-muted-foreground' : ''}`}>
          <span className={`min-w-0 ${undone ? 'line-through' : ''}`}>
            {undone ? '已撤销：' : '已记下：'}
            <Rich>{autoMath(r.text)}</Rich>
          </span>
          {!undone && (
            <Button
              size="xs"
              variant="link"
              isDisabled={undoing}
              className="px-1 text-muted-foreground hover:text-foreground"
              onPress={() => void undoRemember(conv.courseId, conv.questionId, r.id)}
            >
              撤销
            </Button>
          )}
        </div>
      )}
      {options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {options.map((o) => (
            <Button key={o} size="sm" variant="secondary" onPress={() => onOption(o)}>
              <Rich>{autoMath(o)}</Rich>
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

function Streaming({ s, conv }: { s: TutorStream; conv: TutorConv }) {
  const modelAnswer = conv.thread?.question.answerBy === 'model'
  const live = s.phase !== 'error'
  const { note, body } = splitNote(s.text, live)
  const tag = modelAnswer && (note || (s.body.mode === 'explain' && !s.body.quick))
  const err = s.error
  return (
    <>
      <StudentBubble m={s.student} />
      {(s.text || s.phase !== 'error') && (
        <div className="flex max-w-full flex-col gap-2" aria-live="polite" aria-busy={s.phase !== 'error'}>
          <TutorHead note={tag} />
          {body ? (
            <TutorText text={body} streaming={live} className="text-sm leading-[1.85]" />
          ) : (
            <Spinner className="text-muted-foreground" aria-label="助教在写" />
          )}
        </div>
      )}
      {err && (
        <div className="flex flex-col gap-2" role="alert">
          {/* 没接上 AI 不算出错：不写红字和后端原文 */}
          <p className={`text-sm ${err.needKey ? 'text-muted-foreground' : 'text-destructive'}`}>{err.needKey ? '这一句还没发出去：助教要先接上 AI。' : err.error}</p>
          <div className="flex gap-1.5">
            {err.needKey ? (
              <ConnectAiButton variant="secondary" />
            ) : err.budget ? (
              <RaiseBudgetButton onRaised={() => retryMessage(conv.courseId, conv.questionId)} />
            ) : (
              <Button size="sm" variant="secondary" onPress={() => retryMessage(conv.courseId, conv.questionId)}>
                重试
              </Button>
            )}
            <Button size="sm" variant="ghost" onPress={() => dismissError(conv.courseId, conv.questionId)}>
              不发了
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

/* ------------------------------ 整栏 ------------------------------ */

function Frame({ head, children, foot }: { head: ReactNode; children: ReactNode; foot?: ReactNode }) {
  return (
    <Card className="min-h-0 gap-0 overflow-hidden p-0">
      <div className="flex flex-col gap-2 border-b border-border px-4 py-3">{head}</div>
      {children}
      {foot && <div className="flex flex-col gap-2 border-t border-border p-3">{foot}</div>}
    </Card>
  )
}

export function TutorPane({
  courseId,
  questionId,
  source,
  keyMissing,
  autoSend,
  onClose,
  closeLabel = '关闭',
}: {
  courseId: string
  questionId: string
  /** 对话建好之前先用错题本给的出处 */
  source: string
  /** 还没接上 AI */
  keyMissing: boolean
  /** 对话还空着时自动发这一条（练习页「让助教讲这道」） */
  autoSend?: TutorSendBody
  /** 标题栏左边的返回按钮 */
  onClose?: () => void
  closeLabel?: string
}) {
  const conv = useTutorConv(courseId, questionId)
  const [mode, setMode] = useState<TutorMode | null>(autoSend?.mode ?? null)
  const [draft, setDraft] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const autoSent = useRef(false)

  useEffect(() => {
    void loadConv(courseId, questionId)
  }, [courseId, questionId])

  // 自动发第一条：对话取到了、还空着、没在发
  const ready = conv?.load === 'ready' && !!conv.thread
  const isEmpty = !!conv && conv.messages.length === 0 && !conv.stream
  useEffect(() => {
    if (!autoSend || autoSent.current || keyMissing || !ready) return
    autoSent.current = true
    if (isEmpty) void sendMessage(courseId, questionId, autoSend)
  }, [autoSend, ready, isEmpty, keyMissing, courseId, questionId])

  const messages = conv?.messages ?? []
  const stream = conv?.stream ?? null
  const busy = !!stream && stream.phase !== 'error'
  const lastMode = [...messages].reverse().find((m) => m.role === 'student')?.mode ?? null
  const curMode: TutorMode = mode ?? lastMode ?? 'guide'
  const thread = conv?.thread ?? null
  // 往年题用后端的出处（带大题和分值）；课堂题、换数题后端写得长（「换数题：…（程序出的题，答案由程序算）」），用调用方的写法
  const srcText = thread && thread.question.kind === 'past' ? thread.question.source : source

  // 新内容到了：贴着底部时跟着滚
  const contentSize = messages.length * 100000 + (stream?.text.length ?? 0) + (stream?.error ? 1 : 0)
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [contentSize, conv?.load])

  const send = (body: { text?: string; quick?: TutorQuick }, m: TutorMode = curMode) => {
    if (busy || keyMissing) return
    pinned.current = true
    void sendMessage(courseId, questionId, { mode: m, ...body })
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const t = draft.trim()
    if (!t || busy) return
    setDraft('')
    send({ text: t })
  }

  // 还没聊：讲解方式只在正文里给两个按钮，标题栏不再放一组
  const started = messages.length > 0 || !!stream
  const head = (
    <>
      <div className="flex min-h-8 items-center gap-2">
        {onClose && (
          <Button size="sm" variant="ghost" className="-ml-2 text-muted-foreground" onPress={onClose}>
            <ArrowLeft className="size-3.5" />
            {closeLabel}
          </Button>
        )}
        <span className="font-medium">AI 助教</span>
        {started && (
          <ToggleGroup
            variant="outline"
            spacing={0}
            aria-label="讲解方式"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[curMode]}
            onSelectionChange={(k) => setMode(String([...k][0]) as TutorMode)}
            size="sm"
            className="ml-auto"
          >
            {MODES.map((x) => (
              <ToggleGroupItem key={x.id} id={x.id}>
                {x.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <Badge variant="secondary" className="max-w-full">
          <span className="truncate" title={srcText}>
            本题：{srcText}
          </span>
        </Badge>
        {thread?.lesson && thread.question.kind !== 'lesson' && (
          <a href={link.lesson(courseId, { l: thread.lesson.id })} className="max-w-full rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Badge variant="secondary" className="max-w-full cursor-pointer hover:bg-primary hover:text-primary-foreground">
              <span className="truncate" title={`第 ${thread.lesson.no} 课 · ${thread.lesson.title}`}>
                第 {thread.lesson.no} 课 · {thread.lesson.title}
              </span>
            </Badge>
          </a>
        )}
      </div>
    </>
  )

  if (!conv || (conv.load === 'loading' && !thread && messages.length === 0)) {
    return (
      <Frame head={head}>
        <Loading className="flex-1" />
      </Frame>
    )
  }
  if (conv.load === 'error') {
    return (
      <Frame head={head}>
        <ErrorState error={conv.loadError} onRetry={() => void loadConv(courseId, questionId)} className="flex-1" />
      </Frame>
    )
  }

  const empty = messages.length === 0 && !stream
  const variants = thread?.variants ?? []
  const lastTutorSeq = [...messages].reverse().find((m) => m.role === 'tutor')?.seq

  const foot = keyMissing ? (
    <div className="flex items-center gap-3 px-1 py-1 text-sm">
      <span>助教要先接上 AI</span>
      <ConnectAiButton variant="secondary" className="ml-auto" />
    </div>
  ) : (
    <>
      <div className="flex flex-wrap gap-1.5">
        {QUICK.map((q) => (
          <Button key={q} size="sm" variant="secondary" isDisabled={busy} onPress={() => send({ quick: q })}>
            {TUTOR_QUICK_LABEL[q]}
          </Button>
        ))}
        {variants.length > 0 && thread?.pointId && (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => navigate(link.course(courseId, 'learn', { point: thread.pointId, mode: 'practice', family: variants[0].family }))}
          >
            再来一道同类题
            <ArrowRight className="size-3.5" />
          </Button>
        )}
      </div>
      <form onSubmit={submit}>
        <InputGroup className="min-h-9">
          <InputGroupTextarea
            aria-label="问助教"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={busy}
            rows={1}
            className="max-h-32 min-h-8"
            placeholder={curMode === 'guide' ? '说说你的想法，或者问哪一步' : '问这道题的任何地方'}
            maxLength={2000}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || imeComposing(e) || e.shiftKey) return
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }}
          />
          <InputGroupAddon align="inline-end" className="pr-0.5">
            <Button type="submit" size="icon-sm" variant="ghost" aria-label="发送" isDisabled={busy || !draft.trim()}>
              <PaperPlane className="size-4" />
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {thread && thread.costYuan > 0 && <div className="px-1 text-xs text-muted-foreground tabular-nums">这道题的对话 {yuan(thread.costYuan)}</div>}
    </>
  )

  return (
    <Frame head={head} foot={keyMissing && empty ? undefined : foot}>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 py-4"
      >
        {empty ? (
          keyMissing ? (
            <Empty title="助教要先接上 AI" className="m-auto py-0" action={<ConnectAiButton />} />
          ) : (
            <div className="m-auto flex gap-2">
              {MODES.map((x) => (
                <Button
                  key={x.id}
                  variant={x.id === curMode ? 'default' : 'secondary'}
                  onPress={() => {
                    setMode(x.id)
                    send({}, x.id)
                  }}
                >
                  {x.label}
                </Button>
              ))}
            </div>
          )
        ) : (
          <>
            {messages.map((m, i) =>
              m.role === 'student' ? (
                <StudentBubble key={m.seq} m={m} />
              ) : (
                <TutorBubble key={m.seq} m={m} asked={messages[i - 1]?.role === 'student' ? messages[i - 1] : undefined} conv={conv} last={m.seq === lastTutorSeq && !stream} busy={busy || keyMissing} onOption={(t) => send({ text: t })} />
              ),
            )}
            {stream && <Streaming s={stream} conv={conv} />}
          </>
        )}
      </div>
    </Frame>
  )
}
