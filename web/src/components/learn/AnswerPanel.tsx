/**
 * 作答。往年题没有标准答案，先看「答案和思路」再自评；换数题程序判对错。
 * - 往年题：写答案（可以不写）→「看答案和思路」（程序能从题干算的给程序算的步骤；其余 AI 写，标「AI 解答，仅供参考」，
 *   第一次点开时生成并存下）→ 对照着选「做对了 / 做错了 / 完全不会」（grader: self）
 * - 换数题：按格子或按行填答案 →「核对」（程序判，grader: cas），对错都给程序算的步骤；不会写可以直接「不会，看步骤」
 * - 做错了再问错在哪（可以不选，「完全不会」不记错因）；选之前就离开（换题、换考点、去别的页）也照样记一次做错，
 *   这样换数题做错也会进错题本
 * - 把握可以不选（不选按「有点把握」记，界面不显示）
 * 记下后显示跟进动作和新的预计分；做错了可以「让助教讲这道」。换题时由调用方换 key 重置。
 */
import { Camera, Check, Xmark } from '@gravity-ui/icons'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Field, FieldDescription, FieldError, FieldLabel, FieldTitle } from '../ui/field'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { Spinner } from '../ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { type ChangeEvent, type ReactNode, useEffect, useRef, useId, useState } from 'react'
import { useAction } from '../../api/hooks'
import {
  type AnswerSpec, type AttemptInput, type AttemptResult, type Confidence, type ErrorCause, type ScoreForecast, type VerifyResult,
  submitAttempt, variantQuestionId, verifyAnswer,
} from '../../api'
import { Rich } from '../../lib/rich'
import { MatrixInput } from './MatrixInput'
import {
  CAUSES, CAUSE_LABEL, CONFIDENCE, CONF_LABEL, MATRIX_CELL_RULE, NO_IDEA, PHASE_LABEL, answerPrefix, answerRich, cellsFilled, cellsToInput, emptyCells,
  followUpText, inputHint, inputRich, passLine, scoreDelta, scoreSentence,
} from './labels'
import { imeComposing } from '../../lib/ime'
import { LETTERS } from './QuestionCard'
import { SolutionView } from './SolutionView'
import { PhotoGrade, type PhotoConfirmed } from '../photo/PhotoGrade'
import { PhotoResult } from '../photo/PhotoResult'
import { photoAllowed } from '../photo/labels'

export type AnswerTarget =
  | { kind: 'past'; id: string; options?: string[] }
  | { kind: 'variant'; family: string; seed: number; answer: AnswerSpec }

export interface Recorded {
  result: AttemptResult
  correct: boolean
  /** 学生选的把握；没选是 null */
  confidence: Confidence | null
  cause?: ErrorCause
  /** 选了「完全不会」 */
  noIdea?: boolean
  verify?: VerifyResult
}

/** 核算时读不懂输入：让学生改，不算一次作答 */
const FORMAT_ERR = /^(看不懂|没有填写|没有读到)/

/** 「照现在的进度，考试大约 13 分（+2 分）· 及格 60」 */
export function ScoreLine({ now, before, correct, total, className = '' }: { now: ScoreForecast; before?: ScoreForecast | null; correct: boolean; total?: number; className?: string }) {
  const d = scoreDelta(now.expected, before?.expected, correct)
  return (
    <span className={`tabular-nums ${className}`}>
      {scoreSentence(now.expected)}
      {d && <span className="text-muted-foreground">（{d}）</span>}
      {total ? <span className="text-muted-foreground">，及格 {passLine(total)}</span> : null}
    </span>
  )
}

function AnswerBox({ title, tag, children, wrong }: { title: string; tag?: string; children: ReactNode; wrong?: boolean }) {
  return (
    <div className={`min-w-0 rounded-2xl px-4 py-3 ${wrong ? 'border border-destructive/30 bg-destructive/10' : 'bg-muted'}`}>
      <div className={`mb-1 flex items-center gap-2 text-xs ${wrong ? 'text-destructive' : 'text-muted-foreground'}`}>
        {title}
        {tag && (
          <Badge variant="outline">
            {tag}
          </Badge>
        )}
      </div>
      <div className="overflow-x-auto overflow-y-hidden font-serif text-[15px] leading-[1.9]">{children}</div>
    </div>
  )
}

