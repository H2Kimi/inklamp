/**
 * 「AI 接上没有」全站共用一份（侧栏、首页三步、建课、课堂、识别弹窗都看它）。
 * - useModelStatus()：GET /api/llm/model 的结果 + 最近一次连接测试的结论；第一次用时才取
 * - setModelStatus(next, test?)：设置页保存 / 清除后直接写进来，侧栏马上跟着变，不用刷新
 * - reloadModelStatus()：别处发现 Key 用不了（例如任务报「Key 无效」）时重取
 * 服务商名字（DeepSeek、Kimi…）从 GET /api/llm/model/providers 取一次，只在接上了的时候取。
 */
import { useEffect, useSyncExternalStore } from 'react'
import { ApiError, errorMessage, isAbort } from './client'
import { getModelProviders, getModelStatus, type ModelProvider, type ModelStatus } from './model'

export interface ModelStoreState {
  status: ModelStatus | undefined
  error: ApiError | null
  loading: boolean
  /** 最近一次连接测试：ok 能用、failed 用不了（Key 无效、余额不足）；没测过为 undefined */
  test: 'ok' | 'failed' | undefined
  providers: ModelProvider[] | undefined
}

let state: ModelStoreState = { status: undefined, error: null, loading: false, test: undefined, providers: undefined }
let started = false
let seq = 0
let providersAsked = false
const subs = new Set<() => void>()

function set(patch: Partial<ModelStoreState>) {
  state = { ...state, ...patch }
  for (const f of subs) f()
}

function loadProviders() {
  if (providersAsked) return
  providersAsked = true
  getModelProviders().then(
    (providers) => set({ providers }),
    () => {
      providersAsked = false
    },
  )
}

/** 重新取「接上没有」 */
export function reloadModelStatus(): Promise<void> {
  started = true
  const my = ++seq
  set({ loading: true })
  return getModelStatus().then(
    (status) => {
      if (my !== seq) return
      set({ status, error: null, loading: false })
      if (status.source !== 'none' && !status.providerName) loadProviders()
    },
    (e: unknown) => {
      if (my !== seq) return
      if (isAbort(e)) return set({ loading: false })
      set({ error: e instanceof ApiError ? e : new ApiError(0, errorMessage(e)), loading: false })
    },
  )
}

/** 设置页保存、清除、测过以后直接写进来。test 不传就保留原来的测试结论（清除时一起清掉） */
export function setModelStatus(status: ModelStatus, test?: 'ok' | 'failed') {
  seq++
  started = true
  set({ status, error: null, loading: false, test: status.source === 'none' ? undefined : (test ?? state.test) })
  if (status.source !== 'none' && !status.providerName) loadProviders()
}

/** 只记一次测试结论（「测一下」） */
export function setModelTest(test: 'ok' | 'failed') {
  set({ test })
}

const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => subs.delete(cb)
}
const snap = () => state

export function useModelStatus(): ModelStoreState & { ready: boolean | undefined; reload: () => Promise<void> } {
  const s = useSyncExternalStore(subscribe, snap, snap)
  useEffect(() => {
    if (!started) void reloadModelStatus()
  }, [])
  // ready：接上了没有；还没取到时是 undefined（界面先别下结论）
  const ready = s.status ? s.status.source !== 'none' : undefined
  return { ...s, ready, reload: reloadModelStatus }
}

/** 服务商的名字（DeepSeek、通义千问…）：后端直接给的 providerName，老后端从服务商列表里查；都没有时返回 undefined */
export function providerName(s: ModelStoreState): string | undefined {
  if (!s.status || s.status.source === 'none') return undefined
  const id = s.status.provider
  return s.status.providerName ?? s.providers?.find((p) => p.id === id)?.name
}
