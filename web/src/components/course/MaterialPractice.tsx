import { type ReactNode, useId, useState } from 'react'
import {
  type Course, type PracticeQuestion, type SyllabusBrief, type VariantQuestion,
  getPointPractice, getVariant, lessonForPoint, submitAttempt, variantQuestionId, verifyAnswer,
} from '../../api'
import { useAction, useApi } from '../../api/hooks'
import { link, navigate, useRoute } from '../../lib/router'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { Field, FieldLabel } from '../ui/field'
import { Textarea } from '../ui/textarea'
import { Empty, ErrorState, Loading } from '../ui/states'
import { TierChip } from '../ui/widgets'
import { LETTERS, QuestionCard } from '../learn/QuestionCard'
import { SolutionView } from '../learn/SolutionView'
import { usesMaterialBasis } from './progress'

function MaterialAnswer({
  courseId, pointId, question, variant, changed, next,
}: {
  courseId: string
  pointId: string
  question?: PracticeQuestion
  variant?: VariantQuestion
  changed: () => void
  next?: () => void
}) {
  const answerId = useId()
  const [input, setInput] = useState('')
  const [showSolution, setShowSolution] = useState(false)
  const [solutionReady, setSolutionReady] = useState(false)
  const [result, setResult] = useState<boolean>()
  const [started] = useState(Date.now)
  const id = question?.id ?? (variant ? variantQuestionId(variant.family, variant.seed) : '')
  const record = useAction(async (self?: boolean) => {
    const checked = variant && self === undefined ? await verifyAnswer(variant.answer, input) : undefined
    if (checked?.reason && /^(看不懂|没有填写|没有读到)/.test(checked.reason)) throw new Error(checked.reason)
    const correct = checked?.ok ?? self === true
    await submitAttempt(courseId, {
      pointId, questionId: id, correct, input, confidence: 'maybe', seconds: Math.max(1, Math.round((Date.now() - started) / 1000)),
      grader: checked ? 'exact' : 'self', novel: variant ? true : !question?.attempts.total,
    })
    setResult(correct)
    setShowSolution(true)
    changed()
  })
  return (
    <div className="flex flex-col gap-3">
      {result === undefined && (
        <>
          {question?.response === 'true_false' ? (
            <div className="flex gap-2" aria-label="判断对错">
              {['对', '错'].map((value) => <Button key={value} size="sm" variant={input === value ? 'default' : 'secondary'}
                aria-pressed={input === value} onPress={() => setInput(value)}>{value}</Button>)}
            </div>
          ) : question?.options?.length ? (
            <div className="flex flex-wrap gap-2" aria-label="选一个答案">
              {question.options.map((_, i) => {
                const value = LETTERS[i] ?? String(i + 1)
                const selected = input.includes(value)
                return <Button key={value} size="sm" variant={selected ? 'default' : 'secondary'} aria-pressed={selected} onPress={() =>
                  setInput(question.response === 'choice_multi' ? selected ? input.replace(value, '') : input + value : value)
                }>{value}</Button>
              })}
            </div>
          ) : (
            <Field>
              <FieldLabel htmlFor={answerId}>我的答案</FieldLabel>
              <Textarea id={answerId} rows={3} value={input} onChange={(e) => setInput(e.currentTarget.value)} />
            </Field>
          )}
          {variant ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="brand" isDisabled={!input.trim() || record.pending} onPress={() => void record.run()}>核对</Button>
              <Button variant="secondary" isDisabled={record.pending} onPress={() => void record.run(false)}>不会，看步骤</Button>
            </div>
          ) : !showSolution && <Button variant="secondary" className="self-start" onPress={() => setShowSolution(true)}>看答案和思路</Button>}
        </>
      )}
      {showSolution && <SolutionView courseId={courseId} questionId={id} onSettled={() => setSolutionReady(true)} />}
      {solutionReady && !variant && result === undefined && (
        <div className="flex flex-wrap gap-2">
          <Button isDisabled={record.pending} onPress={() => void record.run(true)}>做对了</Button>
          <Button variant="secondary" isDisabled={record.pending} onPress={() => void record.run(false)}>做错了</Button>
        </div>
      )}
      {result !== undefined && (
        <div className="flex items-center gap-2 text-sm">
          <span className={result ? undefined : 'text-destructive'}>{result ? '做对了' : '做错了'}</span>
          {next && <Button size="sm" variant="secondary" onPress={next}>下一题</Button>}
        </div>
      )}
    </div>
  )
}

