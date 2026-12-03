/**
 * 模型正文（Markdown + $LaTeX$）→ 段落、列表、独立公式（纯函数，TutorText 和单测共用）。
 * - 空行分段、段内换行、`1.` / `-` 列表、`$$…$$` 独立公式（也认 `\[…\]`、`\(…\)`）、`#` 标题按加粗行、`>` 引用去掉记号。
 * - 流式（streaming）时，还没闭合的 `$$` 或 `$` 从起点往后先不显示，等闭合了再一起出来。
 */

export type Block =
  | { t: 'p'; lines: string[] }
  | { t: 'ol'; items: string[]; start: number }
  | { t: 'ul'; items: string[] }
  | { t: 'math'; tex: string }

const OL = /^\s*(\d{1,2})[.)、]\s+(.*)$/
const UL = /^\s*[-*•]\s+(.*)$/
const HEADING = /^\s*#{1,6}\s+(.*)$/
const QUOTE = /^\s*>\s?/

/** 文字段落（不含 $$）→ 段落和列表 */
function textBlocks(s: string, out: Block[]) {
  let cur: Block | null = null
  const flush = () => {
    if (cur) out.push(cur)
    cur = null
  }
  for (const raw of s.split('\n')) {
    const line = raw.replace(/\s+$/, '').replace(QUOTE, '')
    if (!line.trim()) {
      flush()
      continue
    }
    const ol = OL.exec(line)
    const ul = ol ? null : UL.exec(line)
    if (ol) {
      if (cur?.t !== 'ol') {
        flush()
        cur = { t: 'ol', items: [], start: Number(ol[1]) || 1 }
      }
      cur.items.push(ol[2])
    } else if (ul) {
      if (cur?.t !== 'ul') {
        flush()
        cur = { t: 'ul', items: [] }
      }
      cur.items.push(ul[1])
    } else if (cur && (cur.t === 'ol' || cur.t === 'ul') && /^\s{2,}\S/.test(raw)) {
      // 列表项的续行
      cur.items[cur.items.length - 1] += ` ${line.trim()}`
    } else {
      const h = HEADING.exec(line)
      const text = h ? `**${h[1].replace(/\*\*/g, '')}**` : line.trim()
      if (cur?.t !== 'p') {
        flush()
        cur = { t: 'p', lines: [] }
      }
      cur.lines.push(text)
    }
  }
  flush()
}

/** 去掉还没闭合的单个 $（流式的最后一段） */
function cutOpenInline(s: string): string {
  let open = -1
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') {
      i++
      continue
    }
    if (s[i] === '$') open = open < 0 ? i : -1
  }
  return open < 0 ? s : s.slice(0, open)
}

export function parseBlocks(input: string, streaming = false): Block[] {
  // 统一定界符：\[…\] → $$…$$，\(…\) → $…$
  const s = input
    .replace(/\r\n?/g, '\n')
    // 前面再有一个反斜杠的是换行（\\[2pt]），不算定界符
    .replace(/(?<!\\)\\\[([\s\S]*?)(?<!\\)\\\]/g, (_, x: string) => `$$${x}$$`)
    .replace(/(?<!\\)\\\(([\s\S]*?)(?<!\\)\\\)/g, (_, x: string) => `$${x.trim()}$`)
  const parts = s.split('$$')
  const out: Block[] = []
  // 奇数段是公式；段数为偶数说明最后一个 $$ 没闭合
  const unclosed = parts.length % 2 === 0
  parts.forEach((p, i) => {
    const last = i === parts.length - 1
    if (i % 2 === 1) {
      if (last && unclosed) {
        if (!streaming) textBlocks(`$$${p}`, out)
        return
      }
      const tex = p.trim()
      if (tex) out.push({ t: 'math', tex })
      return
    }
    textBlocks(streaming && last ? cutOpenInline(p) : p, out)
  })
  return out
}

/* ------------------------------ 裸写的 LaTeX ------------------------------ */

/** 一串 ASCII 公式字符（中间可以有空格），首尾是字母、数字、括号或反斜杠 */
const MATH_RUN = /[A-Za-z0-9\\([|][A-Za-z0-9\\{}()[\]|^_=+\-*/.,'<> ]*[A-Za-z0-9})\]|']|[A-Za-z0-9]/g
/** 真的是公式：带下标、上标，或者反斜杠命令 */
const MATH_FEATURE = /[A-Za-z0-9)}\]][_^](?:\{[^{}]*\}|[A-Za-z0-9])|\\[A-Za-z]+/
/** 公式片段：$$…$$ 或 $…$ */
const MATH_SPAN = /\$\$[\s\S]*?\$\$|\$[^$\n]*?\$/g

function wrapBare(gap: string): string {
  return gap.replace(MATH_RUN, (run) => {
    const t = run.trim()
    // snake_case 这种单词不算
    if (!MATH_FEATURE.test(t) || /^[A-Za-z]{3,}(?:_[A-Za-z]{3,})+$/.test(t)) return run
    const lead = run.slice(0, run.indexOf(t))
    return `${lead}$${t}$${run.slice(lead.length + t.length)}`
  })
}

/**
 * 公式外面裸写的 LaTeX 补上 $…$：模型偶尔漏写 $，例如「不会用 A_{ij}，A_{ij}=(-1)^{i+j}M_{ij}」「再讲一遍 A_{ij} 怎么定符号」。
 * 只认带下标、上标或反斜杠命令的一串 ASCII 字符（中文、全角标点会断开）；已经在 $…$、$$…$$ 里的不动；
 * 没闭合的 $ 之后不动（流式时后半段还没到）。
 */
export function autoMath(s: string): string {
  if (!/[_^\\]/.test(s)) return s
  const out: string[] = []
  let last = 0
  for (const m of s.matchAll(MATH_SPAN)) {
    out.push(wrapBare(s.slice(last, m.index)), m[0])
    last = m.index + m[0].length
  }
  const rest = s.slice(last)
  const open = rest.indexOf('$')
  out.push(open < 0 ? wrapBare(rest) : wrapBare(rest.slice(0, open)) + rest.slice(open))
  return out.join('')
}

/** 截短到大约 max 个字（结尾加「…」）：先补上裸写的 $，不切进公式里（一个公式按 3 个字算） */
export function clipMathText(s: string, max: number): string {
  const t = autoMath(s.replace(/\s+/g, ' ').trim())
  let n = 0
  let out = ''
  for (const part of t.split(/(\$[^$]*\$)/)) {
    if (!part) continue
    const isMath = part.length > 1 && part.startsWith('$') && part.endsWith('$')
    const w = isMath ? 3 : part.length
    if (n + w > max) {
      if (!isMath) out += part.slice(0, Math.max(0, max - n))
      return `${out.trimEnd()}…`
    }
    out += part
    n += w
  }
  return out
}

/**
 * 一行交给 Rich 之前：去掉行内代码的反引号（Rich 不认）；流式中 ** 不成对时去掉最后那个（后半段还没到），
 * 免得半截加粗露出星号；公式外面裸写的 LaTeX 补上 $。加粗本身（包括加粗里带公式）由 Rich 处理。
 */
export function inlineText(text: string, streaming = false): string {
  let t = autoMath(text.replace(/`([^`\n]+)`/g, '$1'))
  if (streaming && (t.split('**').length - 1) % 2 === 1) {
    const i = t.lastIndexOf('**')
    t = t.slice(0, i) + t.slice(i + 2)
  }
  return t
}

/** 独立公式交给 Rich 的写法：$$…$$ 按块（displayMode）渲染，不在运算符处断行 */
export const displayMath = (tex: string) => `$$${tex.replace(/\$/g, '')}$$`
