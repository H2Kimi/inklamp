import type { VisionDifference, VisionMatrixCell } from '../types.ts'
import { UNICODE_TO_LATEX } from '../ingest/symbols.ts'

interface Segment {
  start: number
  end: number
  formula?: string
}

/** 保留原文的 UTF-16 区间，供核对界面直接替换。 */
export function splitVisionText(text: string): Segment[] {
  const parts: Segment[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      i++
      continue
    }
    if (text[i] !== '$') continue
    const delimiter = text.startsWith('$$', i) ? '$$' : '$'
    let end = i + delimiter.length
    while (end < text.length && !text.startsWith(delimiter, end)) end += text[end] === '\\' ? 2 : 1
    if (end >= text.length) throw new Error('公式的美元符号没有闭合')
    const formula = text.slice(i + delimiter.length, end)
    if (!formula.trim()) throw new Error('公式内容为空')
    if (start < i) parts.push({ start, end: i })
    start = end + delimiter.length
    parts.push({ start: i, end: start, formula })
    i = start - 1
  }
  if (start < text.length) parts.push({ start, end: text.length })
  return parts
}

const FORMULA_ALIASES: ReadonlyMap<string, string> = new Map(Object.entries({
  dfrac: 'frac', tfrac: 'frac', leq: 'le', geq: 'ge', neq: 'ne', to: 'rightarrow',
  dots: 'ldots', vert: '|', lvert: '|', rvert: '|', mid: '|',
}))
const SPACING = new Set(['\\quad', '\\qquad', '\\,', '\\;', '\\:', '\\!', '\\ ', '~'])

/** 先切记号再去排版空格，避免把 \alpha x 合并成 \alphax。 */
export function formulaTokens(latex: string): string[] {
  const tokens = latex.normalize('NFC').match(/\\(?:[A-Za-z]+|[^\n])|[^\s]/gu) ?? []
  const normalized: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (SPACING.has(token)) continue
    if (/^\\(?:left|right|big|Big|bigg|Bigg)[lrm]?$/.test(token)) {
      if (tokens[i + 1] === '.') i++
      continue
    }
    // 排版命令和定界符分开处理，仍保留可见的括号与行列式边界。
    const alias = FORMULA_ALIASES.get(token.slice(1))
    normalized.push(token.startsWith('\\') && alias ? (alias === '|' ? alias : '\\' + alias) : UNICODE_TO_LATEX[token] ?? token)
  }
  const out: string[] = []
  for (let i = 0; i < normalized.length; i++) {
    const t = normalized[i]
    const next = normalized[i + 1]
    // 上下标和分式里单个记号的花括号可省。环境名等多记号组仍保留。
    if (t === '{' && next !== '{' && next !== '}' && normalized[i + 2] === '}') {
      out.push(next)
      i += 2
    } else out.push(t)
  }
  return out
}

export interface VisionMatrix {
  environment: string
  rows: string[][]
}

const MATRIX = /\\begin\{((?:[pbBvV]?matrix)|array)\}([\s\S]*?)\\end\{\1\}/g

/** 只解析定界环境内的单元格，保留符号和书写次序。 */
export function visionMatrices(latex: string): VisionMatrix[] {
  return [...latex.matchAll(MATRIX)].map((m) => ({
    environment: m[1],
    rows: m[2].replace(m[1] === 'array' ? /^\s*\{[^{}]*\}/ : /^$/, '')
      .trim().replace(/\\\\\s*$/, '').split(/\\\\(?:\s*\[[^\]]*\])?/)
      .map((row) => row.split(/(?<!\\)&/).map((cell) => cell.trim())),
  }))
}

interface Atom extends Segment {
  key: string
}

function atoms(text: string): Atom[] {
  const result: Atom[] = []
  for (const part of splitVisionText(text)) {
    if (part.formula !== undefined) {
      result.push({ ...part, key: '\0' + JSON.stringify(formulaTokens(part.formula)) })
      continue
    }
    let offset = part.start
    for (const ch of text.slice(part.start, part.end)) {
      const end = offset + ch.length
      if (!/[\s\u200b]/u.test(ch)) result.push({ start: offset, end, key: ch.normalize('NFKC') })
      offset = end
    }
  }
  return result
}

/** 对齐相同的文字或整个公式；限制最坏情况下的内存，长段保留共同的头尾。 */
function commonAtoms(a: Atom[], b: Atom[]): [number, number][] {
  const matches: [number, number][] = []
  let head = 0
  let tail = 0
  while (head < a.length && head < b.length && a[head].key === b[head].key) {
    matches.push([head, head])
    head++
  }
  while (tail < a.length - head && tail < b.length - head && a[a.length - tail - 1].key === b[b.length - tail - 1].key) tail++
  const n = a.length - head - tail
  const m = b.length - head - tail
  if (n && m && (n + 1) * (m + 1) <= 4_000_000) {
    const width = m + 1
    const lengths = new Uint16Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const at = i * width + j
        lengths[at] = a[head + i].key === b[head + j].key
          ? 1 + lengths[at + width + 1]
          : Math.max(lengths[at + width], lengths[at + 1])
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[head + i].key === b[head + j].key) {
        matches.push([head + i++, head + j++])
      } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) i++
      else j++
    }
  }
  for (let i = tail; i > 0; i--) matches.push([a.length - i, b.length - i])
  return matches
}