export function MaterialPractice({
  course, pointId, syllabus, exerciseIds, tools, onChanged,
}: {
  course: Course
  pointId: string
  syllabus?: SyllabusBrief | null
  exerciseIds: string[]
  tools: ReactNode
  onChanged: () => void
}) {
  const { family: preferred } = useRoute().query
  const practice = useApi((s) => getPointPractice(course.id, pointId, s), [course.id, pointId])
  const [questionId, setQuestionId] = useState<string>()
  const [family, setFamily] = useState<string>()
  const [round, setRound] = useState(0)
  const data = practice.data
  const requestedVariant = family ?? (!questionId ? data?.variants.find((v) => v.family === preferred)?.family : undefined)
  const activeFamily = requestedVariant || (!data?.questions.length ? data?.variants[0]?.family : undefined)
  const variants = useApi((s) => getVariant(activeFamily!, undefined, s), [activeFamily, round], { enabled: !!activeFamily })
  const lesson = lessonForPoint(syllabus ?? undefined, pointId)
  const goLesson = () => navigate(link.lesson(course.id, lesson ? { l: lesson.id } : undefined))
  const changed = () => {
    void practice.reload()
    onChanged()
  }
  if (practice.error || !data) return (
    <Card className="col-span-2">{practice.error ? <ErrorState error={practice.error} onRetry={practice.reload} /> : <Loading />}</Card>
  )
  const { point, questions } = data
  const current = questions.find((q) => q.id === questionId) ?? questions[0]
  const isExercise = (q: PracticeQuestion) => exerciseIds.includes(q.id) || q.section === '资料习题'
  const selectedVariant = activeFamily && variants.data?.family === activeFamily ? variants.data : undefined
  const pick = (q: PracticeQuestion) => {
    setQuestionId(q.id)
    setFamily(undefined)
  }
  return (
    <Card className="col-span-2 min-h-0 gap-3 overflow-auto p-5">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-semibold">{point.name}</h2>
        {point.tier === 'low' && usesMaterialBasis(course) ? <Badge variant="secondary">了解</Badge> : <TierChip tier={point.tier} />}
        <div className="ml-auto">{tools}</div>
      </div>
      {!questions.length && !data.variants.length ? (
        <Empty title="这个知识点还没有题，可以先上课" action={<Button onPress={goLesson}>去上课</Button>} />
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onPress={goLesson}>去上课</Button>
            {questions.map((q, i) => (
              <Button key={q.id} size="sm" variant={!activeFamily && current?.id === q.id ? 'default' : 'secondary'}
                aria-pressed={!activeFamily && current?.id === q.id} onPress={() => pick(q)}>
                {isExercise(q) ? '习题' : '往年题'} {i + 1}
              </Button>
            ))}
            {data.variants.map((v) => (
              <Button key={v.family} size="sm" variant={activeFamily === v.family ? 'default' : 'secondary'}
                aria-pressed={activeFamily === v.family} onPress={() => setFamily(v.family)}>换数字 · {v.label}</Button>
            ))}
          </div>
          <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3">
            {activeFamily ? variants.error ? <ErrorState error={variants.error} onRetry={variants.reload} /> : !selectedVariant || variants.loading ? <Loading /> : (
              <>
                <QuestionCard head="换数字的同类题" stem={selectedVariant.stem} />
                <MaterialAnswer key={`${activeFamily}:${selectedVariant.seed}`} courseId={course.id} pointId={pointId}
                  variant={selectedVariant} changed={changed} next={() => setRound((r) => r + 1)} />
              </>
            ) : current && (
              <>
                <QuestionCard head={[isExercise(current) ? '资料习题' : current.year ?? '往年题', current.code, `第 ${current.no} 题`].filter(Boolean).join(' · ')}
                  stem={current.stem} options={current.options} unreviewed={current.unreviewed} />
                <MaterialAnswer key={current.id} courseId={course.id} pointId={pointId} question={current} changed={changed}
                  next={questions.length > 1 ? () => pick(questions[(questions.indexOf(current) + 1) % questions.length]) : undefined} />
              </>
            )}
          </div>
        </>
      )}
    </Card>
  )
}
