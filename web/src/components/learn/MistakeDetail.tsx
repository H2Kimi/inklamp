/**
 * 错题本中间：题干、我的答案、答案和思路（换数题和认得出的往年题是程序算的步骤；其余往年题是 AI 解答，
 * 练习时看过就直接显示，没看过点一下再写；课堂题是老师当时的讲解，标明来自 AI）、错因、作答记录、现在复测。
 * 复测走和练习页一样的作答流程；复测时先收起答案和记录，记下之后再显示。
 */
import { ArrowRight, ArrowRotateRight, Check, Xmark } from '@gravity-ui/icons'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Separator } from '../ui/separator'
import type { ReactNode } from 'react'
import { useApi } from '../../api/hooks'
import { type MistakeItem, type MistakeStatus, getVariant, mistakeLesson } from '../../api'
import { link, navigate } from '../../lib/router'
import { Rich } from '../../lib/rich'
import { ErrorState, Loading } from '../ui/states'
import { mistakeSource } from '../tutor/source'
import { TutorText } from '../tutor/TutorText'
import { AnswerPanel, type Recorded } from './AnswerPanel'
import { CAUSE_LABEL, CONF_LABEL, GRADER_LABEL, STATUS_LABEL, answerPrefix, answerRich, inputRich, whenText } from './labels'
import { QuestionBody } from './QuestionCard'
import { SolutionView } from './SolutionView'

export function StatusChip({ s }: { s: MistakeStatus }) {
  return (
    <Badge variant="secondary">
      {STATUS_LABEL[s]}
    </Badge>
  )
}