export function matrixCellsDiff(a: VisionMatrix, b: VisionMatrix, matrix = 1): VisionMatrixCell[] {
  const cells: VisionMatrixCell[] = []
  for (let r = 0; r < Math.max(a.rows.length, b.rows.length); r++) {
    const x = a.rows[r] ?? []
    const y = b.rows[r] ?? []
    for (let c = 0; c < Math.max(x.length, y.length); c++) {
      const first = x[c] ?? null
      const second = y[c] ?? null
      if (first !== null && second !== null && JSON.stringify(formulaTokens(first)) === JSON.stringify(formulaTokens(second))) continue
      cells.push({ matrix, row: r + 1, column: c + 1, first, second })
    }
  }
  return cells
}

const unreadable = /\[看不清\]|［看不清］|【看不清】/gu
const emptyMatrix: VisionMatrix = { environment: '', rows: [] }

export function compareVisionText(primary: string, secondary?: string): VisionDifference[] {
  const differences: VisionDifference[] = []
  if (secondary !== undefined) {
    const other = secondary
    const a = atoms(primary)
    const b = atoms(other)
    const add = (i: number, nextA: number, j: number, nextB: number) => {
      if (i === nextA && j === nextB) return
      // 插入整行时连同行间空白取出，点击采用后仍能保留题目边界。
      const start = i < nextA ? a[i].start : (a[i - 1]?.end ?? 0)
      const end = i < nextA ? a[nextA - 1].end : start
      const otherStart = i === nextA ? (b[j - 1]?.end ?? 0) : b[j]?.start ?? other.length
      const otherEnd = j === nextB ? otherStart : i === nextA ? (b[nextB]?.start ?? other.length) : b[nextB - 1].end
      const left = a.slice(i, nextA).flatMap((x) => x.formula === undefined ? [] : [x.formula])
      const right = b.slice(j, nextB).flatMap((x) => x.formula === undefined ? [] : [x.formula])
      const matrices = left.flatMap(visionMatrices)
      const alternatives = right.flatMap(visionMatrices)
      const cells = Array.from({ length: Math.max(matrices.length, alternatives.length) },
        (_, k) => matrixCellsDiff(matrices[k] ?? emptyMatrix, alternatives[k] ?? emptyMatrix, k + 1)).flat()
      differences.push({
        start, end, alternative: other.slice(otherStart, otherEnd),
        kind: matrices.length || alternatives.length ? 'matrix' : left.length || right.length ? 'formula' : 'text',
        ...(cells.length ? { cells } : {}),
      })
    }
    let i = 0
    let j = 0
    for (const [nextA, nextB] of [...commonAtoms(a, b), [a.length, b.length]]) {
      if (nextA - i === nextB - j) {
        // 相邻的文字和公式独立核对，修改文字后仍可选用另一版公式。
        for (let x = i, y = j; x < nextA; x++, y++) {
          if (a[x].formula === undefined || b[y].formula === undefined) continue
          add(i, x, j, y)
          add(x, x + 1, y, y + 1)
          i = x + 1
          j = y + 1
        }
      }
      add(i, nextA, j, nextB)
      i = nextA + 1
      j = nextB + 1
    }
  }
  const formulas = splitVisionText(primary).filter((p) => p.formula !== undefined)
  const markers: VisionDifference[] = []
  for (const m of primary.matchAll(unreadable)) {
    const formula = formulas.find((p) => m.index >= p.start && m.index < p.end)
    const start = formula?.start ?? m.index
    const end = formula?.end ?? m.index + m[0].length
    if ([...differences, ...markers].some((d) => d.start < end && d.end > start)) continue
    markers.push({ start, end, kind: 'unreadable' })
  }
  return [...differences, ...markers].sort((a, b) => a.start - b.start || a.end - b.end)
}

/** 在学生改稿里继续标出没被改动的差异，并把区间换成生效文字的下标。 */
export function carryVisionDifferences(base: string, edited: string, differences: VisionDifference[]): VisionDifference[] {
  if (!differences.length || base === edited) return differences
  const a = atoms(base)
  const b = atoms(edited)
  const starts = new Map<number, number>()
  const ends = new Map<number, number>([[0, 0]])
  for (const [i, j] of commonAtoms(a, b)) {
    starts.set(a[i].start, b[j].start)
    ends.set(a[i].end, b[j].end)
  }
  return differences.flatMap((d) => {
    const end = ends.get(d.end)
    const start = d.start === d.end ? end : starts.get(d.start)
    if (start === undefined || end === undefined || end < start) return []
    if (base.slice(d.start, d.end) !== edited.slice(start, end)) return []
    if (start === end && d.alternative && edited.startsWith(d.alternative, start)) return []
    return [{ ...d, start, end }]
  })
}
