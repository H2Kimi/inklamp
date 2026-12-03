/**
 * 对话流里的一轮：老师的正文 + 联系前面 / 出处 / 判分 / 快捷回答 / 检查题卡片 / 已记下；学生的话；
 * 正在流式的一轮（正文节流渲染、出错显示后端的中文错误和「重试」）。
 * 颜色：红色只给出错（请求失败）；答错用 ✗ 图标和正常字色。
 * shadcn 试点：一轮用 Message（学生在右 align="end"，老师在左），学生的话用 Bubble，老师的正文用 ghost Bubble（不加底色）。
 */
import { ClockArrowRotateLeft, Check, Minus, Xmark } from '@gravity-ui/icons'
import { useId, useRef, useState } from 'react'
import { budgetError } from '../../api/budget'
import { errorMessage } from '../../api/client'
import { isLessonNeedKey, type LessonGradeSource, type LessonCheckCard, type LessonMemoryRef, type LessonTurn } from '../../api/lesson'
import { imeComposing } from '../../lib/ime'
import { Rich } from '../../lib/rich'
import { answerPrefix, inputHint, inputRich } from '../learn/labels'
import { familyAnswerType, refText } from './labels'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { TutorText } from '../tutor/TutorText'
import { ReplyFlag } from '../flag/ReplyFlag'
import { Badge } from '../ui/badge'
import { Bubble, BubbleContent } from '../ui/bubble'
import { Button } from '../ui/button'
import { Field, FieldDescription, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { Message, MessageContent, MessageHeader } from '../ui/message'
import { Spinner } from '../ui/spinner'
import { Textarea } from '../ui/textarea'

/* ------------------------------ 学生 ------------------------------ */

export function StudentBubble({ text, faded }: { text: string; faded?: boolean }) {
  return (
    <Message align="end">
      <MessageContent>
        <Bubble variant="secondary" align="end" className={`max-w-[75%] ${faded ? 'opacity-60' : ''}`}>
          <BubbleContent className="px-4 text-[15px] whitespace-pre-wrap">{text}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

function GradeSource({ source }: { source?: LessonGradeSource }) {
  return source && <span className="text-muted-foreground">· {source === 'program' ? '程序判' : '老师判'}</span>
}

/** 学生提交检查题：我的答案 + 对不对（程序判的） */
export function CheckAnswerBubble({ turn, family }: { turn: LessonTurn; family?: string }) {
  const [reveal, setReveal] = useState(false)
  const c = turn.check
  const type = family ? familyAnswerType(family) : 'text'
  const prefix = answerPrefix(family)
  const mine = c ? inputRich(type, c.normalized, prefix) : null
  return (
    <Message align="end">
      <MessageContent>
        <Bubble variant="secondary" align="end">
          <BubbleContent className="flex flex-col gap-1.5 px-4 py-2.5">
      <div className="overflow-x-auto overflow-y-hidden font-serif text-[15px]">
        {mine ? <Rich>{mine}</Rich> : <span className="font-sans break-all whitespace-pre-wrap">{turn.text}</span>}
      </div>
      {c?.voided && <span className="text-sm text-muted-foreground">这题已作废</span>}
      {c && !c.voided && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
          {c.correct ? <Check className="size-4 flex-none" /> : <Xmark className="size-4 flex-none" />}
          <span>{c.correct ? '对' : '不对'}</span>
          <GradeSource source={c.source ?? (family ? 'program' : undefined)} />
          {c.reason && <span className="text-muted-foreground">（{c.reason}）</span>}
        </div>
      )}
      {c && !c.voided && !c.correct && c.expected &&
        (reveal ? (
          <div className="flex flex-wrap items-baseline gap-x-1.5 text-sm text-muted-foreground">
            <span className="flex-none">正确答案</span>
            <Rich className="overflow-x-auto font-serif text-[15px] text-foreground">{c.expected}</Rich>
          </div>
        ) : (
          <button type="button" onClick={() => setReveal(true)} className="w-fit text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            看正确答案
          </button>
        ))}
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

/* ------------------------------ 检查题卡片 ------------------------------ */

export function CheckCardView({
  card,
  disabled,
  submitted,
  onSubmit,
  onReport,
  active = false,
}: {
  active?: boolean
  onReport?: () => void
  card: LessonCheckCard
  disabled: boolean
  /** 刚提交、这一轮还在进行：先收起输入框 */
  submitted?: boolean
  onSubmit: (answer: string, seconds: number) => void
}) {
  const id = useId()
  const [shown] = useState(() => Date.now())
  const [input, setInput] = useState('')
  const sent = useRef(false)
  const type = card.inputKind ?? familyAnswerType(card.family)
  const prefix = card.step ? '' : answerPrefix(card.family)
  const hint = card.step && (type === 'scalar' || type === 'choice') ?
    { placeholder: type === 'choice' ? '填写选项字母' : '填写这一步的结果', rule: '' } : inputHint(type, card.family)
  const preview = inputRich(type, input, prefix)
  const multiline = type === 'matrix' || type === 'independent_set' || type === 'vector_set'
  const answering = active && !submitted

  const submit = () => {
    const a = input.trim()
    if (!a || disabled || sent.current) return
    sent.current = true
    onSubmit(a, Math.max(1, Math.round((Date.now() - shown) / 1000)))
    setTimeout(() => {
      sent.current = false
    }, 500)
    setInput('')
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border px-5 py-4">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{card.step ? `单步题 ${card.step.index} / ${card.step.total}` : '检查题'}{card.family && ` · ${card.label}`}</span>
        {onReport && <Button size="sm" variant="ghost" className="ml-auto text-xs text-muted-foreground" isDisabled={disabled} onPress={onReport}>这题有问题</Button>}
        {card.answered && card.correct !== undefined && (
          <Badge variant="secondary">
            {card.correct ? <Check data-icon="inline-start" /> : <Xmark data-icon="inline-start" />}
            {card.correct ? '做对了' : '做错了'}
          </Badge>
        )}
      </div>
      {card.anchor === 'variant' && <p className="text-sm text-muted-foreground">和开场那道同款，换了数字</p>}
      <Rich as="div" className="overflow-x-auto overflow-y-hidden font-serif text-[15px] leading-[1.9]">
        {card.stem}
      </Rich>
      {answering ? (
        <>
          <Field data-disabled={disabled || undefined} className="gap-1.5">
            <FieldLabel htmlFor={id}>{prefix ? `${prefix} =` : '答案'}</FieldLabel>
            {multiline ? (
              <Textarea
                id={id}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={2000}
                disabled={disabled}
                rows={3}
                placeholder={hint.placeholder}
                className="font-mono"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !imeComposing(e)) {
                    e.preventDefault()
                    submit()
                  }
                }}
              />
            ) : (
              <Input
                id={id}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={2000}
                disabled={disabled}
                placeholder={hint.placeholder}
                className="font-mono"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !imeComposing(e)) submit()
                }}
              />
            )}
            {hint.rule && <FieldDescription>{hint.rule}</FieldDescription>}
          </Field>
          {preview && (
            <div className="-mt-1 overflow-x-auto overflow-y-hidden rounded-lg bg-muted px-3 py-2 font-serif text-[15px]">
              <Rich>{preview}</Rich>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button size="sm" isDisabled={disabled || !input.trim()} onPress={submit}>
              提交
            </Button>
          </div>
        </>
      ) : null}
    </div>
  )
}

