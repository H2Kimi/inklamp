/**
 * 分析 / 识别进度卡片（建课页和资料页共用）：每一步用人话写（读卷子（1/3）→ 找出考点 → 算出哪些必考），
 * 跑着的时候说大约还要多久、可以先关掉这页；停下或没做完时只给「接着分析」（或「接着识别」）。
 * 因为没接上 AI / Key 用不了 / 模型看不了图片 / 花费到上限而停下的，再给「先接上 AI」「换个能看图的模型」「调高上限」
 * （看失败那一步的原因，不只看开头；建课页 resumeHere=false 时也给）。
 */
import { Circle, CircleCheckFill, CircleMinus, CircleXmarkFill, TriangleExclamation } from '@gravity-ui/icons'
import { type ReactNode, useEffect, useState } from 'react'
import { type Job, JOB_TERMINAL, type JobStep } from '../../api'
import { useJobEvents } from '../../api/hooks'
import { budgetError } from '../../api/budget'
import { modelKeyRequired, modelVisionRequired } from '../../api/model'
import { setModelTest } from '../../api/modelStore'
import { formatDateTime } from '../../lib/date'
import { Button } from '../ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { Meter } from '../ui/meter'
import { Spinner } from '../ui/spinner'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { ErrorState, Loading } from '../ui/states'
import { JOB_STATUS, remainingSeconds, stepReason, stepSummary, stepTitle } from './labels'
import type { Analysis, AnalysisRun } from './useAnalysis'

function StepIcon({ status }: { status: JobStep['status'] }) {
  if (status === 'running') return <Spinner className="size-4 flex-none text-muted-foreground" />
  if (status === 'done') return <CircleCheckFill className="size-4 flex-none text-foreground" />
  if (status === 'failed') return <CircleXmarkFill className="size-4 flex-none text-destructive" />
  if (status === 'skipped') return <CircleMinus className="size-4 flex-none text-muted-foreground" />
  return <Circle className="size-4 flex-none text-muted-foreground/50" />
}

function StepRow({ st, nth, of }: { st: JobStep; nth?: number; of?: number }) {
  const summary = stepSummary(st)
  const reason = stepReason(st)
  return (
    <li className="flex gap-2.5 py-1.5">
      <span className="pt-0.5">
        <StepIcon status={st.status} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-3">
          <span className={`min-w-0 flex-1 truncate text-sm ${st.status === 'pending' ? 'text-muted-foreground' : ''}`} title={st.label}>
            {stepTitle(st, nth, of)}
          </span>
          {summary && <span className="flex-none text-[13px] text-muted-foreground tabular-nums">{summary}</span>}
        </div>
        {reason && <p className="text-[13px] text-muted-foreground">{reason}</p>}
        {st.status === 'failed' && st.error && <p className="text-[13px] break-words text-destructive">{st.error}</p>}
      </div>
    </li>
  )
}

/** 「今天 00:31」「12月1日 21:27」 */
function when(iso: string): string {
  const t = formatDateTime(iso)
  return /^\d{2}:\d{2}$/.test(t) ? `今天 ${t}` : t
}

/** 只给学生看要他留意的提醒（哪份卷有页读不出来之类）；考点粒度检查这类过程记录不显示 */
const visibleLog = (l: { level: string; message: string }) => l.level === 'warn' && !/第 \d+ 批/.test(l.message)

