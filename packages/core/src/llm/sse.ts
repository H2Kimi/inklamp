/**
 * 按空行切分流式响应并拼好每个事件的 data 字段。
 * 结束信号由协议层解释。以冒号开头的是注释，切分时跳过。
 */

export interface SseChunk {
  /** data 行拼起来的原文 */
  data: string
}

/** 把字节流切成事件；每个事件回调一次 data。流本身出错时原样抛出 */
export async function readSse(body: ReadableStream<Uint8Array>, onData: (data: string) => void | 'stop'): Promise<void> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let data: string[] = []
  const flush = (): boolean => {
    if (!data.length) return false
    const d = data.join('\n')
    data = []
    return onData(d) === 'stop'
  }
  const handleLine = (line: string): boolean => {
    if (line === '') return flush()
    if (line.startsWith(':')) return false
    const i = line.indexOf(':')
    const field = i < 0 ? line : line.slice(0, i)
    const val = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '')
    if (field === 'data') data.push(val)
    return false
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '')
        buf = buf.slice(nl + 1)
        if (handleLine(line)) return
      }
    }
    buf += dec.decode()
    if (buf) handleLine(buf.replace(/\r$/, ''))
    flush()
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* 已经释放 */
    }
  }
}