/* ------------------------------ 老师 ------------------------------ */

/** 正文里提到的一条记忆：「联系前面：第 4 课」「上次你在这里卡住过」；指向这节课自己以前记下的写「接着上次这节课」 */
function refLabel(m: LessonMemoryRef | undefined, currentNo?: number): string {
  return m ? refText(m.kind, m.lessonNo, currentNo) : '联系前面'
}

/** 老师正文的字号行高（分块渲染和错题本助教共用 TutorText） */
const TEXT = 'text-[15px] leading-[1.9]'

const JUDGE: Record<'correct' | 'wrong' | 'partial', string> = { correct: '对', wrong: '不对', partial: '部分对' }

/** 判分的图标：对 ✓、不对 ✗、部分对用中性的一横（不用 ✗，免得以为判错了） */
function JudgeIcon({ judge }: { judge: 'correct' | 'wrong' | 'partial' }) {
  if (judge === 'correct') return <Check className="size-4" />
  if (judge === 'wrong') return <Xmark className="size-4" />
  return <Minus className="size-4" />
}

export function TutorTurn({
  turn,
  lessonNo,
  memories,
  excerpts,
  showJudge,
  isLast,
  busy,
  undone,
  onRef,
  onOption,
  onUndo,
  onCheck,
  pendingCheckId,
}: {
  pendingCheckId?: string
  turn: LessonTurn
  /** 现在这节课是第几课（「联系前面」指向这节课自己时换说法） */
  lessonNo?: number
  memories: LessonMemoryRef[]
  excerpts?: { ref: string; source: string }[]
  /** 上一轮学生是在回答问题（只有这时显示「助教判」） */
  showJudge: boolean
  isLast: boolean
  /** 有一轮正在进行（快捷回答、检查题先不能点） */
  busy: boolean
  undone: boolean
  onRef: (ref: string) => void
  onOption: (text: string) => void
  onUndo: () => void
  onCheck: (card: LessonCheckCard, answer: string, seconds: number) => void
}) {
  const meta = turn.meta
  // 同一句「联系前面：第 4 课」只出一个
  const refs = [...new Map((meta?.refs ?? []).map((r) => [refLabel(memories.find((m) => m.ref === r), lessonNo), r])).entries()]
  const cites = (meta?.cites ?? []).map((c) => excerpts?.find((x) => x.ref === c)).filter((x): x is { ref: string; source: string } => !!x)
  const judge = showJudge && meta?.judge ? meta.judge : null
  return (
    <Message data-flag-message data-classroom-turn>
      <MessageContent className="max-w-[92%] gap-2">
      <MessageHeader className="gap-2 px-0">
        {turn.gateFor ? '老师 · 这一段的检查题' : '老师'}
      </MessageHeader>
      {judge && (
        <span className="flex items-center gap-1 text-sm">
          <JudgeIcon judge={judge} />
          {JUDGE[judge]} <GradeSource source={meta?.source} />
        </span>
      )}
      <Bubble variant="ghost" className="w-full">
        <BubbleContent className="w-full overflow-visible">
          <TutorText text={turn.text} verified={turn.verified ?? []} className={TEXT} />
        </BubbleContent>
      </Bubble>
      <ReplyFlag flag={turn.flag} seq={turn.seq} />
      {(refs.length > 0 || cites.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {refs.map(([label, r]) => (
            <Badge
              key={r}
              variant="secondary"
              className="text-muted-foreground hover:text-foreground"
              render={(props) => (
                <button {...props} type="button" onClick={() => onRef(r)}>
                  <ClockArrowRotateLeft data-icon="inline-start" />
                  {label}
                </button>
              )}
            />
          ))}
          {cites.map((c) => (
            <Badge key={c.ref} variant="secondary" className="font-normal text-muted-foreground">
              出处：{c.source}
            </Badge>
          ))}
        </div>
      )}
      {turn.checkCard && (
        <CheckCardView
          card={turn.checkCard}
          disabled={busy}
          submitted={pendingCheckId === turn.checkCard.checkId}
          onSubmit={(a, s) => onCheck(turn.checkCard!, a, s)}
        />
      )}
      {isLast && !busy && meta && meta.options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {meta.options.map((o) => (
            <Button key={o} size="sm" variant="secondary" onPress={() => onOption(o)}>
              <Rich>{o}</Rich>
            </Button>
          ))}
        </div>
      )}
      {turn.remembered && (
        <div className={`flex items-baseline gap-1.5 text-xs text-muted-foreground ${undone ? 'line-through' : ''}`}>
          <span className="min-w-0">
            已记下：<Rich>{turn.remembered.text}</Rich>
          </span>
          {!undone && (
            <button type="button" onClick={onUndo} className="flex-none underline-offset-4 hover:text-foreground hover:underline">
              撤销
            </button>
          )}
        </div>
      )}
      {turn.openQuestion && (
        <div className="text-xs text-muted-foreground">
          记下问题：<Rich>{turn.openQuestion.text}</Rich>
        </div>
      )}
      </MessageContent>
    </Message>
  )
}

