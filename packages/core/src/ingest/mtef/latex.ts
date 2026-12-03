import { escapeText, joinTex, mathTextToLatex, unicodeMathToLatex } from '../omml.ts'
import { character, embellish } from './characters.ts'
import { MtefReader, type MathRecord } from './records.ts'

export interface EquationResult {
  latex: string
  partial: boolean
}

type Template = Extract<MathRecord, { kind: 'template' }>
type Grid = Extract<MathRecord, { kind: 'matrix' | 'pile' }>
const fences = [
  ['\\langle', '\\rangle'], ['(', ')'], ['\\{', '\\}'], ['[', ']'], ['\\lvert', '\\rvert'],
  ['\\lVert', '\\rVert'], ['\\lfloor', '\\rfloor'], ['\\lceil', '\\rceil'],
]
const scripts = (lo = '', hi = '') => (lo ? `_{${lo}}` : '') + (hi ? `^{${hi}}` : '')
const block = (env: string, body: string) => `\\begin{${env}}${body}\\end{${env}}`
const spacing: Record<string, string> = {
  '\u200a': '\\mkern1mu ', '\u2009': '\\,', '\u2005': '\\:', '\u2004': '\\;',
  '\u2003': '\\quad', '\u2003\u2003': '\\qquad',
}

class Renderer {
  readonly version: number
  partial = false
  known = 0

  constructor(version: number) { this.version = version }

  private accent(base: string, ids: number[]): string {
    for (const id of ids) {
      const next = embellish(base, id)
      if (next === undefined) this.partial = true
      else base = next
    }
    return base
  }

  seq(rs: MathRecord[], aligned = false): string {
    const parts: string[] = []
    let run = '', face = 0
    const flush = () => {
      if (!run) return
      const value = face === 1 || face === 12 ? `\\text{${escapeText(run)}}`
        : mathTextToLatex(run, { inFName: face === 2, inEqArr: false, nor: false })
      parts.push(face === 7 ? `\\boldsymbol{${value}}` : value)
      run = ''
    }
    for (const r of rs) {
      if (r.kind !== 'char') {
        flush()
        parts.push(this.node(r, aligned))
        continue
      }
      const ch = character(r, this.version)
      if (ch === undefined) {
        flush()
        this.partial = true
        parts.push('\\text{?}')
        continue
      }
      if (ch.trim()) this.known++
      if (face !== r.face || r.functionStart || r.accents.length) flush()
      face = r.face
      if (ch === '\t' || spacing[ch]) {
        flush()
        parts.push(ch === '\t' ? (aligned ? '&' : '\\quad') : spacing[ch])
      } else if (r.accents.length) {
        parts.push(this.accent(unicodeMathToLatex(ch), r.accents))
      } else run += ch
    }
    flush()
    return joinTex(parts)
  }

  private node(r: MathRecord, aligned = false): string {
    switch (r.kind) {
      case 'line': return this.seq(r.children, aligned)
      case 'template': return this.template(r)
      case 'pile': case 'matrix': return this.grid(r)
      case 'char': return this.seq([r])
      case 'accent': return ''
    }
  }

