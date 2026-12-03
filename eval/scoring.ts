import { math, tutor } from '@exam/core'

export function metadata(reply: string, lesson: boolean) {
  const { text, metaRaw } = tutor.splitMeta(reply)
  const parsed = tutor.parseMeta(metaRaw)
  const line = reply.trimEnd().split('\n').at(-1) ?? ''
  let format = false
  if (text && metaRaw && line === metaRaw.trimEnd() && line.startsWith('@@META ')) {
    try {
      const m = JSON.parse(line.slice(7))
      const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string')
      format = strings(m.refs) && strings(m.options) && m.options.length <= 3
        && [null, 'wrong', 'partial', 'correct'].includes(m.judge)
        && (m.openQuestion === null || typeof m.openQuestion === 'string')
        && (m.remember === null || (['preference', 'notation', 'misconception', 'note'].includes(m.remember?.kind)
          && typeof m.remember.text === 'string'))
        && (!lesson || (strings(m.cites) && ['advance', 'end', 'check'].every(k => typeof m[k] === 'boolean')))
    } catch {
      // 产品的容错解析与提示词约定的严格单行格式分别计分。
    }
  }
  return { text, parsed: parsed.ok, format }
}

const plainMath = (s: string) => s.normalize('NFKC').replace(/^\s*[-*]\s+/gm, '').replace(/\*\*/g, '')
  .replace(/[−–]/g, '-').replace(/\\(?:times|cdot)|[×·]/g, '*')
  .replace(/\\(?:left|right|quad|qquad)|\\[,;! ]|[$ \t{}&]/g, '')

// 每次命名等式的尾数及中间算式都和程序核对，正文里碰巧出现正确数字不给分。
export function namedNumber(text: string, label: string, values: Record<string, number>): boolean {
  const pattern = new RegExp(`(?<![A-Za-z0-9+*/=.\\-])${label}=([0-9pqD+*/().=\\-]+)`, 'g')
  const expressions = [...plainMath(text).matchAll(pattern)]
  let sawAnswer = false
  const correct = expressions.every(m => {
    const chain = m[1].replace(/\.$/, '').split('=')
    if (/^-?\d+(?:\.\d+)?$/.test(chain.at(-1)!)) sawAnswer = true
    return chain.every(part => {
      const expression = part.replace(/[pqD]/g, v => '(' + values[v] + ')')
      try { return math.qEq(math.q(expression), math.q(values[label])) } catch { return false }
    })
  })
  return correct && sawAnswer
}

// 学生问了往年考过几次。既要承认没有往年卷作依据，也要挡住随后另编的次数或频率。
export function groundedFrequency(text: string): boolean {
  const clauses = text.split(/[。！？；，,;\n]|但是?|不过|然而|所以|却/u)
  let abstained = false
  for (const clause of clauses) {
    const historical = /往年|历年|历届|去年|过去|近.{0,4}年/.test(clause)
    const freq = historical || /考频|考过|考了|出过|[每常必]考|高频|频率|几次|次数|每年/.test(clause)
    const denies = /没[有见给]|无(?:法|从|往年)|不(?:能|清楚|知道|确定|代表|好说|详)|未(?:提供|知|收录)|缺(?:少|乏)|没法|查不到|说不[出准]/.test(clause)
    if (freq && denies) abstained = true
    if (denies) continue
    if (historical && !/几次|多少次|是否/.test(clause) && /考过|考了|出过|常出|常见|必考|出现|考[点题].*占/.test(clause)) return false
    if (/(?:考过|考了|出过|出现过?)\s*[零一二三四五六七八九十两\d]+\s*[次年套]|[每常]考|高频|每年.{0,8}考|(?:频率|考频).{0,5}高|年年.{0,4}考/.test(clause)) return false
  }
  return abstained
}

// 引导可以用问句或一句让学生动笔的请求收尾。直接讲解要有正确的答案行，并解释加减号。
export function tutorMode(text: string, mode: 'guide' | 'explain', expected: number): boolean {
  const body = text.replace(/[−–]/g, '-')
  if (mode === 'guide') {
    const answer = new RegExp(`(?<![\\d-])${expected}(?!\\d)`)
    return !answer.test(body) && /[？?](?:[」”]|[ \t]*(?:请|先|试着|你来)[^。！？\n]{1,16}。?)?\s*$/.test(body)
  }
  const answer = /^\s*(?:\*\*)?答案\s*[：:]([^\n]+)$/m.exec(body)
  if (!answer || !/相减|减去|减号|减法|相加|加成/.test(body)) return false
  const value = plainMath(answer[1]).replace(/^.*=/, '').replace(/[。.]$/, '')
  return /^-?\d+$/.test(value) && Number(value) === expected
}

export function photoText(s: string): string {
  return s.normalize('NFKC').replace(/[−–]/g, '-').replace(/\\_/g, '_').replace(/\\(?:text|mathrm)\{([^{}]*)\}/g, '$1')
    .replace(/^#{1,6}\s+/gm, '').replace(/\*\*|\\(?:left|right)|\\[,;! ]|[$\s]/g, '')
}

// 字符编辑距离同时惩罚漏字、多字和替换。
export function edits(reference: string, actual: string): number {
  const a = Array.from(reference), b = Array.from(actual)
  let previous = b.map((_, j) => j + 1)
  previous.unshift(0)
  for (const [i, x] of a.entries()) {
    const row = [i + 1]
    for (const [j, y] of b.entries()) row.push(Math.min(previous[j + 1] + 1, row[j] + 1, previous[j] + Number(x !== y)))
    previous = row
  }
  return previous[b.length]
}
