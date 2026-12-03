/**
 * Word 的 EQ 域（老版本 Word / WPS 里常见的「公式域」）→ LaTeX。
 * 支持常见开关：\f 分式、\r 根式、\s 上下标、\b 括号、\a 数组、\o 叠加（含带圈数字）、\i 积分/求和、\x 方框、\d 位移、\l 列表。
 */
import { joinTex, unicodeMathToLatex } from './omml.ts'

interface EqOpt {
  name: string
  val: string
}

const CHAR_OPTS = new Set(['lc', 'rc', 'bc', 'fc', 'vc'])
const MIRROR: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>', '|': '|' }

function lr(c: string): string {
  if (!c) return '.'
  if (c === '{') return '\\{'
  if (c === '}') return '\\}'
  if (c === '<') return '\\langle'
  if (c === '>') return '\\rangle'
  return c
}

class EqParser {
  private readonly s: string
  private i = 0

  constructor(s: string) {
    this.s = s
  }

  private letters(): string {
    const m = /^[A-Za-z]+/.exec(this.s.slice(this.i))
    const v = m ? m[0] : ''
    this.i += v.length
    return v
  }

  parseSeq(stops: Set<string>): string {
    const parts: string[] = []
    let text = ''
    const flush = () => {
      // 域代码里的空格只是分隔，不输出
      const t = text.trim()
      if (t) parts.push(unicodeMathToLatex(t))
      text = ''
    }
    while (this.i < this.s.length) {
      const c = this.s[this.i]
      if (stops.has(c)) break
      if (c === '\\') {
        const next = this.s[this.i + 1] ?? ''
        if (/[A-Za-z]/.test(next)) {
          flush()
          parts.push(this.command())
          continue
        }
        text += next // 转义的字面字符：\, \( \) \\
        this.i += 2
        continue
      }
      if (c === '(') {
        flush()
        this.i++
        const inner = this.parseSeq(new Set([')']))
        this.i++
        parts.push(`(${inner})`)
        continue
      }
      text += c
      this.i++
    }
    flush()
    return joinTex(parts)
  }

  private args(): string[] {
    const out: string[] = []
    for (;;) {
      out.push(this.parseSeq(new Set([',', ';', ')'])).trim())
      const c = this.s[this.i]
      if (c === ',' || c === ';') {
        this.i++
        continue
      }
      if (c === ')') this.i++
      break
    }
    return out
  }

  private command(): string {
    this.i++ // 跳过反斜杠
    const name = this.letters().toLowerCase()
    const opts: EqOpt[] = []
    while (this.s[this.i] === '\\' && /[A-Za-z]/.test(this.s[this.i + 1] ?? '')) {
      this.i++
      const on = this.letters().toLowerCase()
      let val = ''
      if (CHAR_OPTS.has(on)) {
        if (this.s[this.i] === '\\') {
          val = this.s[this.i + 1] ?? ''
          this.i += 2
        } else {
          val = this.s[this.i] ?? ''
          this.i++
        }
      } else {
        const m = /^-?\d*(\.\d+)?/.exec(this.s.slice(this.i))
        val = m ? m[0] : ''
        this.i += val.length
      }
      opts.push({ name: on, val })
    }
    while (this.s[this.i] === ' ') this.i++
    let args: string[] = []
    if (this.s[this.i] === '(') {
      this.i++
      args = this.args()
    }
    return render(name, opts, args)
  }
}

function render(name: string, opts: EqOpt[], args: string[]): string {
  const opt = (n: string) => opts.find((o) => o.name === n)
  switch (name) {
    case 'f':
      return `\\frac{${args[0] ?? ''}}{${args[1] ?? ''}}`
    case 'r':
      if (args.length >= 2) return args[0] ? `\\sqrt[${args[0]}]{${args[1]}}` : `\\sqrt{${args[1]}}`
      return `\\sqrt{${args[0] ?? ''}}`
    case 's': {
      const body = args.join('')
      if (opt('up') || opt('ai')) return `^{${body}}`
      if (opt('do') || opt('di')) return `_{${body}}`
      if (args.length >= 2) return `\\genfrac{}{}{0pt}{}{${args[0]}}{${args[1]}}`
      return body
    }
    case 'b': {
      const lc = opt('lc')?.val
      const rc = opt('rc')?.val
      const bc = opt('bc')?.val
      const any = lc !== undefined || rc !== undefined || bc !== undefined
      const left = any ? (lc ?? bc ?? '') : '('
      const right = any ? (rc ?? (bc !== undefined ? (MIRROR[bc] ?? bc) : '')) : ')'
      const inner = args.join(',')
      if (left === '{' && right === '' && /^\\begin\{matrix\}/.test(inner)) return inner.replace(/matrix\}/g, 'cases}')
      return `\\left${lr(left)}${inner}\\right${lr(right)}`
    }
    case 'a': {
      const cols = Math.max(1, Number(opt('co')?.val || '1'))
      const rows: string[] = []
      for (let k = 0; k < args.length; k += cols) rows.push(args.slice(k, k + cols).join('&'))
      return `\\begin{matrix}${rows.join('\\\\')}\\end{matrix}`
    }
    case 'o': {
      const ring = args.findIndex((a) => /^(○|◯|\\bigcirc|\\circ)$/.test(a))
      if (ring >= 0) {
        const other = args.filter((_, k) => k !== ring).join('')
        const n = Number(other)
        if (Number.isInteger(n) && n >= 1 && n <= 20) return String.fromCodePoint(0x2460 + n - 1)
        return `(${other})`
      }
      return args.join('')
    }
    case 'i': {
      const sym = opt('su') ? '\\sum' : opt('pr') ? '\\prod' : '\\int'
      const [lo = '', hi = '', body = ''] = args
      return joinTex([`${sym}${lo ? `_{${lo}}` : ''}${hi ? `^{${hi}}` : ''}`, body])
    }
    case 'x':
      return args[0] ?? ''
    case 'd':
      return ''
    default:
      return args.join(',')
  }
}

/** EQ 域代码（instrText 拼起来的内容）→ LaTeX；无法识别时返回空串 */
export function eqFieldToLatex(instr: string): string {
  const body = instr.replace(/^\s*eq\b\s*/i, '')
  if (!body.trim()) return ''
  try {
    return new EqParser(body).parseSeq(new Set()).trim()
  } catch {
    return ''
  }
}
