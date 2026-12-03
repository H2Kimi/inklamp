/**
 * 一道题的「答案和思路」：
 * - 程序算的（换数题、认得出的往年题）：分步 + 答案，标「程序验算过」
 * - AI 写的（其余往年题）：标「AI 解答，仅供参考」；还没有时（start 为真）当场让 AI 写，边写边显示，写完存下，下次直接看
 * 往年题没有标准答案，这里不出现「标准答案」。
 */
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useApi } from '../../api/hooks'
import { ApiError, isAbort } from '../../api'
import { AI_SOLUTION_NOTE, type Solution, getSolution, streamSolution } from '../../api/solution'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { ErrorState, Loading } from '../ui/states'
import { TutorText } from '../tutor/TutorText'

function Frame({ tag, children, muted, title = '答案和思路' }: { tag: string; children: ReactNode; muted?: boolean; title?: string }) {
  return (
    <div className="min-w-0 rounded-2xl bg-muted px-4 py-3">
      <div className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span>{title}</span>
        <Badge variant="outline" className={muted ? 'text-muted-foreground' : undefined}>
          {tag}
        </Badge>
      </div>
      {children}
    </div>
  )
}

export function SolutionBody({ solution, stepsOnly }: { solution: Solution; stepsOnly?: boolean }) {
  if (solution.by === 'program') {
    return (
      <Frame tag="程序验算过" title={stepsOnly ? '步骤' : undefined}>
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[14.5px] leading-[1.85] marker:text-muted-foreground">
          {solution.steps.map((s, i) => (
            <li key={i} className="pl-0.5">
              <TutorText text={s} />
            </li>
          ))}
        </ol>
        {!stepsOnly && (
          <div className="mt-2 flex items-baseline gap-2 border-t border-border pt-2 text-[14.5px] leading-[1.85]">
            <span className="flex-none text-muted-foreground">答案</span>
            <TutorText text={solution.answer} className="min-w-0" />
          </div>
        )}
      </Frame>
    )
  }
  const tag = solution.by === 'model' ? AI_SOLUTION_NOTE
    : solution.source === 'code_verified' ? '答案经程序核对' : solution.source === 'textbook' ? '教材答案' : '题目自带答案'
  return (
    <Frame tag={tag} muted>
      <TutorText text={solution.text} className="text-[14.5px] leading-[1.85]" />
    </Frame>
  )
}

/**
 * start：没有解答时当场让 AI 写（学生点了「看答案和思路」）；stepsOnly：程序算的只列步骤（答案另外显示了）；
 * onSettled：写完或出错（start 时）——调用方这时才让学生对照自评
 */
export function SolutionView({
  courseId,
  questionId,
  start = true,
  stepsOnly,
  onSettled,
}: {
  courseId: string
  questionId: string
  start?: boolean
  stepsOnly?: boolean
  onSettled?: () => void
}) {
  // start：直接 POST（已有的、程序算的马上 done，没有的当场写）；否则只 GET 看有没有
  return start ? (
    <Writer courseId={courseId} questionId={questionId} stepsOnly={stepsOnly} onSettled={onSettled} />
  ) : (
    <Stored courseId={courseId} questionId={questionId} stepsOnly={stepsOnly} />
  )
}

function Stored({ courseId, questionId, stepsOnly }: { courseId: string; questionId: string; stepsOnly?: boolean }) {
  const got = useApi((s) => getSolution(courseId, questionId, s), [courseId, questionId])
  const [write, setWrite] = useState(false)
  if (write) return <Writer courseId={courseId} questionId={questionId} stepsOnly={stepsOnly} />
  if (got.error) return <ErrorState error={got.error} onRetry={got.reload} className="py-4" />
  if (!got.data) return <Loading className="py-4" />
  if (got.data.solution) return <SolutionBody solution={got.data.solution} stepsOnly={stepsOnly} />
  if (!got.data.canGenerate) return null
  return (
    <Button variant="secondary" className="w-fit" onPress={() => setWrite(true)}>
      看答案和思路
    </Button>
  )
}

type WriteState = { phase: 'writing'; text: string } | { phase: 'done'; solution: Solution } | { phase: 'error'; error: ApiError }

function Writer({ courseId, questionId, stepsOnly, onSettled }: { courseId: string; questionId: string; stepsOnly?: boolean; onSettled?: () => void }) {
  const [st, setSt] = useState<WriteState>({ phase: 'writing', text: '' })
  const settled = useRef(onSettled)
  useEffect(() => {
    settled.current = onSettled
  })
  const [round, setRound] = useState(0)
  // 程序算的、已经写过的马上就到；过一会儿还没到才说是 AI 在写
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 1200)
    return () => clearTimeout(t)
  }, [round])

  useEffect(() => {
    const ac = new AbortController()
    // 离开时断开（后端照样写完存下，下次点开直接看）
    streamSolution(courseId, questionId, {
      signal: ac.signal,
      onDelta: (d) => setSt((x) => (x.phase === 'writing' ? { phase: 'writing', text: x.text + d } : x)),
    }).then(
      (solution) => {
        if (ac.signal.aborted) return
        setSt({ phase: 'done', solution })
        settled.current?.()
      },
      (e: unknown) => {
        if (ac.signal.aborted || isAbort(e)) return
        setSt({ phase: 'error', error: e instanceof ApiError ? e : new ApiError(0, String(e)) })
        settled.current?.()
      },
    )
    return () => ac.abort()
  }, [courseId, questionId, round])

  if (st.phase === 'done') return <SolutionBody solution={st.solution} stepsOnly={stepsOnly} />
  if (st.phase === 'error') {
    const data = (st.error.data ?? {}) as { needKey?: boolean; budget?: boolean }
    const retry = () => {
      setSt({ phase: 'writing', text: '' })
      setSlow(false)
      setRound((n) => n + 1)
    }
    return (
      <div className="flex flex-col gap-2 rounded-2xl bg-muted px-4 py-3" role="alert">
        <p className={`text-sm ${data.needKey ? '' : 'text-destructive'}`}>{data.needKey ? '看答案和思路要先接上 AI，接好会回到这道题。' : st.error.message}</p>
        <div className="flex gap-2">
          {data.needKey ? (
            <ConnectAiButton variant="secondary" />
          ) : data.budget ? (
            <RaiseBudgetButton onRaised={retry} />
          ) : (
            <Button size="sm" variant="secondary" onPress={retry}>
              重试
            </Button>
          )}
        </div>
      </div>
    )
  }
  if (!st.text && !slow) return <Loading className="py-4" />
  return (
    <Frame tag={AI_SOLUTION_NOTE} muted>
      {st.text ? (
        <TutorText text={st.text} streaming className="text-[14.5px] leading-[1.85]" />
      ) : (
        <div className="flex items-center gap-2 py-1 text-sm text-muted-foreground" aria-live="polite">
          <Spinner />
          AI 正在写，第一次要等半分钟左右
        </div>
      )}
    </Frame>
  )
}