/** 变式题：我的答案 / 正确答案 */
export function VerifyCompare({ spec, family, verify }: { spec: AnswerSpec; family?: string; verify: VerifyResult }) {
  const prefix = answerPrefix(family)
  const mine = inputRich(spec.type, verify.normalized, prefix)
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-2">
      <AnswerBox title="我的答案" wrong={!verify.ok}>
        {mine ? <Rich>{mine}</Rich> : <span className="font-sans text-sm break-all">{verify.normalized || '没写'}</span>}
        {!verify.ok && verify.reason && <p className="mt-1 font-sans text-sm text-destructive">{verify.reason}</p>}
        {verify.ok && verify.reason && <p className="mt-1 font-sans text-sm text-muted-foreground">{verify.reason}</p>}
      </AnswerBox>
      <AnswerBox title="正确答案" tag="程序验算过">
        <Rich>{answerRich(spec, prefix)}</Rich>
      </AnswerBox>
    </div>
  )
}

function ConfidencePick({ value, onChange, disabled }: { value: Confidence | null; onChange: (c: Confidence | null) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      <FieldTitle>
        有多大把握<span className="ml-1 font-normal text-muted-foreground">可以不选</span>
      </FieldTitle>
      <ToggleGroup
        variant="outline"
        spacing={0}
        aria-label="把握"
        size="sm"
        selectionMode="single"
        isDisabled={disabled}
        selectedKeys={value ? [value] : []}
        onSelectionChange={(k) => {
          const v = [...k][0]
          onChange(v ? (String(v) as Confidence) : null)
        }}
        className="w-fit"
      >
        {CONFIDENCE.map(([id, label]) => (
          <ToggleGroupItem key={id} id={id}>
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

function CausePick({ onPick, pending }: { onPick: (c: ErrorCause | undefined, noIdea?: boolean) => void; pending: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      <FieldTitle>
        错在哪<span className="ml-1 font-normal text-muted-foreground">可以不选</span>
      </FieldTitle>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => onPick(undefined, true)}>
          {NO_IDEA}
        </Button>
        {CAUSES.map(([id, label]) => (
          <Button key={id} size="sm" variant="secondary" isDisabled={pending} onPress={() => onPick(id)}>
            {label}
          </Button>
        ))}
        <Button size="sm" variant="ghost" isDisabled={pending} onPress={() => onPick(undefined)}>
          跳过
        </Button>
      </div>
    </div>
  )
}

export function RecordedSummary({ rec, input, before, total }: { rec: Recorded; input?: string; before?: ScoreForecast | null; total?: number }) {
  const { result, correct, confidence, cause, noIdea } = rec
  const st = result.state
  const extra = [confidence && CONF_LABEL[confidence], cause ? CAUSE_LABEL[cause] : noIdea ? NO_IDEA : null].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-col gap-3">
      <div className={`flex items-center gap-2 font-medium ${correct ? '' : 'text-destructive'}`}>
        {correct ? <Check className="size-4" /> : <Xmark className="size-4" />}
        {correct ? '做对了' : '做错了'}
        {extra && <span className="font-normal text-muted-foreground">· {extra}</span>}
      </div>
      {input && !rec.verify && (
        <div className="rounded-2xl bg-muted px-4 py-3 text-sm">
          <div className="mb-0.5 text-xs text-muted-foreground">我的答案</div>
          <p className="break-words whitespace-pre-wrap">{input}</p>
        </div>
      )}
      <ul className="flex flex-col gap-1 text-sm">
        {result.followUps.map((f, i) => (
          <li key={i} className="flex items-center gap-2">
            <i className="size-1.5 flex-none rounded-full bg-foreground" />
            {followUpText(f)}
          </li>
        ))}
        {!result.followUps.some((f) => f.kind === 'park') && (
          <li className="flex items-center gap-2 text-muted-foreground">
            <i className="size-1.5 flex-none rounded-full bg-muted-foreground/50" />
            {PHASE_LABEL[st.phase]}
            {correct && st.phase === 'learning' && st.streak > 0 ? ` · 连对 ${st.streak} 次` : ''}
          </li>
        )}
        <li className="flex items-center gap-2 text-muted-foreground">
          <i className="size-1.5 flex-none rounded-full bg-muted-foreground/50" />
          <ScoreLine now={result.forecast} before={before} correct={correct} total={total} />
        </li>
      </ul>
    </div>
  )
}

type Step = 'answer' | 'judge' | 'cause' | 'done'

export function AnswerPanel({
  courseId,
  pointId,
  target,
  novel,
  before,
  total,
  onRecorded,
  after,
  onAskTutor,
}: {
  courseId: string
  /** 往年题可省（按题目归属补上）；变式题必须给 */
  pointId?: string
  target: AnswerTarget
  novel: boolean
  before?: ScoreForecast | null
  /** 卷面总分（写及格线） */
  total?: number
  onRecorded?: (r: Recorded) => void
  /** 记下之后的按钮（下一题等） */
  after?: (r: Recorded) => ReactNode
  /** 做错之后「让助教讲这道」 */
  onAskTutor?: (r: Recorded) => void
}) {
  const inputId = useId()
  const [started] = useState(() => Date.now())
  const variant = target.kind === 'variant' ? target : null
  const options = target.kind === 'past' ? target.options : undefined
  const hasOptions = !!options && options.length > 0
  const matrixSize = variant?.answer.type === 'matrix' && variant.answer.rows.length > 0 ? { rows: variant.answer.rows.length, cols: variant.answer.rows[0].length } : null

  const [input, setInput] = useState('')
  const [cells, setCells] = useState(() => (matrixSize ? emptyCells(matrixSize.rows, matrixSize.cols) : []))
  const [pick, setPick] = useState<string | null>(null)
  const [conf, setConf] = useState<Confidence | null>(null)
  const [step, setStep] = useState<Step>('answer')
  const [verify, setVerify] = useState<VerifyResult | null>(null)
  const [formatErr, setFormatErr] = useState<string | null>(null)
  const [rec, setRec] = useState<Recorded | null>(null)
  const [showSteps, setShowSteps] = useState(false)
  // 往年题：答案和思路出来了（或者出错了）才让对照自评
  const [solved, setSolved] = useState(false)
  // 拍照交（M2-L）：open 正在拍照判；确认过分后留着结果
  const [photo, setPhoto] = useState<'open' | PhotoConfirmed | null>(null)

  const answerText = hasOptions ? (pick ?? '') : matrixSize ? (cellsFilled(cells) ? cellsToInput(cells) : '') : input.trim()
  const questionId = variant ? variantQuestionId(variant.family, variant.seed) : target.kind === 'past' ? target.id : ''

  const body = (correct: boolean, cause?: ErrorCause, text = answerText): AttemptInput => ({
    questionId,
    pointId,
    correct,
    confidence: conf ?? 'maybe',
    seconds: Math.min(24 * 3600, Math.max(1, Math.round((Date.now() - started) / 1000))),
    novel,
    cause,
    grader: variant ? 'cas' : 'self',
    input: text || undefined,
  })
  const submit = useAction((b: AttemptInput) => submitAttempt(courseId, b))
  const check = useAction((spec: AnswerSpec, s: string) => verifyAnswer(spec, s))

  // 核对、提交在途时挡掉重复触发（连按回车、双击）：pending 是状态，下一次渲染前读不到，所以用 ref；
  // 记下之后也不再接受（组件由调用方换 key 重置）
  const busy = useRef(false)
  const recorded = useRef(false)
  async function exclusive(fn: () => Promise<void>) {
    if (busy.current || recorded.current) return
    busy.current = true
    try {
      await fn()
    } finally {
      busy.current = false
    }
  }

  // 停在「错在哪」时离开：照样记一次做错（不带错因）。卸载时组件已经没了，直接调接口
  const leaveWrong = useRef<(() => AttemptInput) | null>(null)
  useEffect(() => {
    leaveWrong.current = step === 'cause' ? () => body(false) : null
  })
  useEffect(
    () => () => {
      const make = leaveWrong.current
      if (make && !recorded.current && !busy.current) {
        recorded.current = true
        void submitAttempt(courseId, make()).catch(() => {})
      }
    },
    [courseId],
  )

  async function doRecord(correct: boolean, opts: { cause?: ErrorCause; noIdea?: boolean; verify?: VerifyResult; text?: string } = {}) {
    const result = await submit.run(body(correct, opts.cause, opts.text ?? answerText))
    if (!result) return
    recorded.current = true
    const r: Recorded = {
      result,
      correct,
      confidence: conf,
      ...(opts.cause ? { cause: opts.cause } : {}),
      ...(opts.noIdea ? { noIdea: true } : {}),
      ...((opts.verify ?? verify) ? { verify: opts.verify ?? verify ?? undefined } : {}),
    }
    setRec(r)
    setStep('done')
    onRecorded?.(r)
  }

  const record = (correct: boolean, opts?: { cause?: ErrorCause; noIdea?: boolean; text?: string }) => exclusive(() => doRecord(correct, opts))

  const onCheck = () =>
    exclusive(async () => {
      if (!variant || !answerText || step !== 'answer') return
      setFormatErr(null)
      const v = await check.run(variant.answer, answerText)
      if (!v) return
      if (!v.ok && FORMAT_ERR.test(v.reason ?? '')) {
        setFormatErr(v.reason ?? '看不懂这个写法')
        return
      }
      setVerify(v)
      if (v.ok) await doRecord(true, { verify: v })
      else setStep('cause')
    })

  // 换数题核对过的，上面已经有「正确答案」，这里只列步骤
  const solution = (checked = false) => <SolutionView courseId={courseId} questionId={questionId} stepsOnly={checked} />

  /* ------------------------------ 记下之后 ------------------------------ */

  if (step === 'done' && rec) {
    const wrong = !rec.correct
    return (
      <div className="flex flex-col gap-4">
        {variant && rec.verify && <VerifyCompare spec={variant.answer} family={variant.family} verify={rec.verify} />}
        {/* 往年题一直显示答案和思路；换数题做错了显示步骤，做对了可以展开看 */}
        {!variant || wrong || showSteps ? (
          solution(!!variant && !!rec.verify)
        ) : (
          <Button size="sm" variant="ghost" className="-ml-2 w-fit text-muted-foreground" onPress={() => setShowSteps(true)}>
            看步骤
          </Button>
        )}
        {photo && photo !== 'open' && photo.grade.result && <PhotoResult r={photo.grade.result} confirmed score={photo.grade.score} />}
        <RecordedSummary rec={rec} input={variant ? undefined : answerText} before={before} total={total} />
        <div className="flex flex-wrap gap-2">
          {wrong && onAskTutor && <Button onPress={() => onAskTutor(rec)}>让助教讲这道</Button>}
          {after?.(rec)}
        </div>
      </div>
    )
  }

  /* ------------------------------ 作答中 ------------------------------ */

  if (step === 'answer' && photo === 'open') {
    return (
      <PhotoGrade
        courseId={courseId}
        questionId={questionId}
        pointId={pointId}
        started={started}
        onCancel={() => setPhoto(null)}
        onConfirmed={(c) => {
          if (!c.result) return
          recorded.current = true
          const r: Recorded = { result: c.result, correct: c.result.attempt.correct, confidence: null }
          setPhoto(c)
          setRec(r)
          setStep('done')
          onRecorded?.(r)
        }}
      />
    )
  }

  const locked = step !== 'answer'
  const hint = variant ? inputHint(variant.answer.type, variant.family) : null
  const prefix = answerPrefix(variant?.family)
  const preview = variant && !matrixSize && !locked ? inputRich(variant.answer.type, input, prefix) : null
  const multiline = !variant || variant.answer.type === 'independent_set' || variant.answer.type === 'vector_set'

  const descriptionId = `${inputId}-description`
  const fieldProps = {
    id: inputId,
    value: input,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setInput(e.target.value)
      setFormatErr(null)
    },
    disabled: locked,
    'aria-invalid': !!formatErr || undefined,
    'aria-describedby': formatErr || hint?.rule ? descriptionId : undefined,
    maxLength: 2000,
    className: 'font-mono text-sm',
  }

  const answerField = hasOptions ? (
    <div className="flex flex-col gap-1.5">
      <FieldTitle>我的选择</FieldTitle>
      <ToggleGroup
        variant="outline"
        spacing={0}
        aria-label="我的选择"
        selectionMode="single"
        isDisabled={locked}
        selectedKeys={pick ? [pick] : []}
        onSelectionChange={(k) => setPick(k.size ? String([...k][0]) : null)}
        className="w-fit"
      >
        {options!.map((_, i) => (
          <ToggleGroupItem key={i} id={LETTERS[i]} className="min-w-11">
            {LETTERS[i]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  ) : matrixSize ? (
    <div className="flex flex-col gap-1.5">
      <FieldTitle>{prefix ? `${prefix} =` : '答案'}</FieldTitle>
      <div className="overflow-x-auto py-0.5">
        <MatrixInput
          rows={matrixSize.rows}
          cols={matrixSize.cols}
          value={cells}
          onChange={(c) => {
            setCells(c)
            setFormatErr(null)
          }}
          disabled={locked}
          invalid={!!formatErr}
          label={prefix ? `${prefix} 的各个元素` : '答案的各个元素'}
          onEnter={() => void onCheck()}
        />
      </div>
      {formatErr ? <FieldError>{formatErr}</FieldError> : <FieldDescription>{MATRIX_CELL_RULE}</FieldDescription>}
    </div>
  ) : (
    <Field className="gap-1.5" data-invalid={!!formatErr || undefined}>
      <FieldLabel htmlFor={inputId}>
        {variant ? (prefix ? `${prefix} =` : '答案') : '我的答案'}
        {!variant && <span className="ml-1 font-normal text-muted-foreground">可以不写</span>}
      </FieldLabel>
      {multiline ? (
        <Textarea {...fieldProps} rows={3} placeholder={hint?.placeholder || '写最后的结果就行'} />
      ) : (
        <Input
          {...fieldProps}
          placeholder={hint?.placeholder}
          onKeyDown={(e) => {
            // 输入法确认候选词时的回车不算；重复触发由 onCheck 里的 busy 挡掉
            if (e.key === 'Enter' && !imeComposing(e)) void onCheck()
          }}
        />
      )}
      {formatErr ? <FieldError id={descriptionId}>{formatErr}</FieldError> : hint?.rule && <FieldDescription id={descriptionId}>{hint.rule}</FieldDescription>}
    </Field>
  )

  return (
    <div className="flex flex-col gap-4">
      {answerField}

      {preview && (
        <div className="-mt-1 overflow-x-auto overflow-y-hidden rounded-xl bg-muted/60 px-3 py-2 font-serif text-[15px]">
          <Rich>{preview}</Rich>
        </div>
      )}

      {step === 'answer' && <ConfidencePick value={conf} onChange={setConf} />}

      {step === 'answer' && (
        <div className="flex flex-wrap items-center gap-2">
          {variant ? (
            <>
              <Button variant="brand" isDisabled={!answerText} isPending={check.pending || submit.pending} onPress={() => void onCheck()}>
                {(check.pending || submit.pending) && <Spinner />}
                核对
              </Button>
              <Button variant="ghost" isDisabled={check.pending || submit.pending} onPress={() => void record(false, { noIdea: true, text: '' })}>
                不会，看步骤
              </Button>
            </>
          ) : (
            <Button onPress={() => setStep('judge')}>看答案和思路</Button>
          )}
          {photoAllowed(target) && (
            <Button variant="ghost" onPress={() => setPhoto('open')}>
              <Camera className="size-4" />
              拍照交
            </Button>
          )}
        </div>
      )}

      {/* 往年题：先看答案和思路，再对照自评 */}
      {!variant && step !== 'answer' && <SolutionView courseId={courseId} questionId={questionId} onSettled={() => setSolved(true)} />}
      {!variant && step === 'judge' && solved && (
        <div className="flex flex-col gap-1.5">
          <FieldTitle>对照一下，你做对了吗</FieldTitle>
          <div className="flex flex-wrap gap-2">
            <Button isPending={submit.pending} onPress={() => void record(true)}>
              {submit.pending ? <Spinner /> : <Check className="size-4" />}
              做对了
            </Button>
            <Button variant="secondary" isDisabled={submit.pending} onPress={() => setStep('cause')}>
              <Xmark className="size-4" />
              做错了
            </Button>
            <Button variant="secondary" isDisabled={submit.pending} onPress={() => void record(false, { noIdea: true })}>
              {NO_IDEA}
            </Button>
          </div>
        </div>
      )}

      {step === 'cause' && (
        <>
          {variant && verify && (
            <>
              <VerifyCompare spec={variant.answer} family={variant.family} verify={verify} />
              {solution(true)}
            </>
          )}
          <CausePick pending={submit.pending} onPick={(c, noIdea) => void record(false, { cause: c, noIdea })} />
        </>
      )}
    </div>
  )
}
