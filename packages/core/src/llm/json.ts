/**
 * 从模型回复里取出 JSON。
 * 兼容：纯 JSON、```json 代码块包裹、前后夹杂说明文字（取第一个配平的 {...} 或 [...]）。
 */

/** 取 JSON 失败时抛出，message 会原样回传给模型作为重试原因 */
export class JsonExtractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JsonExtractError'
  }
}

export function extractJson(text: string): unknown {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new JsonExtractError('回复为空，没有 JSON')
  }
  const s = text.trim().replace(/^\uFEFF/, '')

  // 1. 整段就是 JSON
  const direct = tryParse(s)
  if (direct.ok) return direct.value

  // 2. 代码块：```json ... ``` 或 ``` ... ```（可能有多个，取第一个能解析的）
  const fence = /```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)```/g
  for (const m of s.matchAll(fence)) {
    const r = tryParse(m[1].trim())
    if (r.ok) return r.value
  }
  // 代码块没闭合（输出被截断时常见）：取开头 ``` 之后的全部
  const open = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n/.exec(s)
  if (open) {
    const r = tryParse(s.slice(open[0].length).replace(/```\s*$/, '').trim())
    if (r.ok) return r.value
  }

  // 3. 从第一个 { 或 [ 开始找配平的片段
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c !== '{' && c !== '[') continue
    const end = findBalancedEnd(s, i)
    if (end < 0) continue
    const r = tryParse(s.slice(i, end + 1))
    if (r.ok) return r.value
  }

  throw new JsonExtractError(`回复里找不到合法的 JSON（${direct.error}）`)
}

function tryParse(s: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(s) }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** 从 start 处的 { 或 [ 开始，跳过字符串里的括号，返回配平的结束下标；找不到返回 -1 */
function findBalancedEnd(s: string, start: number): number {
  const stack: string[] = []
  let inStr = false
  let esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') stack.push('}')
    else if (c === '[') stack.push(']')
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return -1
      if (stack.length === 0) return i
    }
  }
  return -1
}
