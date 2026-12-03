/**
 * 逐题复盘：题目、我的答案、参考答案（程序算的 / AI 给的，标明来源）、判分（AI 判的每条要点带学生原文作证据）、
 * 打分（自评、改 AI 的分）、「看答案和思路」（复用练习页的，换数题和认得出的往年题是程序算的步骤）、「让助教讲」。
 */
import { Check, Minus, Xmark } from '@gravity-ui/icons'
import { type ReactNode, useState } from 'react'
import type { MockPayload, ReviewItem } from '../../api/mock'
import { answerPrefix, answerRich, inputRich } from '../learn/labels'
import { QuestionBody } from '../learn/QuestionCard'
import { SolutionView } from '../learn/SolutionView'
import { TutorText } from '../tutor/TutorText'
import { MockPhotoGrade } from '../photo/MockPhotoGrade'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader } from '../ui/card'
import { NumberField } from '../ui/number-field'
import { Spinner } from '../ui/spinner'
import { Rich } from '../../lib/rich'
import { LETTERS, answerLine, fmt, gradeBy, gradeText, keyTag, sourceText } from './labels'

function Box({ title, tag, wrong, children }: { title: string; tag?: ReactNode; wrong?: boolean; children: ReactNode }) {
  return (
    <div className={`min-w-0 rounded-2xl px-4 py-3 ${wrong ? 'border border-destructive/30 bg-destructive/10' : 'bg-muted'}`}>
      <div className={`mb-1 flex items-center gap-2 text-xs ${wrong ? 'text-destructive' : 'text-muted-foreground'}`}>
        {title}
        {tag}
      </div>
      {children}
    </div>
  )
}

/** 填空答案画成公式：已经带 $ 的照原样；有汉字的当普通文字；其余整个当公式 */
function blankRich(b: string): string {
  if (b.includes('$')) return b
  if (/[一-鿿]/.test(b)) return b
  return `$${b}$`
}

/** 参考答案正文 */
function KeyBody({ it }: { it: ReviewItem }) {
  const k = it.key
  if (!k || !(k.reference?.trim() || k.choice?.length || k.blank?.length || k.spec)) return <p className="text-sm text-muted-foreground">没有参考答案，可对照课本自评。</p>
  if (k.choice?.length) return <p className="font-serif text-[15px]">{k.choice.join('、')}</p>
  if (k.spec && k.gradeBy === 'program') {
    return (
      <div className="overflow-x-auto overflow-y-hidden font-serif text-[15px] leading-[1.9]">
        <Rich>{answerRich(k.spec, answerPrefix(it.family))}</Rich>
      </div>
    )
  }
  if (k.gradeBy === 'match' && k.blank?.length) {
    return (
      <div className="font-serif text-[15px] leading-[1.9]">
        <Rich>{blankRich(k.blank[0])}</Rich>
        {/* 别的写法也按公式画（「$-13.5$」「C^c∪A^cB^c」不露原始写法） */}
        {k.blank.length > 1 && (
          <span className="ml-2 font-sans text-xs text-muted-foreground">
            也认：<Rich>{k.blank.slice(1).map(blankRich).join('、')}</Rich>
          </span>
        )}
      </div>
    )
  }
  return <TutorText text={k.reference ?? ''} className="text-[14.5px] leading-[1.85]" />
}

/** 我的答案 */
function MineBody({ it }: { it: ReviewItem }) {
  const a = it.answer
  const g = it.grade
  if (!g?.answered) return <p className="text-sm text-muted-foreground">没答</p>
  if (a?.paper) return <p className="text-sm">在纸上做的{a.text ? '：' : ''}{a.text && <span className="whitespace-pre-wrap">{a.text}</span>}</p>
  if (a?.choice?.length) return <p className="font-serif text-[15px]">{a.choice.join('、')}</p>
  const line = answerLine(a)
  const rich = it.key?.spec ? inputRich(it.key.spec.type, g.normalized || line, answerPrefix(it.family)) : null
  if (rich)
    return (
      <div className="overflow-x-auto overflow-y-hidden font-serif text-[15px] leading-[1.9]">
        <Rich>{rich}</Rich>
      </div>
    )
  return <p className="text-[15px] break-words whitespace-pre-wrap">{line}</p>
}

/** 按要点给的分：每条得分、学生原文证据 */
function RubricList({ it }: { it: ReviewItem }) {
  const pts = it.grade?.points
  if (!pts?.length) return null
  return (
    <ol className="flex flex-col gap-2">
      {pts.map((p, i) => (
        <li key={i} className="flex gap-3 text-sm">
          <span className="w-12 flex-none text-right tabular-nums">
            {fmt(p.got)} / {fmt(p.max)}
          </span>
          <div className="min-w-0 flex-1">
            <TutorText text={p.text} />
            {p.evidence && <TutorText text={`「${p.evidence}」`} className="mt-0.5 border-l-2 border-border pl-2 text-[13px] text-muted-foreground" />}
            {p.note && p.got < p.max && <TutorText text={p.note} className="mt-0.5 text-[13px] text-muted-foreground" />}
          </div>
        </li>
      ))}
    </ol>
  )
}

