/**
 * 带公式的短文本：截断时不切进公式里，没闭合的公式整段去掉。
 * 下课要点、记忆、问题、开场回顾的原因都用它（以前按字数硬截，会留下 `$\begin{pmatrix}…` 这种没闭合的公式，
 * 记忆抽屉露出原始 LaTeX，之后每节课的记忆上下文里也带着这段坏公式）。
 * 认的公式定界符：$$…$$、$…$、\[…\]、\(…\)；\$ 是普通的美元符号。
 */

interface Piece {
  text: string
  math: boolean
  /** 公式找到了结束定界符 */
  closed: boolean
}

const DELIMS: readonly [string, string][] = [
  ['$$', '$$'],
  ['\\[', '\\]'],
  ['\\(', '\\)'],
  ['$', '$'],
]

/** 从 from 开始找没被反斜杠转义的 close */
function findClose(s: string, close: string, from: number): number {
  let i = from
  for (;;) {
    const j = s.indexOf(close, i)
    if (j < 0) return -1
    if (close.startsWith('$') && j > 0 && s[j - 1] === '\\') {
      i = j + 1
      continue
    }
    return j
  }
}

/** 切成正文和公式块 */
function pieces(s: string): Piece[] {
  const out: Piece[] = []
  let buf = ''
  let i = 0
  while (i < s.length) {
    if (s[i] === '\\' && s[i + 1] === '$') {
      buf += '\\$'
      i += 2
      continue
    }
    const d = DELIMS.find(([open]) => s.startsWith(open, i))
    if (!d) {
      buf += s[i]
      i++
      continue
    }
    if (buf) out.push({ text: buf, math: false, closed: true })
    buf = ''
    const [open, close] = d
    const j = findClose(s, close, i + open.length)
    if (j < 0) {
      out.push({ text: s.slice(i), math: true, closed: false })
      return out
    }
    out.push({ text: s.slice(i, j + close.length), math: true, closed: true })
    i = j + close.length
  }
  if (buf) out.push({ text: buf, math: false, closed: true })
  return out
}

const TRAILING_PUNCT = /[\s，,、；;：:（(「『]+$/u

/** 正文里一段连续的 ASCII 公式字符（中文、全角标点把它断开） */
const BARE_RUN = /[A-Za-z0-9\\{}()[\]^_+\-*/=|.,'<> ]+/g
/** 像 LaTeX：有命令（\frac）、带花括号的上下标（A_{ij}、^{-1}），或短记号的单字符上下标（x^2、M_1、(-1)^n；snake_case 不算） */
const BARE_TRIGGER = /\\[a-zA-Z]+|[_^]\{|(?:^|[^A-Za-z])[A-Za-z]{1,2}[_^][A-Za-z0-9(-]|[)}\]\d][_^][A-Za-z0-9(-]/

function bracesBalanced(s: string): boolean {
  let d = 0
  for (const ch of s) {
    if (ch === '{') d++
    else if (ch === '}' && --d < 0) return false
  }
  return d === 0
}

/**
 * 没写 $ 的公式补上 $…$：模型偶尔把记忆、问题写成「不会用代数余子式 A_{ij}」，界面会露出原始 LaTeX。
 * 只处理公式外面的正文；看起来像 LaTeX（有命令或上下标）、花括号配对的一段 ASCII 才包起来，两头的空格和标点留在外面。
 */
export function wrapBareMath(s: string): string {
  if (!BARE_TRIGGER.test(s)) return s
  return pieces(s)
    .map((p) =>
      p.math
        ? p.text
        : p.text.replace(BARE_RUN, (run) => {
            const m = /^([\s.,']*)([\s\S]*?)([\s.,']*)$/.exec(run)!
            const core = m[2]
            if (!core || !BARE_TRIGGER.test(core) || !bracesBalanced(core)) return run
            return `${m[1]}$${core}$${m[3]}`
          }),
    )
    .join('')
}

/** 去掉没闭合的公式（连同它后面的内容），没写 $ 的公式补上；其余原样 */
export function repairMath(s: string): string {
  const ps = pieces(s)
  if (ps.every((p) => p.closed)) return wrapBareMath(s)
  return wrapBareMath(
    ps
      .filter((p) => p.closed)
      .map((p) => p.text)
      .join('')
      .replace(TRAILING_PUNCT, ''),
  )
}

/** 文本里的公式定界符都配对了 */
export function mathBalanced(s: string): boolean {
  return pieces(s).every((p) => p.closed)
}

/**
 * 规整空白后截到 max 个字以内（按 Unicode 码点算）。超长时只在公式外面截，截到的位置落在公式里就把整个公式丢掉，
 * 截过的结尾加「…」（算在 max 里）。没闭合的公式先去掉。
 */
export function clipMath(s: unknown, max: number): string {
  if (typeof s !== 'string') return ''
  const t = wrapBareMath(s.replace(/\s+/g, ' ').trim())
  const all = pieces(t)
  const ps = all.filter((p) => p.closed)
  const whole = ps.length === all.length ? t : ps.map((p) => p.text).join('').replace(TRAILING_PUNCT, '').trim()
  if (Array.from(whole).length <= max) return whole
  const budget = Math.max(0, max - 1)
  let out = ''
  let n = 0
  for (const p of ps) {
    const chars = Array.from(p.text)
    if (n + chars.length <= budget) {
      out += p.text
      n += chars.length
      continue
    }
    if (!p.math) out += chars.slice(0, budget - n).join('')
    break
  }
  out = out.replace(TRAILING_PUNCT, '').trim()
  return out ? `${out}…` : ''
}
