/**
 * 分析任务的启动、接着分析、取消，以及「现在跟的是哪个任务」。
 * 进度本身由 AnalysisCard 里的 useJobEvents 订阅；接着分析同一个任务时换 seq，让它重新订阅。
 *
 * 识别接力（M2-B 3-9）：点「开始分析」时还有没识别的照片 / 扫描页，先按报价把它们一份份识别完，
 * 最后自动开始分析。一份识别失败或被停下时接力就断开，学生点「接着识别」后再点「开始分析」。
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  ApiError, cancelJob, getCourse, getVisionQuote, type Job, JOB_TERMINAL, resumeJob, type Source, startAnalyze, startVision, type VisionQuote,
} from '../../api'
import { useAction } from '../../api/hooks'
import { reloadCourses } from '../../api/store'
import { notifyError } from '../../lib/notify'

export interface AnalysisRun {
  jobId: string
  kind: Job['kind']
  /** 每次开始 / 接着做加一，AnalysisCard 按它重新订阅 */
  seq: number
  /** 这个任务是不是在本页看着跑的（刚打开页面时已经结束的任务不算） */
  live: boolean
}

/** 接力里的一份：按这个报价识别；pages 只在「这页重新识别」时有 */
export interface VisionItem {
  source: Source
  quote: VisionQuote
  pages?: number[]
}

const isActive = (job: Job | null | undefined) => !!job && !JOB_TERMINAL.includes(job.status)

export type Analysis = ReturnType<typeof useAnalysis>

/**
 * const a = useAnalysis(courseId, latestJob, (job, live) => { if (live && job.status === 'done') … }, (job, live) => …)
 * - onStep：任务每做完一步调用一次（识别每做完一页，页列表和资料行跟着刷新）
 * - a.start.run()：开始分析；已有任务在跑（409）时改为跟着那个任务
 * - a.recognize.run(items, thenAnalyze)：按报价一份份识别，thenAnalyze 时最后接着分析
 * - a.resume.run(jobId)、a.cancel.run(jobId)
 * - a.running：有任务在跑；a.last：最近结束的任务；a.relay：接力里还剩几份、做完要不要分析
 */
export function useAnalysis(
  courseId: string | undefined,
  initialJob: Job | null | undefined,
  onFinish?: (job: Job, live: boolean) => void,
  onStepDone?: (job: Job, live: boolean) => void,
) {
  const [run, setRun] = useState<AnalysisRun | null>(() =>
    initialJob ? { jobId: initialJob.id, kind: initialJob.kind, seq: 0, live: isActive(initialJob) } : null,
  )
  const [running, setRunning] = useState(() => isActive(initialJob))
  /** 最近一个结束了的任务（页面据此决定按钮写「接着分析」还是「开始分析」）；有任务在跑时为 null */
  const [last, setLast] = useState<Job | null>(() => (initialJob && !isActive(initialJob) ? initialJob : null))
  const [relay, setRelay] = useState<{ left: number; thenAnalyze: boolean } | null>(null)
  const chain = useRef<{ items: VisionItem[]; thenAnalyze: boolean } | null>(null)
  const finishRef = useRef(onFinish)
  const stepRef = useRef(onStepDone)
  useLayoutEffect(() => {
    finishRef.current = onFinish
    stepRef.current = onStepDone
  })

  const setChain = (c: { items: VisionItem[]; thenAnalyze: boolean } | null) => {
    chain.current = c
    setRelay(c ? { left: c.items.length, thenAnalyze: c.thenAnalyze } : null)
  }

  const follow = useCallback((job: Job) => {
    setRun((r) => ({ jobId: job.id, kind: job.kind, seq: (r?.seq ?? 0) + 1, live: true }))
    setRunning(isActive(job))
    setLast(isActive(job) ? null : job)
    // 课程上的 activeJobId 跟着变：切到课堂、首页时显示「正在分析」，不再说「还没分析」
    if (isActive(job)) void reloadCourses()
  }, [])

  const analyze = useCallback(async () => {
    if (!courseId) throw new Error('课程还没建好')
    try {
      return await startAnalyze(courseId)
    } catch (e) {
      // 已经有任务在跑：跟着它就行
      if (e instanceof ApiError && e.status === 409) {
        const { latestJob } = await getCourse(courseId)
        if (latestJob && isActive(latestJob)) return latestJob
      }
      throw e
    }
  }, [courseId])

  /** 识别一份；报价过期（页面图刚补上、设置变了）就重新报价再开始 */
  const startItem = useCallback(async (item: VisionItem) => {
    if (!courseId) throw new Error('课程还没建好')
    try {
      return await startVision(courseId, item.source.id, item.quote, item.pages)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409 && /报价/.test(e.message))) throw e
      const q = await getVisionQuote(courseId, item.source.id, { double: item.quote.double, again: item.quote.again, pages: item.pages })
      return await startVision(courseId, item.source.id, q, item.pages)
    }
  }, [courseId])

  const start = useAction(analyze, { onSuccess: follow })

  const recognize = useAction(
    async (items: VisionItem[], thenAnalyze: boolean) => {
      const [first, ...rest] = items
      if (!first) {
        setChain(null)
        return analyze()
      }
      setChain(rest.length || thenAnalyze ? { items: rest, thenAnalyze } : null)
      try {
        return await startItem(first)
      } catch (e) {
        setChain(null)
        throw e
      }
    },
    { onSuccess: follow },
  )
  const resume = useAction((jobId: string) => resumeJob(jobId), { onSuccess: follow })
  const cancel = useAction((jobId: string) => {
    setChain(null)
    return cancelJob(jobId)
  })

  /** 接力的下一棒：还有要识别的就接着识别，没有了就开始分析 */
  const next = useCallback(async () => {
    const c = chain.current
    if (!c) return
    const [item, ...rest] = c.items
    setChain(item && (rest.length || c.thenAnalyze) ? { items: rest, thenAnalyze: c.thenAnalyze } : null)
    if (!item && !c.thenAnalyze) return
    try {
      follow(item ? await startItem(item) : await analyze())
    } catch (e) {
      setChain(null)
      notifyError(e)
    }
  }, [analyze, follow, startItem])

  /** AnalysisCard 在任务结束时调用（每次订阅一次） */
  const onDone = useCallback((job: Job, live: boolean) => {
    setRunning(false)
    setLast(job)
    finishRef.current?.(job, live)
    if (!live || !chain.current) return
    if (job.kind === 'vision' && job.status === 'done') void next()
    else setChain(null)
  }, [next])

  /** AnalysisCard 在每一步做完时调用 */
  const onStep = useCallback((job: Job, live: boolean) => stepRef.current?.(job, live), [])

  return { run, running, last, relay, start, recognize, resume, cancel, onDone, onStep, follow }
}
