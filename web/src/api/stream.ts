/**
 * POST + SSE 流式响应（课堂和错题本助教的一轮回复）。EventSource 只能 GET，所以这里用 fetch 读 body。
 * 后端用 hono 的 streamSSE 写：每个事件 `event: <名字>\ndata: <JSON>\n\n`。
 * - HTTP 出错（含 401）和普通请求一样抛 ApiError，401 会切到「需要登录」。
 * - 流中途断开：抛 ApiError(0, …)；已经收到的事件照常回调过。
 * - signal 取消时抛 AbortError（用 isAbort 判断，不用提示）。
 */
import { ApiError, isAbort, offlineMessage, toError } from './client'

export interface StreamEvent {
  event: string
  data: unknown
}

export interface StreamOptions {
  headers?: Record<string, string>
  signal?: AbortSignal
  onEvent: (ev: StreamEvent) => void
}

export async function streamPost(path: string, body: unknown, opts: StreamOptions): Promise<void> {
  let res: Response
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { ...opts.headers, Accept: 'text/event-stream', 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      credentials: 'same-origin',
      signal: opts.signal,
    })
  } catch (e) {
    if (isAbort(e)) throw e
    throw new ApiError(0, offlineMessage())
  }
  if (!res.ok) throw await toError(res)
  if (!res.body) throw new ApiError(res.status, '服务没有返回内容')

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
      let cut: number
      while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, cut)
        buf = buf.slice(cut).replace(/^\r?\n\r?\n/, '')
        const ev = parseEvent(raw)
        if (ev) opts.onEvent(ev)
      }
    }
    const tail = parseEvent(buf)
    if (tail) opts.onEvent(tail)
  } catch (e) {
    if (isAbort(e)) throw e
    throw new ApiError(0, '连接中断了，重试一下')
  } finally {
    reader.releaseLock()
  }
}

function parseEvent(raw: string): StreamEvent | null {
  let event = 'message'
  const data: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    const i = line.indexOf(':')
    const field = i < 0 ? line : line.slice(0, i)
    const val = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '')
    if (field === 'event') event = val
    else if (field === 'data') data.push(val)
  }
  if (!data.length) return null
  const text = data.join('\n')
  try {
    return { event, data: JSON.parse(text) }
  } catch {
    return { event, data: text }
  }
}
