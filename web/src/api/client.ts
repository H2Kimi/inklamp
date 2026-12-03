/**
 * fetch 封装：同源、带 cookie、JSON；错误统一成 ApiError（message 就是后端给的中文 error）。
 * 401 会把全局「需要登录」状态置为 true，App 整页显示登录提示。
 */
import { useSyncExternalStore } from 'react'

export class ApiError extends Error {
  /** HTTP 状态码；0 = 连不上服务 */
  status: number
  needLogin: boolean
  /** 错误响应的原始 JSON（有的话） */
  data: unknown
  constructor(status: number, message: string, opts?: { needLogin?: boolean; data?: unknown }) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.needLogin = opts?.needLogin ?? false
    this.data = opts?.data
  }
}

/** 请求被取消（组件卸载、依赖变了）。这类错误不用提示 */
export function isAbort(e: unknown): boolean {
  return e instanceof DOMException ? e.name === 'AbortError' : e instanceof Error && e.name === 'AbortError'
}

/** 任意错误 → 给用户看的一句中文 */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error && e.message) return e.message
  return '出错了'
}

/* ---------------------- 连不上本地服务 ---------------------- */

/**
 * 这次是怎么启动的（App 一打开就从 GET /login/launch 取一次记在这里）：服务关掉以后再也取不到了，提示要靠它。
 * 便携版学生关掉黑窗口后看到的是「Inklamp 已经关了…」，从源码启动才是开发者的说法（审查 0-2 之后补，#9 / #14）；
 * desktop = 装好的桌面 App（没有解压出来的文件夹和「启动」，重新打开 Inklamp 就行）。
 */
export type LaunchMode = 'portable' | 'source' | 'desktop'
let launchMode: LaunchMode | null = null

export function rememberLaunch(mode: LaunchMode) {
  launchMode = mode
}

/** 记下的启动方式（还没取到是 null） */
export const launchModeNow = (): LaunchMode | null => launchMode

/** 连不上本地服务时给学生看的一句话；没取到启动方式时，开发模式按源码说，其余按便携版说 */
export function offlineMessage(): string {
  const dev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true
  if (launchMode === 'source' || (launchMode === null && dev)) return '连不上本地服务，确认它还在运行'
  if (launchMode === 'desktop') return 'Inklamp 已经关了：重新打开 Inklamp 就行'
  return 'Inklamp 已经关了：回到解压出来的文件夹，再双击「启动」'
}

/** 这个错误是不是「连不上本地服务」（请求根本没发出去，或者页面的代码文件取不到了） */
export function isOffline(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 0 && e.message === offlineMessage()
  const m = e instanceof Error ? e.message : ''
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to fetch/i.test(m)
}

/* ---------------------- 全局「需要登录」状态 ---------------------- */

let needLogin = false
const loginSubs = new Set<() => void>()

export function setNeedLogin(v: boolean) {
  if (needLogin === v) return
  needLogin = v
  for (const f of loginSubs) f()
}

export function getNeedLogin() {
  return needLogin
}

export function useNeedLogin(): boolean {
  return useSyncExternalStore(
    (cb) => {
      loginSubs.add(cb)
      return () => loginSubs.delete(cb)
    },
    getNeedLogin,
    getNeedLogin,
  )
}

/* ---------------------- 请求 ---------------------- */

export type QueryParams = Record<string, string | number | boolean | null | undefined>

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** 普通对象按 JSON 发；FormData 原样发（multipart） */
  body?: unknown
  query?: QueryParams
  signal?: AbortSignal
  /** 页面关掉、跳走时也要发完（考场离开前存最后一次作答） */
  keepalive?: boolean
}

export function withQuery(path: string, query?: QueryParams): string {
  if (!query) return path
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `${path}${path.includes('?') ? '&' : '?'}${s}` : path
}

async function send(path: string, opts: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  let body: BodyInit | undefined
  if (opts.body instanceof FormData) body = opts.body
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }
  let res: Response
  try {
    res = await fetch(withQuery(path, opts.query), {
      method: opts.method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      body,
      credentials: 'same-origin',
      signal: opts.signal,
      ...(opts.keepalive ? { keepalive: true } : {}),
    })
  } catch (e) {
    if (isAbort(e)) throw e
    throw new ApiError(0, offlineMessage())
  }
  if (!res.ok) throw await toError(res)
  return res
}

export async function toError(res: Response): Promise<ApiError> {
  let data: unknown
  try {
    data = await res.json()
  } catch {
    data = undefined
  }
  const d = (data && typeof data === 'object' ? data : {}) as { error?: unknown; needLogin?: unknown }
  const msg = typeof d.error === 'string' && d.error ? d.error : res.status === 502 || res.status === 504 ? offlineMessage() : `请求失败（${res.status}）`
  // 后端约定 401 带 needLogin: true；没带这个字段的 401 也按需要登录处理（只有显式 false 才不算）
  const login = res.status === 401 && d.needLogin !== false
  if (login) setNeedLogin(true)
  return new ApiError(res.status, msg, { needLogin: login, data })
}

/** 发请求并解析 JSON；204 或空响应返回 undefined */
export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await send(path, opts)
  const text = await res.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new ApiError(res.status, '服务返回的内容看不懂')
  }
}

/** 下载二进制（例如课程包），文件名取自 Content-Disposition */
export async function requestBlob(path: string, opts: RequestOptions = {}): Promise<{ blob: Blob; fileName: string | null }> {
  const res = await send(path, { ...opts, method: opts.method ?? 'GET' })
  return { blob: await res.blob(), fileName: fileNameFrom(res.headers.get('content-disposition')) }
}

function fileNameFrom(cd: string | null): string | null {
  if (!cd) return null
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(cd)
  if (star) {
    try {
      return decodeURIComponent(star[1].trim())
    } catch {
      /* 落到下面 */
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(cd)
  return plain ? plain[1].trim() : null
}

/** 把 Blob 存成文件（触发浏览器下载） */
export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
