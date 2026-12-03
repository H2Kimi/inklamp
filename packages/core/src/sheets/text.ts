/**
 * 模型写的短文字的规整：去掉列表符号、emoji、标题记号，公式没闭合的去掉，超长在公式外截。
 */
import { clipMath } from '../tutor/mathtext.ts'

/** emoji 和装饰符号（中文标点、数学符号不算） */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu

/** 行首的列表符号、编号、标题记号 */
const BULLET = /^\s*(?:#{1,6}\s+|[-*•·●○▪]\s*|\d{1,2}[.．、)）](?!\d)\s*|[（(]\d{1,2}[)）]\s*)/

/** 一行：去列表符号、emoji，压空白，在公式外截到 max 个字 */
export function cleanLine(s: unknown, max: number): string {
  if (typeof s !== 'string') return ''
  return clipMath(s.replace(EMOJI, '').replace(BULLET, ''), max).replace(/^[；;，,。\s]+/, '')
}

/**
 * 多行（答案要点）：按换行或「；」分条，每条 cleanLine，最多 maxLines 条，整体最多 maxChars 个字（按码点，公式原文也算）。
 * 公式里的分号不拆（只在公式外按「；」拆）。
 */
export function cleanLines(s: unknown, maxLines: number, maxChars: number): string {
  if (typeof s !== 'string') return ''
  const lines: string[] = []
  for (const raw of splitOutsideMath(s.replace(/\r/g, ''))) {
    const l = cleanLine(raw, maxChars)
    if (l) lines.push(l)
  }
  const out: string[] = []
  let n = 0
  for (const l of lines.slice(0, maxLines)) {
    const len = Array.from(l).length
    if (out.length && n + len > maxChars) break
    out.push(l)
    n += len
  }
  return out.join('\n')
}

/** 按换行和中文分号拆，公式（$…$、$$…$$）里的不拆 */
function splitOutsideMath(s: string): string[] {
  const out: string[] = []
  let cur = ''
  let i = 0
  let inMath: '' | '$' | '$$' = ''
  while (i < s.length) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < s.length) {
      cur += s.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === '$') {
      const dbl = s[i + 1] === '$'
      const tok = dbl ? '$$' : '$'
      if (!inMath) inMath = tok
      else if (inMath === tok) inMath = ''
      cur += tok
      i += tok.length
      continue
    }
    if (!inMath && (ch === '\n' || ch === '；')) {
      out.push(cur)
      cur = ''
      i++
      continue
    }
    cur += ch
    i++
  }
  out.push(cur)
  return out
}

/** 去掉公式后的可见字数（粗估排版长度用） */
export function visibleLength(s: string): number {
  return Array.from(s.replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$/g, '公式')).length
}