/* ------------------------------ 进行中的一轮 ------------------------------ */

export interface PendingTurn {
  /** 乐观显示的学生原话（next / hint 等是按钮文字） */
  studentText: string
  student?: LessonTurn
  /** 已经收到的老师正文（节流后） */
  text: string
  check?: LessonCheckCard
  error?: unknown
  streaming: boolean
}

export function PendingView({
  p,
  family,
  hideStudent,
  onRetry,
  onDismiss,
}: {
  p: PendingTurn
  family?: string
  hideStudent?: boolean
  onRetry: () => void
  onDismiss: () => void
}) {
  const st = p.student
  return (
    <>
      {!hideStudent &&
        (st?.check ? <CheckAnswerBubble turn={st} family={family} /> : <StudentBubble text={st?.text ?? p.studentText} faded={!!p.error} />)}
      <Message data-classroom-turn aria-live="polite" aria-busy={p.streaming}>
        <MessageContent className="max-w-[92%] gap-2">
        <MessageHeader className="px-0">老师</MessageHeader>
        {p.text ? (
          <Bubble variant="ghost" className="w-full">
            <BubbleContent className="w-full overflow-visible">
              <TutorText text={p.text} streaming={p.streaming} className={TEXT} />
            </BubbleContent>
          </Bubble>
        ) : p.streaming ? (
          <span className="flex h-[28px] items-center gap-2 text-muted-foreground" role="status" aria-label="老师正在想">
            <Spinner aria-hidden />
          </span>
        ) : null}
        {p.error !== undefined &&
          (isLessonNeedKey(p.error) ? (
            // 没接上 AI 不是出错：不写红字，底部那条「先接上 AI」带按钮（同屏只留一处）
            <div className="flex flex-wrap items-center gap-2 pt-1" role="status">
              <span className="text-sm text-muted-foreground">这一句还没发出去：上课要先接上 AI。</span>
              <Button size="sm" variant="ghost" onPress={onDismiss}>
                不发了
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-1" role="alert">
              <span className="text-sm text-destructive">{errorMessage(p.error)}</span>
              {budgetError(p.error) ? (
                <RaiseBudgetButton onRaised={onRetry} />
              ) : (
                <Button size="sm" variant="secondary" onPress={onRetry}>
                  重试
                </Button>
              )}
              <Button size="sm" variant="ghost" onPress={onDismiss}>
                取消
              </Button>
            </div>
          ))}
        </MessageContent>
      </Message>
    </>
  )
}
