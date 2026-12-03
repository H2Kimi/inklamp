import { parseCalculusExpression } from './calculus-expression.ts'
import { q, qAdd, qSub, qs } from './rational.ts'
import { realEvaluator } from './verify-calculus.ts'

/** 区间可一端开、一端闭。只在括号外拆开学生填写的不同结果。 */
function fields(text: string): string[] {
  let depth = 0
  let start = 0
  const parts: string[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (depth === 0 && /[,;、\n]/.test(c)) {
      if (text.slice(start, i).trim()) parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  if (text.slice(start).trim()) parts.push(text.slice(start).trim())
  return parts
}

function bound(text: string): string {
  if (/^\+?(?:∞|inf(?:inity)?|无穷(?:大)?)$/i.test(text)) return '∞'
  if (/^-(?:∞|inf(?:inity)?|无穷(?:大)?)$/i.test(text)) return '-∞'
  if (!text) throw new Error('区间缺少端点')
  try {
    return qs(q(text))
  } catch {
    return qs(q(scalar(text)))
  }
}

function interval(text: string): string {
  const s = text.replace(/\\in(?![a-zA-Z])/g, '∈')
    .replace(/\\lbrack\b/g, '[').replace(/\\rbrack\b/g, ']')
    .replace(/\\([{}])/g, '$1').replace(/\\le(?:qslant|q)?(?![a-zA-Z])|<=|⩽/g, '≤')
    .replace(/\\ge(?:qslant|q)?(?![a-zA-Z])|>=|⩾/g, '≥')
    .replace(/\\lt(?![a-zA-Z])/g, '<').replace(/\\gt(?![a-zA-Z])/g, '>')
    .replace(/\s/g, '').replace(/^(?:收敛域|收敛区间|区间|定义域)(?:是|为|[=:])?/, '')
    .replace(/^x(?:∈|属于)/i, '').replace(/^\{x(?:\||:|\\mid)(.+)\}$/, '$1')
  if (/^(?:R|\\mathbb\{R\}|全体实数|实数集)$/.test(s)) return '(-∞,∞)'
  const singleton = /^(?:x=(.+)|\{([^,{}]+)\})$/i.exec(s)
  if (singleton) return '{' + bound(singleton[1] ?? singleton[2]) + '}'
  const symmetric = /^\|x([+-][\d./]+)?\|([<≤])(.+)$/.exec(s)
  if (symmetric) {
    const center = qSub(q(0), q(symmetric[1] ?? 0))
    const radius = q(symmetric[3])
    const ends = qs(qSub(center, radius)) + ',' + qs(qAdd(center, radius))
    return symmetric[2] === '<' ? '(' + ends + ')' : '[' + ends + ']'
  }
  const endpoints = /^(\[|\()([^,]+),([^,]+)(\]|\))$/.exec(s)
  let left: string, right: string, a: string, b: string
  if (endpoints) {
    [left, a, b, right] = endpoints.slice(1)
  } else {
    const inequality = /^(.+?)([<≤>≥])x([<≤>≥])(.+)$/.exec(s)
    if (!inequality) throw new Error('收敛域可以写成 [-1,1) 或 -1≤x<1')
    const [, low, before, after, high] = inequality
    const forward = before === '<' || before === '≤'
    if (forward !== (after === '<' || after === '≤')) throw new Error('请检查两个不等号的方向')
    a = forward ? low : high
    b = forward ? high : low
    left = (forward ? before === '≤' : after === '≥') ? '[' : '('
    right = (forward ? after === '≤' : before === '≥') ? ']' : ')'
  }
  const lower = bound(a)
  const upper = bound(b)
  if (lower === upper && left === '[' && right === ']') return '{' + lower + '}'
  return left + lower + ',' + upper + right
}

export function readPowerInterval(source: string) {
  const text = source.replace(/\\infty/g, '∞').replace(/[。.]$/, '')
    .replace(/(?:收敛)?半径\s*R\s*=/gi, 'R=')
    .replace(/^((?:R|半径|收敛半径)\s*[=:]\s*[+\-∞\d./]+)\s+(?=[[(])/i, '$1,')
    .replace(/(收敛域|收敛区间|x\s*(?:\\in\b|∈))/g, ',$1')
    .replace(/(收敛(?:半径|域|区间)|半径)\s*(?:为|是|[=:])?\s*/g, '$1=')
  const parts = fields(text)
  // “收敛域为 x∈…” 的文字标签可与区间连写。
  const values = parts.filter((part) => !/^(?:收敛域|收敛区间)=$/.test(part))
  if (values.length !== 2) throw new Error('请同时填收敛半径和收敛域，例如 R=1，[-1,1)')
  const label = /^(?:收敛半径|半径|R)\s*(?:[=:]|为|是)\s*/i
  const [r, domain] = label.test(values[1]) ? [values[1], values[0]] : values
  return { radius: bound(r.replace(label, '').trim()), domain: interval(domain) }
}

export function components(text: string): [string, string] {
  let s = text.trim().replace(/(?:\^?\{?\\(?:top|mathsf\{T\})\}?|\^T)$/, '')
  const matrix = /^\\begin\{([bp]matrix)\}([\s\S]+)\\end\{\1\}$/.exec(s)
  if (matrix) s = matrix[2].replace(/\\\\|&/g, ',')
  else if ((s.startsWith('(') && s.endsWith(')')) || (s.startsWith('[') && s.endsWith(']'))) {
    const inner = fields(s.slice(1, -1))
    if (inner.length === 2) return [inner[0], inner[1]]
  }
  const parts = fields(s)
  if (parts.length !== 2) throw new Error('请按顺序填写两个分量，例如 (2x,y)')
  return [parts[0], parts[1]]
}

function scalar(source: string): number {
  if (source.includes('=')) throw new Error('数值里只能写一个式子')
  const number = realEvaluator(parseCalculusExpression(source, []).node)()
  if (number === undefined) throw new Error('请写一个有限实数')
  return number
}

function pointAndValue(clause: string) {
  const text = clause.replace(/(?:最大|最小)(?:值点|值|点)?|(?:取得|取到|达到|位于|取于|对应)|[点值在处时为是取=:]/g, ' ')
    .replace(/\bf\s*(?=\()/gi, '')
    .replace(/\(\s*x\s*,\s*y\s*\)/gi, ' ').trim()
  // 先读出完整坐标对，各分量里仍可带根号、分式或括号。
  let start = -1
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(' || text[i] === '[') {
      if (depth++ === 0) start = i
    } else if (text[i] === ')' || text[i] === ']') {
      if (--depth !== 0) continue
      const coords = fields(text.slice(start + 1, i))
      if (coords.length !== 2) continue
      const value = (text.slice(0, start) + ' ' + text.slice(i + 1)).trim().replace(/^[,;、\s]+|[,;、\s]+$/g, '')
      return { x: scalar(coords[0]), y: scalar(coords[1]), value: scalar(value) }
    }
  }
  throw new Error('每个极值都要写点和值，例如最大点 (1,2)，最大值 5')
}

export function readExtrema(source: string) {
  const text = source.replace(/极大|max(?:imum)?/gi, '最大').replace(/极小|min(?:imum)?/gi, '最小')
  const clauses = text.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean)
  if (clauses.length === 2 && !/最大|最小/.test(text)) {
    const [a, b] = clauses.map(pointAndValue)
    return a.value > b.value ? { max: a, min: b } : { max: b, min: a }
  }
  let high: string, low: string
  if (clauses.length === 2 && clauses.every((s) => s.includes('最大') !== s.includes('最小'))) {
    high = clauses.find((s) => s.includes('最大')) ?? ''
    low = clauses.find((s) => s.includes('最小')) ?? ''
  } else {
    const groups = [...text.matchAll(/(最大|最小)([\s\S]*?)(?=最大|最小|$)/g)]
    if (text.slice(0, groups[0]?.index ?? text.length).trim()) throw new Error('请标明最大点和最小点')
    high = groups.filter((m) => m[1] === '最大').map((m) => m[0]).join(' ')
    low = groups.filter((m) => m[1] === '最小').map((m) => m[0]).join(' ')
  }
  return { max: pointAndValue(high), min: pointAndValue(low) }
}
