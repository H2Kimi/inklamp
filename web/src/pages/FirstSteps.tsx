import { ChevronDown } from '@gravity-ui/icons'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import type { Course } from '../api'
import { getFirstSteps, type FirstStepPoint } from '../api/exam-eve'
import { useApi } from '../api/hooks'
import { QuestionBody } from '../components/learn/QuestionCard'
import { Button } from '../components/ui/button'
import { Card, CardContent } from '../components/ui/card'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { transition } from '../lib/motion'
import { Rich } from '../lib/rich'
import { link, navigate } from '../lib/router'

const PER_PAGE = 4

function Point({ point, courseId, expanded, toggle }: {
  point: FirstStepPoint; courseId: string; expanded: boolean; toggle: () => void
}) {
  const ex = point.example
  const panel = `first-steps-${point.id}`
  return (
    <article aria-label={point.name} className="min-w-0">
      <Card size="sm" className="h-full">
        <CardContent className="gap-2">
          <h3 className="font-semibold">{point.name}</h3>
          {ex ? (
            <>
              <QuestionBody stem={ex.stem} options={ex.options} size="sm" />
              <div className="min-w-0 border-l-2 border-border pl-3">
                <p className="mb-0.5 text-xs text-muted-foreground">第一步</p>
                <Rich as="div" className="overflow-x-auto text-sm leading-relaxed">{ex.steps[0]}</Rich>
              </div>
              <button type="button" className="flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground"
                aria-expanded={expanded} aria-controls={panel} onClick={toggle}>
                {expanded ? '收起步骤' : '完整步骤'}<ChevronDown aria-hidden className={`size-3.5 ${expanded ? 'rotate-180' : ''}`} />
              </button>
              <div id={panel} hidden={!expanded}>
                {expanded && <>
                  <ol start={2} className="list-decimal space-y-2 pl-5 text-sm">
                    {ex.steps.slice(1).map((step, i) => <li key={i}><Rich as="div" className="overflow-x-auto">{step}</Rich></li>)}
                  </ol>
                  <p className="mt-2 text-xs text-muted-foreground">{ex.answer ? '答案 · ' : ''}{ex.origin}</p>
                  {ex.answer && <Rich as="div" className="mt-1 overflow-x-auto text-sm">{ex.answer}</Rich>}
                </>}
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">还没有可靠的解法，<a className="underline underline-offset-2" href={link.sheet(courseId)}>先看自测单</a></p>
          )}
        </CardContent>
      </Card>
    </article>
  )
}

export default function FirstSteps({ course }: { course: Course }) {
  const { data, error, reload } = useApi(s => getFirstSteps(course.id, s), [course.id])
  const [page, setPage] = useState(0)
  const [expanded, setExpanded] = useState<string | null>(null)
  if (error) return <ErrorState error={error} onRetry={reload} />
  if (!data) return <Loading />
  const { points } = data
  const pages = Math.ceil(points.length / PER_PAGE)
  const turn = (n: number) => void transition(() => flushSync(() => { setExpanded(null); setPage(n) }))
  return (
    <section className="mx-auto max-w-[1080px]">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold">必考题「第一步」快看</h2>
        <span className="text-sm text-muted-foreground">{points.length} 个考点</span>
        {pages > 1 && <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" isDisabled={!page} onPress={() => turn(page - 1)}>上一页</Button>
          <span className="text-sm tabular-nums text-muted-foreground" aria-live="polite">{page + 1} / {pages}</span>
          <Button size="sm" variant="secondary" isDisabled={page + 1 >= pages} onPress={() => turn(page + 1)}>下一页</Button>
        </div>}
      </div>
      {points.length ? (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {points.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map(p =>
            <Point key={p.id} point={p} courseId={course.id} expanded={expanded === p.id}
              toggle={() => void transition(() => flushSync(() => setExpanded(expanded === p.id ? null : p.id)))} />)}
        </div>
      ) : <Empty title="还没有必考考点" action={<Button variant="secondary" onPress={() => navigate(link.sheet(course.id))}>看自测单</Button>} />}
    </section>
  )
}