function Box({ title, tag, wrong, children, className = '' }: { title: string; tag?: ReactNode; wrong?: boolean; children: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 rounded-2xl px-4 py-3 ${wrong ? 'border border-destructive/30 bg-destructive/10' : 'bg-muted'} ${className}`}>
      <div className={`mb-1 flex items-center gap-2 text-xs ${wrong ? 'text-destructive' : 'text-muted-foreground'}`}>
        {title}
        {tag}
      </div>
      {children}
    </div>
  )
}

export function MistakeDetail({
  item,
  familyLabel,
  retest,
  retestDone,
  onRetest,
  onRecorded,
  onNext,
}: {
  item: MistakeItem
  familyLabel: (f: string) => string | undefined
  /** 正在复测（值是这次复测的序号，用来重置作答区）；null = 没在复测 */
  retest: number | null
  /** 这次复测已经记下 */
  retestDone: boolean
  onRetest: () => void
  onRecorded: (r: Recorded) => void
  /** 下一道待复测的（没有就不给） */
  onNext?: () => void
}) {
  const v = item.variant
  const les = mistakeLesson(item)
  const variant = useApi((s) => getVariant(v!.family, v!.seed, s), [v?.family, v?.seed], { enabled: !!v })
  const spec = variant.data?.answer
  const prefix = answerPrefix(v?.family)
  const withInput = item.attempts.find((a) => a.input)
  const hideAnswers = retest !== null && !retestDone

  const mine = withInput?.input ? (spec ? inputRich(spec.type, withInput.input, prefix) : null) : null
  // 拍照交的、写了过程的答案（多行、带公式）：按公式渲染，占整行
  const written = !mine && !!withInput?.input && withInput.input.includes('\n') && withInput.input.includes('$')

  const answers = (
    <div className="grid grid-cols-2 gap-3">
      <Box title="我的答案" wrong={!!withInput && !withInput.correct} className={written ? 'col-span-2' : ''}>
        {withInput?.input ? (
          mine ? (
            <Rich as="div" className="overflow-x-auto overflow-y-hidden font-serif text-[15px] leading-[1.9]">
              {mine}
            </Rich>
          ) : written ? (
            <TutorText text={withInput.input} className="text-[15px] leading-[1.85]" />
          ) : (
            <p className="text-[15px] break-words whitespace-pre-wrap">{withInput.input}</p>
          )
        ) : (
          <p className="text-muted-foreground">没写答案</p>
        )}
      </Box>
      {v && (
        <Box
          title="正确答案"
          tag={
            <Badge variant="outline">
              程序验算过
            </Badge>
          }
        >
          {spec ? (
            <Rich as="div" className="overflow-x-auto overflow-y-hidden font-serif text-[15px] leading-[1.9]">
              {answerRich(spec, prefix)}
            </Rich>
          ) : variant.error ? (
            <p className="text-sm text-destructive">{variant.error.message}</p>
          ) : (
            <Loading className="py-2" />
          )}
        </Box>
      )}
      {les?.reference && (
        <Box
          title="老师当时的讲解"
          tag={
            <Badge variant="outline">
              AI 讲的，仅供参考
            </Badge>
          }
          className="col-span-2"
        >
          <TutorText text={les.reference} className="text-[15px] leading-[1.9]" />
        </Box>
      )}
      {!les && (
        <div className="col-span-2">
          <SolutionView courseId={item.courseId} questionId={item.questionId} start={false} stepsOnly={!!v} />
        </div>
      )}
    </div>
  )

  return (
    <Card className="min-h-0 gap-1 p-0">
      <div className="px-6 pt-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="min-w-0 truncate text-[22px] font-semibold tracking-[-0.01em]" title={item.pointName}>
            {item.pointName}
          </h2>
          <span className="flex-none">
            <StatusChip s={item.status} />
          </span>
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
          <span className="min-w-0 truncate" title={item.courseName}>
            {item.courseName}
          </span>
          <span>·</span>
          <span className="flex-none">{mistakeSource(item, familyLabel)}</span>
          {item.score !== undefined && <span className="flex-none tabular-nums">· {item.score} 分</span>}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-6 pt-4 pb-6">
        <div className="flex max-w-[820px] flex-col gap-4">
          <Card size="sm" className="bg-muted/50">
            <CardContent>
              <QuestionBody stem={item.stem} options={item.options} />
            </CardContent>
          </Card>

          {retest !== null && (
            <section>
              <h3 className="mb-3 text-sm font-medium">复测</h3>
              {v && !variant.data ? (
                variant.error ? (
                  <ErrorState error={variant.error} onRetry={variant.reload} className="py-6" />
                ) : (
                  <Loading className="py-6" />
                )
              ) : (
                <AnswerPanel
                  key={retest}
                  courseId={item.courseId}
                  pointId={item.pointName === '未归类' && !v ? undefined : item.pointId}
                  target={v && spec ? { kind: 'variant', family: v.family, seed: v.seed, answer: spec } : { kind: 'past', id: item.questionId, options: item.options }}
                  novel={false}
                  onRecorded={onRecorded}
                  after={() =>
                    onNext ? (
                      <Button onPress={onNext}>
                        下一道
                        <ArrowRight className="size-4" />
                      </Button>
                    ) : null
                  }
                />
              )}
            </section>
          )}

          {!hideAnswers && (
            <>
              {retest !== null && <Separator />}
              {retest === null && answers}

              {retest === null && item.lastCause && (
                <section className="flex items-center gap-2 text-sm">
                  <span className="font-medium">错因</span>
                  <Badge variant="secondary">
                    {CAUSE_LABEL[item.lastCause]}
                  </Badge>
                </section>
              )}

              {retest === null && <Separator />}

              <section>
                <h3 className="mb-2 text-sm font-medium">作答记录</h3>
                <ol className="flex flex-col gap-2">
                  {item.attempts.map((a, i) => (
                    <li key={`${a.at}-${i}`} className="grid grid-cols-[minmax(96px,auto)_48px_minmax(0,1fr)] items-baseline gap-3 text-sm">
                      <span className="whitespace-nowrap text-muted-foreground tabular-nums">{whenText(a.at)}</span>
                      <span className={`inline-flex items-center gap-1 font-medium ${a.correct ? '' : 'text-destructive'}`}>
                        {a.correct ? <Check className="size-3.5 self-center" /> : <Xmark className="size-3.5 self-center" />}
                        {a.correct ? '对' : '错'}
                      </span>
                      <span className="min-w-0 text-muted-foreground">
                        {/* 没选把握时按「有点把握」记，所以「有点把握」不显示 */}
                        {[!a.confidenceDefault && a.confidence !== 'maybe' && CONF_LABEL[a.confidence], a.cause && CAUSE_LABEL[a.cause], GRADER_LABEL[a.grader]].filter(Boolean).join(' · ')}
                        {a.input && (
                          <span className="block truncate text-foreground/80" title={a.input}>
                            {a.input}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ol>
              </section>

              {retest === null && (
                <div className="flex gap-2">
                  <Button onPress={onRetest}>
                    <ArrowRotateRight className="size-4" />
                    现在复测
                  </Button>
                  {les ? (
                    <Button variant="secondary" onPress={() => navigate(link.lesson(item.courseId, { l: les.lessonId }))}>
                      {les.lessonNo ? `回到第 ${les.lessonNo} 课` : '回到这节课'}
                    </Button>
                  ) : (
                    <Button variant="secondary" onPress={() => navigate(link.learn(item.courseId, { point: item.pointId }))}>
                      去练这个考点
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Card>
  )
}