/** 自评、改分 */
function ScoreEditor({ it, pending, onScore }: { it: ReviewItem; pending: boolean; onScore: (score: number) => void }) {
  const g = it.grade!
  const self = g.status === 'pending_self' || g.status === 'pending_ai'
  const [manual, setManual] = useState<number>()
  const score = Math.min(g.max, Math.max(0, manual ?? (self ? g.max : g.score)))
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm">{self ? '自己打分' : '觉得判得不对，可以改'}</span>
      {self && (
        <>
          <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => onScore(g.max)}>
            满分
          </Button>
          <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => onScore(Math.round(g.max) / 2)}>
            一半
          </Button>
          <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => onScore(0)}>
            0 分
          </Button>
        </>
      )}
      <NumberField
        aria-label="分数"
        value={score}
        minValue={0}
        maxValue={g.max}
        step={0.5}
        onChange={(x) => Number.isFinite(x) && setManual(Math.min(g.max, Math.max(0, x)))}
        className="w-32"
      />
      <span className="text-sm text-muted-foreground">/ {fmt(g.max)}</span>
      <Button size="sm" isPending={pending} onPress={() => onScore(score)}>
        {pending && <Spinner aria-hidden />}
        {self ? '就这个分' : g.status === 'ai' && score === g.score ? '确认' : '改分'}
      </Button>
    </div>
  )
}

export function ReviewCard({
  it,
  courseId,
  sectionTitle,
  aiGrading,
  pending,
  onScore,
  onTutor,
  photo,
}: {
  it: ReviewItem
  courseId: string
  sectionTitle: string
  aiGrading: boolean
  pending: boolean
  onScore: (score: number) => void
  onTutor: () => void
  /** 拍照交（M2-L）：这套卷的 id，判完拿到的整套卷交给页面 */
  photo?: { mockId: string; onPayload: (p: MockPayload) => void }
}) {
  const g = it.grade
  const [steps, setSteps] = useState(false)
  const settled = !!g && (g.status === 'final' || g.status === 'ai')
  // 红色只给完全错的；拿了部分分的用中性的一横（是不是「做对」按 8 成算，进不进错题本由后端定）
  const wrong = settled && g!.answered && g!.score === 0
  const partial = settled && g!.score > 0 && g!.score < g!.max
  const right = settled && g!.score >= g!.max && g!.max > 0
  const canEdit = !!g && g.answered && (g.status === 'pending_self' || (g.status === 'pending_ai' && !aiGrading) || g.status === 'ai' || ((g.by === 'ai' || g.by === 'self') && g.status === 'final'))
  // 「看答案和思路」：往年题和换数题复用练习页的（换数题、认得出的往年题是程序算的步骤，不花钱）
  const canSolve = !!it.questionId && (it.source === 'variant' || it.source === 'past' || it.source === 'exercise' || it.source === 'ai')
  const tag = keyTag(it)
  const by = gradeBy(it)
  const options = it.options?.map((o, i) => {
    const l = LETTERS[i]
    const mine = it.answer?.choice?.includes(l)
    const key = it.key?.choice?.includes(l)
    return key ? `${o}　**（正确答案）**` : mine ? `${o}　（我选的）` : o
  })
  return (
    <Card size="sm" id={`r-${it.ord}`}>
      <CardHeader className="min-h-6 flex flex-row items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {sectionTitle.replace(/[（(].*$/, '')} 第 {it.no} 题 · {it.pointName} · {sourceText(it)}
        </span>
        {g && (
          <span className={`flex flex-none items-center gap-1 text-sm font-medium tabular-nums ${wrong ? 'text-destructive' : 'text-foreground'}`}>
            {right && <Check className="size-4" />}
            {wrong && <Xmark className="size-4" />}
            {partial && <Minus className="size-4" />}
            {g.status === 'pending_ai' && !aiGrading ? '等你打分' : gradeText(g)}
          </span>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <QuestionBody stem={it.stem} options={options} size="sm" />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] items-start gap-2">
          <Box title="我的答案" wrong={wrong} tag={by ? <span className="text-muted-foreground">· {by}</span> : null}>
            <MineBody it={it} />
            {wrong && g?.reason && <p className="mt-1 text-sm text-destructive">{g.reason}</p>}
          </Box>
          <Box
            title="参考答案"
            tag={
              tag ? (
                <Badge variant="outline">
                  {tag}
                </Badge>
              ) : null
            }
          >
            <KeyBody it={it} />
            {it.brief && it.key?.gradeBy !== 'rubric' && <TutorText text={it.brief} className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground" />}
          </Box>
        </div>
        {photo && it.input.type === 'essay' && <MockPhotoGrade courseId={courseId} mockId={photo.mockId} item={it} onPayload={photo.onPayload} />}
        {g?.points?.length ? (
          <div className="rounded-2xl border border-border px-4 py-3">
            <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
              按要点给分
              {g.status === 'ai' && (
                <Badge variant="outline">
                  AI 判分，仅供参考
                </Badge>
              )}
              {g.changed && g.aiScore !== undefined && <span>（AI 给了 {fmt(g.aiScore)} 分，你改成了 {fmt(g.score)} 分）</span>}
            </div>
            <RubricList it={it} />
            {g.comment && <TutorText text={g.comment} className="mt-2 text-sm text-muted-foreground" />}
          </div>
        ) : null}
        {g?.status === 'pending_ai' && aiGrading && <p className="text-sm text-muted-foreground">AI 正在判分</p>}
        {canEdit && <ScoreEditor key={`${it.ord}:${g!.status}`} it={it} pending={pending} onScore={onScore} />}
        <div className="flex flex-wrap gap-2">
          {canSolve && !steps && (
            <Button size="sm" variant="secondary" onPress={() => setSteps(true)}>
              看答案和思路
            </Button>
          )}
          {(wrong || partial || (settled && !g!.correct)) && it.questionId && (
            <Button size="sm" variant={steps ? 'default' : 'secondary'} onPress={onTutor}>
              让助教讲
            </Button>
          )}
        </div>
        {steps && it.questionId && <SolutionView courseId={courseId} questionId={it.questionId} />}
      </CardContent>
    </Card>
  )
}