function JobBody({
  run,
  a,
  footer,
  resumeHere,
}: {
  run: AnalysisRun
  a: Analysis
  footer?: (job: Job) => ReactNode
  resumeHere: boolean
}) {
  const { job, logs, error } = useJobEvents(run.jobId, { onDone: (j) => a.onDone(j, run.live), onStep: (j) => a.onStep(j, run.live) })
  const [stopping, setStopping] = useState(false)

  // 在这页看着跑的任务因为 Key 失效（不是没填）停下：侧栏也跟着写「用不了」（打开页面时就已经失败的旧任务不算，Key 可能早换过了）
  const keyBroken = run.live && job?.status === 'failed' && [job.steps.find((s) => s.status === 'failed')?.error, job.error].some((w) => !!w && /Key 无效/.test(w))
  useEffect(() => {
    if (keyBroken) setModelTest('failed')
  }, [keyBroken])

  if (!job) {
    return error ? <ErrorState error={error} className="py-8" /> : <Loading className="py-8" />
  }
  const ended = JOB_TERMINAL.includes(job.status)
  const failedStep = job.steps.some((s) => s.status === 'failed')
  const { done, total } = job.progress
  const extra = footer?.(job)
  const vision = job.kind === 'vision'
  const canResume = (job.status === 'failed' || job.status === 'canceled') && (vision || resumeHere)
  // 为什么停下：看失败那一步的原因（job.error 前面带着步骤名，「读卷子：…失败：Key 无效…」）和「接着做」时的报错
  const why = [job.status === 'failed' ? job.steps.find((s) => s.status === 'failed')?.error : undefined, job.status === 'failed' ? job.error : undefined, a.resume.error]
  const needKey = why.some(modelKeyRequired)
  const needVision = !needKey && vision && why.some(modelVisionRequired)
  const overBudget = !needKey && (job.status === 'failed' && (!!job.budget || job.steps.some((s) => s.status === 'failed' && s.budget)) || why.some((w) => !!budgetError(w)))
  const title = vision ? '识别' : '分析'
  const papers = job.steps.filter((s) => s.key.startsWith('extract:'))
  const left = ended ? 0 : remainingSeconds(job)
  const shown = logs.filter(visibleLog)

  return (
    <>
      <CardHeader className="gap-3">
        <div className="flex items-baseline gap-3">
          <CardTitle role="heading" aria-level={3} className="text-base">{title}</CardTitle>
          <span className={`ml-auto text-sm tabular-nums ${job.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
            {ended ? `${when(job.finishedAt ?? job.updatedAt)} ${JOB_STATUS[job.status]}` : `${JOB_STATUS[job.status]} ${done}/${total}`}
          </span>
        </div>
        <div role="progressbar" aria-label={`${title}进度`} aria-valuemin={0} aria-valuemax={Math.max(total, 1)} aria-valuenow={done}>
          <Meter aria-hidden aria-label={`${title}进度`} value={done} maxValue={Math.max(total, 1)} size="sm" />
        </div>
      </CardHeader>
      <CardContent className="gap-0">
        <ol>
          {job.steps.map((st) => {
            const i = papers.indexOf(st)
            return <StepRow key={st.key} st={st} nth={i >= 0 ? i + 1 : undefined} of={papers.length} />
          })}
        </ol>
        {!ended && (
          <p className="mt-2 text-[13px] text-muted-foreground">
            {left >= 60 ? `大约还要 ${Math.ceil(left / 60)} 分钟，` : '不到 1 分钟就好，'}可以先关掉这页，回来接着看。
            {vision && a.relay?.thenAnalyze ? '识别完会接着分析。' : ''}
          </p>
        )}
        {job.status === 'failed' && job.error && !failedStep && <p className="mt-1 text-sm text-destructive">{job.error}</p>}
        {shown.length > 0 && (
          <ul className="mt-2 max-h-36 overflow-auto border-t border-border pt-2" aria-label="要留意的">
            {shown.map((l, i) => (
              <li key={i} className="flex gap-2.5 py-0.5 text-[13px] text-muted-foreground">
                <TriangleExclamation className="mt-px size-4 flex-none" />
                <span className="min-w-0 break-words">{l.message}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {(!ended || canResume || extra || needKey || needVision || overBudget) && (
        <CardFooter className="flex-wrap justify-end gap-2">
          {extra}
          {!ended && (
            <Button
              size="sm"
              variant="secondary"
              isDisabled={stopping}
              isPending={a.cancel.pending}
              onPress={async () => {
                const r = await a.cancel.run(job.id)
                if (r) setStopping(true)
              }}
            >
              {a.cancel.pending && <Spinner />}
              {stopping ? '这一步做完就停' : '停下'}
            </Button>
          )}
          {ended && (needKey || needVision) && <ConnectAiButton vision={needVision} />}
          {ended && overBudget && <RaiseBudgetButton variant="default" onRaised={job.status === 'failed' ? () => void a.resume.run(job.id) : undefined} />}
          {canResume && (
            <Button size="sm" variant={needKey || needVision || overBudget ? 'secondary' : 'default'} isPending={a.resume.pending} onPress={() => void a.resume.run(job.id)}>
              {a.resume.pending && <Spinner />}
              {vision ? '接着识别' : '接着分析'}
            </Button>
          )}
        </CardFooter>
      )}
    </>
  )
}

/**
 * <AnalysisCard a={analysis} empty={…} footer={(job) => …} />
 * - 还没有任务时显示 empty（可省，省了就不渲染卡片）
 * - footer 放页面自己的按钮（例如「看考点」），排在「停下」「接着分析」前面
 * - resumeHere={false}：分析没做完时「接着分析」放在页面底栏（建课页），卡片里不重复放；识别的「接着识别」照常在卡片里
 */
export default function AnalysisCard({
  a,
  empty,
  footer,
  resumeHere = true,
}: {
  a: Analysis
  empty?: ReactNode
  footer?: (job: Job) => ReactNode
  resumeHere?: boolean
}) {
  // 开始分析、开始识别时就被拦下的（没接上 AI、模型看不了图片）
  const needKey = modelKeyRequired(a.start.error) || modelKeyRequired(a.recognize.error)
  const needVision = !needKey && modelVisionRequired(a.recognize.error)
  const blocked = (needKey || needVision) && (
    <div className="flex items-center justify-between gap-3 text-sm">
      {needKey ? (a.recognize.error && !a.start.error ? '识别照片要先接上 AI' : '分析资料要先接上 AI') : '现在用的模型看不了图片'}
      <ConnectAiButton vision={needVision} />
    </div>
  )
  if (!a.run) {
    if (!empty && !blocked) return null
    return (
      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={3} className="text-base">分析</CardTitle>
        </CardHeader>
        <CardContent>{blocked || empty}</CardContent>
      </Card>
    )
  }
  return (
    <Card>
      <JobBody key={`${a.run.jobId}:${a.run.seq}`} run={a.run} a={a} footer={footer} resumeHere={resumeHere} />
      {blocked && <CardFooter>{blocked}</CardFooter>}
    </Card>
  )
}