  private grid(r: Grid, env?: string): string {
    if (r.kind === 'pile') {
      const lines = r.children.map((c) => this.node(c, true))
      if (r.align === 4 && env !== 'cases') {
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].includes('&')) lines[i] = lines[i].replace(/=|\\(?:le|ge|ne|approx)\b/, '&$&')
        }
      }
      return block(env ?? (r.align === 4 || lines.some((s) => s.includes('&')) ? 'aligned' : 'gathered'), lines.join(' \\\\ '))
    }
    const cells = r.children.map((c) => this.node(c))
    if (cells.length !== r.rows * r.cols) {
      this.partial = true
      return block('matrix', cells.join(' & '))
    }
    const ruled = r.colLines.some(Boolean) || r.rowLines.some(Boolean)
    const rule = (style: number) => style === 1 ? '\\hline ' : style ? '\\hdashline ' : ''
    const rows: string[] = []
    for (let i = 0; i < r.rows; i++) {
      const row = Array.from({ length: r.cols }, (_, j) => cells[i * r.cols + j] ?? '').join(' & ')
      rows.push(rule(r.rowLines[i]) + row)
    }
    let body = rows.join(' \\\\ ')
    if (r.rowLines[r.rows]) body += ' \\\\ ' + rule(r.rowLines[r.rows]).trim()
    if (!ruled) return block(env ?? 'matrix', body)
    const cols = r.colLines.map((line, i) => (line === 1 ? '|' : line ? ':' : '') + (i < r.cols ? 'c' : '')).join('')
    return block('array', `{${cols}}${body}`)
  }

  private fence(t: Template): string {
    const { id, variation: v } = t
    const old = this.version === 3
    let [l, r] = fences[id] ?? ['[', ']']
    if (old && id >= 8) {
      const pair = [['[', '['], [']', ']'], [']', '['], ['[', ')'], ['(', ']']][id - 8]
      l = pair[0]
      r = pair[1]
    } else if (!old && id === 9) {
      const interval = ['(', ')', '[', ']']
      l = interval[v & 3]
      r = interval[(v >> 4) & 3]
    } else {
      if (!old && id === 8) [l, r] = ['[', ']']
      if (old ? v === 2 : !(v & 1)) l = '.'
      if (old ? v === 1 : !(v & 2)) r = '.'
    }
    const white = !old && id === 8
    const slot = t.children.find((c) => c.kind !== 'char')
    if (!slot) return ''
    const inner = slot.kind === 'line' && slot.children.length === 1 ? slot.children[0] : slot
    if (!white && (inner.kind === 'matrix' || inner.kind === 'pile')) {
      const env = l === '\\{' && r === '.' ? 'cases' : inner.kind === 'matrix' && r !== '.' && l !== '.' ?
        ({ '(': 'pmatrix', '[': 'bmatrix', '\\lvert': 'vmatrix', '\\lVert': 'Vmatrix', '\\{': 'Bmatrix' } as Record<string, string>)[l] : undefined
      const regularPair = fences.some(([a, b]) => a === l && b === r)
      if (env && (env === 'cases' || regularPair) && (inner.kind === 'pile' || ![...inner.rowLines, ...inner.colLines].some(Boolean))) {
        return this.grid(inner, env)
      }
    }
    const left = white ? (l === '.' ? '' : '\\llbracket') : `\\left${l}`
    const right = white ? (r === '.' ? '' : '\\rrbracket') : `\\right${r}`
    return joinTex([left, this.node(slot), right])
  }

  private template(t: Template): string {
    const { id, variation: v } = t
    const old = this.version === 3
    if (id <= (old ? 12 : 9)) return this.fence(t)
    // 操作符、根号、括号的伸缩字形也是 CHAR，只有槽位属于正文。
    const slots = t.children.filter((c) => c.kind !== 'char' && c.kind !== 'accent').map((c) => this.node(c))
    const [main = '', second = '', third = ''] = slots
    if (id === (old ? 13 : 10)) return `\\sqrt${v === 1 && second ? `[{${second}}]` : ''}{${main}}`
    if (id === (old ? 14 : 11) || (old && id === 41)) return `\\frac{${main}}{${second}}`
    if (old ? id === 15 || id === 44 : id >= 27 && id <= 29) {
      const leading = old ? id === 44 : v & 1
      const onlySuper = old ? v === 0 : id === 28
      return (leading ? '{}' : '') + (onlySuper && slots.length === 1 ? scripts('', main) : scripts(main, second))
    }
    if (id === (old ? 39 : 23)) {
      // 极限的基底由作者填写，也可能是 max、min 或其他算子。
      const base = main || '\\lim'
      return `\\mathop{${base}}\\limits${scripts(second, third)}`
    }
    if (old ? (id >= 21 && id <= 26) || (id >= 29 && id <= 38) || id === 42 || id === 43 : id >= 15 && id <= 22) {
      let op: string
      const integral = old ? id >= 21 && id <= 26 : id === 15
      if (integral) {
        const n = old ? (id - 21) % 3 + 1 : (v & 3) || 1
        const loop = old ? [v >= 3, v >= 2, v >= 2, v === 2, v === 0, v === 0][id - 21] : !!(v & 12)
        op = (loop ? ['\\oint', '\\oiint', '\\oiiint'] : ['\\int', '\\iint', '\\iiint'])[n - 1]
      } else {
        op = ['\\sum', '\\prod', '\\coprod', '\\bigcup', '\\bigcap'][old ? Math.floor((id - 29) / 2) : id - 16]
        if (!op) {
          const symbol = this.seq(t.children.filter((c) => c.kind === 'char'))
          op = `\\mathop{${symbol}}`
        }
      }
      const limits = old ? id >= 24 && id <= 26 || id >= 29 && id <= 38 && id % 2 === 1 || id === 43 : !!(v & 64)
      const placement = second || third ? (limits ? '\\limits' : '\\nolimits') : ''
      // 两版实物的三个槽依次是被积式（或求和项）、下限、上限。
      return joinTex([op, placement, scripts(second, third), main])
    }
    if (id === (old ? 16 : 12) || id === (old ? 17 : 13)) {
      const bar = id === (old ? 16 : 12) ? '\\underline' : '\\overline'
      const single = `${bar}{${main}}`
      return v & 1 ? `${bar}{${single}}` : single
    }
    if (old ? id >= 18 && id <= 20 : id === 14) {
      const dir = old ? ['left', 'right', 'leftright'][id - 18] : ({ 16: 'left', 32: 'right', 48: 'leftright' }[v & 48] ?? 'right')
      const arrow = !old && v & 2 ? 'xrightleftharpoons' : !old && v & 1 ? 'xrightleftarrows' : `x${dir}arrow`
      const top = old && v === 1 ? '' : main
      const bottom = old && v === 1 ? main : second
      return `\\${arrow}${bottom ? `[{${bottom}}]` : ''}{${top}}`
    }
    if (old ? id === 46 || id === 47 : id === 31) {
      const dir = old ? ['left', 'right', 'leftright'][v] : ({ 1: 'left', 2: 'right', 3: 'leftright' }[v & 3])
      const side = old ? id === 46 : !!(v & 4)
      return `\\${side ? 'under' : 'over'}${dir ?? 'right'}arrow{${main}}`
    }
    if (!old && (id === 32 || id === 33)) return `\\${id === 32 ? 'widetilde' : 'widehat'}{${main}}`
    if (id === (old ? 45 : 30)) {
      if (old ? v === 0 : (v & 3) === 3) return `\\left\\langle ${main}\\middle\\vert ${second}\\right\\rangle`
      if (v === 1) return `\\left\\langle ${main}\\right\\vert`
      return `\\left\\vert ${second || main}\\right\\rangle`
    }
    if (!old && id === 25) {
      return v & 1 ? `\\overlinesegment{${main}}${scripts('', second)}` : `\\underlinesegment{${main}}${scripts(second)}`
    }
    if (id === (old ? 27 : 24) || old && id === 28) {
      const top = old ? id === 27 : !!(v & 1)
      return `\\${top ? 'overbrace' : 'underbrace'}{${main}}${top ? scripts('', second) : scripts(second)}`
    }
    if (!old && id === 37) return `\\boxed{${main}}`
    this.partial = true
    // 未知模板的槽位仍是完整的记录，逐个保留；也保留自定义符号。
    let index = 0
    return joinTex(t.children.map(c => c.kind === 'char' ? this.seq([c]) : c.kind === 'accent' ? '' : slots[index++]))
  }
}

/** 不含美元符。只能恢复一部分时保留原位并标记，完全不可读时交给上层写占位。 */
export function mtefToLatex(data: Uint8Array): EquationResult | null {
  try {
    const reader = new MtefReader(data)
    const renderer = new Renderer(reader.version)
    const latex = renderer.seq(reader.list())
    return latex && (renderer.known || !renderer.partial) ? { latex, partial: renderer.partial } : null
  } catch {
    return null
  }
}
