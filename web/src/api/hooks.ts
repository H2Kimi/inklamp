/**
 * 数据 hook：
 * - useApi：GET 类请求的加载 / 错误 / 刷新；依赖变了自动重取（并取消上一次）
 * - useAction：提交类请求的进行中状态；出错默认弹全局提示
 * - useJobEvents：订阅分析任务进度（SSE），断线退回轮询
 */
import { type DependencyList, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { notifyError } from '../lib/notify'
import { ApiError, errorMessage, isAbort } from './client'
import { getJob, jobEventsUrl } from './index'
import { JOB_TERMINAL, type Job, type JobLogEvent, type JobStatusEvent, type JobStepEvent } from './types'

/** 总是指向最新值的 ref（回调放进 effect 里用，不必进依赖） */
function useLatest<T>(value: T) {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}

function toApiError(e: unknown): ApiError {
  return e instanceof ApiError ? e : new ApiError(0, errorMessage(e))
}

/* ============================== useApi ============================== */

export interface ApiState<T> {
  /** 当前依赖下最近一次成功的数据；依赖变化时清空 */
  data: T | undefined
  error: ApiError | null
  /** 有请求在途（首次加载或 reload） */
  loading: boolean
  /** 重新请求（保留现有数据直到新数据回来）；返回的 Promise 不会 reject */
  reload: () => Promise<void>
  /** 本地改数据（例如提交后接口直接返回了新全貌，不必再取一次） */
  setData: (next: T | ((prev: T | undefined) => T)) => void
}

/**
 * const { data, error, loading, reload } = useApi((signal) => getPoints(courseId, signal), [courseId])
 * - enabled: false 时不请求（例如 id 还没有）
 */
export function useApi<T>(fetcher: (signal: AbortSignal) => Promise<T>, deps: DependencyList, opts?: { enabled?: boolean }): ApiState<T> {
  const enabled = opts?.enabled ?? true
  // 状态记下它属于哪组 deps：deps 一变，渲染时就当作「没数据、加载中」，不会闪一下旧数据
  const [state, setState] = useState<{ data: T | undefined; error: ApiError | null; loading: boolean; deps: DependencyList | null }>({
    data: undefined,
    error: null,
    loading: false,
    deps: null,
  })
  const fetcherRef = useLatest(fetcher)
  const depsRef = useLatest(deps)
  const enabledRef = useLatest(enabled)
  const ctrlRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)

  const run = useCallback(async () => {
    ctrlRef.current?.abort()
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    const seq = ++seqRef.current
    const d = depsRef.current
    setState((s) => (sameDeps(s.deps, d) ? { ...s, loading: true } : { data: undefined, error: null, loading: true, deps: d }))
    try {
      const data = await fetcherRef.current(ctrl.signal)
      if (seq === seqRef.current) setState({ data, error: null, loading: false, deps: d })
    } catch (e) {
      if (isAbort(e) || seq !== seqRef.current) return
      setState((s) => ({ ...s, error: toApiError(e), loading: false, deps: d }))
    }
  }, [fetcherRef, depsRef])

  useEffect(() => {
    if (!enabled) return
    void run()
    // 卸载或 deps 变化：作废在途请求（包括期间 reload 发出的那个）
    const cancel = () => {
      seqRef.current++
      ctrlRef.current?.abort()
    }
    return cancel
    // deps 由调用方给出（和 useEffect 一样）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, run, ...deps])

  const reload = useCallback(() => (enabledRef.current ? run() : Promise.resolve()), [run, enabledRef])
  const setData = useCallback(
    (next: T | ((prev: T | undefined) => T)) => {
      setState((s) => ({ ...s, data: typeof next === 'function' ? (next as (p: T | undefined) => T)(s.data) : next, deps: depsRef.current }))
    },
    [depsRef],
  )

  if (!enabled) return { data: undefined, error: null, loading: false, reload, setData }
  if (!sameDeps(state.deps, deps)) return { data: undefined, error: null, loading: true, reload, setData }
  return { data: state.data, error: state.error, loading: state.loading, reload, setData }
}

function sameDeps(a: DependencyList | null, b: DependencyList): boolean {
  return !!a && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
}

/* ============================== useAction ============================== */

export interface ActionState<A extends unknown[], R> {
  /** 执行；出错时返回 undefined（错误已提示 / 存在 error 里），不会 reject */
  run: (...args: A) => Promise<R | undefined>
  pending: boolean
  error: ApiError | null
}

/**
 * const save = useAction((name: string) => updateCourse(id, { name }), { onSuccess: () => reloadCourses() })
 * <Button isPending={save.pending} onPress={() => save.run(name)}>保存</Button>
 * - silent: true 时出错不弹全局提示（页面自己显示 save.error）
 */
export function useAction<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  opts?: { onSuccess?: (result: R) => void; silent?: boolean },
): ActionState<A, R> {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const fnRef = useLatest(fn)
  const optsRef = useLatest(opts)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const run = useCallback(async (...args: A) => {
    setPending(true)
    setError(null)
    try {
      const r = await fnRef.current(...args)
      if (mounted.current) setPending(false)
      optsRef.current?.onSuccess?.(r)
      return r
    } catch (e) {
      if (mounted.current) {
        setPending(false)
        if (!isAbort(e)) setError(toApiError(e))
      }
      if (!optsRef.current?.silent) notifyError(e)
      return undefined
    }
  }, [fnRef, optsRef])

  return { run, pending, error }
}

/* ============================== useJobEvents ============================== */

export interface JobEventsState {
  /** 任务全貌（snapshot 之后按 step / job 事件就地更新） */
  job: Job | null
  /** log 事件（最近 200 条） */
  logs: JobLogEvent[]
  /** 正在用哪种方式跟进度 */
  via: 'sse' | 'poll' | 'idle'
  /** 任务已结束（done / failed / canceled） */
  done: boolean
  error: ApiError | null
}

const POLL_MS = 1500
const EMPTY_EVENTS: JobEventsState = { job: null, logs: [], via: 'idle', done: false, error: null }
const MAX_LOGS = 200

function applyStep(job: Job, e: JobStepEvent): Job {
  const steps = job.steps.slice()
  const i = steps.findIndex((s) => s.key === e.key)
  const idx = i >= 0 ? i : e.index
  const prev = steps[idx] ?? { key: e.key, label: e.label, status: 'pending' as const, runs: 0 }
  const next = { ...prev, key: e.key, label: e.label, status: e.status }
  if (e.result !== undefined) next.result = e.result
  if (e.error !== undefined) next.error = e.error
  else if (e.status !== 'failed') delete next.error
  if (e.budget) next.budget = true
  else delete next.budget
  if (e.status === 'running') next.runs = (prev.runs ?? 0) + 1
  steps[idx] = next
  const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
  return { ...job, steps, progress: { done, total: steps.length }, status: job.status === 'queued' ? 'running' : job.status }
}

/**
 * const { job, logs, done } = useJobEvents(jobId, { onDone: (job) => reload(), onStep: (job) => … })
 * - jobId 为空时什么都不做
 * - onStep：有一步做完（done / failed / skipped）时调用，例如识别每做完一页就刷新页列表
 * - 先连 SSE（/api/jobs/:id/events）；连接出错时改成每 1.5 秒轮询 GET /api/jobs/:id，直到任务结束
 * - 任务结束后关闭连接，并用 GET 取一次最终全貌；onDone 只调一次
 */
export function useJobEvents(
  jobId: string | null | undefined,
  opts?: { onDone?: (job: Job) => void; onStep?: (job: Job) => void },
): JobEventsState {
  // 状态带上它属于哪个 jobId；jobId 变了直接按空状态渲染，不在 effect 里同步重置
  const [state, setState] = useState<JobEventsState & { for: string | null }>({ ...EMPTY_EVENTS, for: null })
  const onDone = useLatest(opts?.onDone)
  const onStep = useLatest(opts?.onStep)

  useEffect(() => {
    if (!jobId) return
    const update = (fn: (s: JobEventsState) => Partial<JobEventsState>) =>
      setState((prev) => {
        const base: JobEventsState = prev.for === jobId ? prev : { ...EMPTY_EVENTS, via: 'sse' }
        return { ...base, ...fn(base), for: jobId }
      })
    let stopped = false
    let finished = false
    let current: Job | null = null
    let es: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const ctrl = new AbortController()

    const ended = (j: Job | null) => j?.steps.filter((st) => st.status === 'done' || st.status === 'failed' || st.status === 'skipped').length ?? 0
    const setJob = (job: Job) => {
      const before = current
      current = job
      update(() => ({ job, error: null }))
      // 第一次拿到全貌（snapshot / 第一次轮询）不算；之后做完的步数变多了就通知
      if (before && ended(job) > ended(before)) onStep.current?.(job)
    }

    const finish = async () => {
      if (finished) return
      finished = true
      es?.close()
      es = null
      try {
        current = await getJob(jobId, ctrl.signal)
      } catch {
        /* 用手上的 */
      }
      if (stopped) return
      const final = current
      update((s) => ({ job: final ?? s.job, done: true, via: 'idle' }))
      if (final) onDone.current?.(final)
    }

    const poll = async () => {
      if (stopped || finished) return
      try {
        const job = await getJob(jobId, ctrl.signal)
        if (stopped) return
        setJob(job)
        update(() => ({ via: 'poll' }))
        if (JOB_TERMINAL.includes(job.status)) return void finish()
      } catch (e) {
        if (stopped || isAbort(e)) return
        const err = toApiError(e)
        update(() => ({ error: err }))
        // 任务不存在、需要登录：不再重试
        if (err.status === 404 || err.status === 401 || err.status === 403) return
      }
      timer = setTimeout(poll, POLL_MS)
    }

    const fallback = () => {
      es?.close()
      es = null
      if (stopped || finished) return
      update(() => ({ via: 'poll' }))
      void poll()
    }

    const parse = <T,>(ev: Event): T | null => {
      try {
        return JSON.parse((ev as MessageEvent<string>).data) as T
      } catch {
        return null
      }
    }

    if (typeof EventSource === 'undefined') fallback()
    else {
      es = new EventSource(jobEventsUrl(jobId))
      es.addEventListener('snapshot', (ev) => {
        const job = parse<Job>(ev)
        if (!job || stopped) return
        setJob(job)
        if (JOB_TERMINAL.includes(job.status)) void finish()
      })
      es.addEventListener('step', (ev) => {
        const e = parse<JobStepEvent>(ev)
        if (!e || stopped || !current) return
        setJob(applyStep(current, e))
      })
      es.addEventListener('log', (ev) => {
        const e = parse<JobLogEvent>(ev)
        if (!e || stopped) return
        update((s) => ({ logs: [...s.logs, e].slice(-MAX_LOGS) }))
      })
      es.addEventListener('job', (ev) => {
        const e = parse<JobStatusEvent>(ev)
        if (!e || stopped) return
        if (current) {
          const job: Job = { ...current, status: e.status }
          if (e.error) job.error = e.error
          if (e.budget) job.budget = true
          setJob(job)
        }
        // 服务端发完结束事件就关连接；先自己关掉，免得 EventSource 自动重连
        if (JOB_TERMINAL.includes(e.status)) void finish()
      })
      // 连接失败或中途断开（任务结束时我们已经先 close 了，不会走到这里）
      es.onerror = () => {
        if (!finished) fallback()
      }
    }

    return () => {
      stopped = true
      es?.close()
      ctrl.abort()
      if (timer) clearTimeout(timer)
    }
  }, [jobId, onDone, onStep])

  if (!jobId) return EMPTY_EVENTS
  if (state.for !== jobId) return { ...EMPTY_EVENTS, via: 'sse' }
  const { for: _for, ...rest } = state
  return rest
}
