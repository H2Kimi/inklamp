/**
 * 题干规范化与稳定 ID。
 * 题目 id = sha256(规范化题干 [+ 规范化选项]) 前 16 位：同一道题重新提取、空格或排版略有不同时 id 不变。
 */
import { createHash } from 'node:crypto'

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

/**
 * 规范化题干：全角转半角、去空白、去 $、去填空横线和选择题空括号、统一常见 LaTeX 写法、去句末标点。
 * 只用于算哈希和比对，不用于展示。
 */
export function normalizeStem(stem: string): string {
  // 先把 LaTeX 换行 \\ 保护起来，免得后面的「\ 空格」规则吃掉其中一个反斜杠
  let s = stem.normalize('NFKC').replace(/\\\\/g, '\u0000')
  s = s
    .replace(/\{blank\}|\{paren\}/g, '')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)(?![a-zA-Z])/g, '')
    .replace(/\\(?:mathrm|text|textrm|mathit|operatorname|boldsymbol|mathbf|bm)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:cdots|ldots|dots|dotsc|dotsb)(?![a-zA-Z])/g, '...')
    .replace(/\\(?:quad|qquad)(?![a-zA-Z])|\\[,;:! ]/g, '')
    .replace(/\\dfrac|\\tfrac/g, '\\frac')
    .replace(/\\(?:le|leq|leqslant)(?![a-zA-Z])/g, '≤')
    .replace(/\\(?:ge|geq|geqslant)(?![a-zA-Z])/g, '≥')
    .replace(/\\(?:ne|neq)(?![a-zA-Z])/g, '≠')
    .replace(/\$/g, '')
    .replace(/[\s\u00a0\u3000\u200b]+/g, '')
    .replace(/_{2,}|＿+/g, '') // 填空横线
    .replace(/\(\)|（）|\[\]/g, '') // 去掉空白后剩下的空括号
    .replace(/\{\}/g, '')
  s = s.replace(/[.。．;；,，:：]+$/u, '').replace(/\u0000/g, '\\\\')
  return s
}

/** 去掉选项前缀「A.」「(A)」「A、」「Ａ．」 */
export function stripOptionLabel(opt: string): string {
  // 必须带括号或标点分隔，免得把「AB 可逆」这类以字母开头的选项内容截掉
  return opt.replace(/^\s*(?:[（(]\s*[A-HＡ-Ｈ]\s*[)）]\s*[.．、:：]?|[A-HＡ-Ｈ]\s*[.．、:：])\s*/u, '').trim()
}

export function questionIdFor(stem: string, options?: string[], salt = ''): string {
  let base = normalizeStem(stem)
  if (options && options.length) base += '\u0001' + options.map((o) => normalizeStem(stripOptionLabel(o))).join('\u0002')
  if (salt) base += '\u0003' + salt
  return sha256Hex(base).slice(0, 16)
}

/** 考点名规范化：全角转半角、去空白和标点差异，用来判断「同名」 */
export function normalizePointName(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[、，,·・]/g, ',')
    .toLowerCase()
}

/** 考点稳定 ID：首次生成时由名字哈希 */
export function pointIdFor(name: string, salt = ''): string {
  return 'kp_' + sha256Hex(normalizePointName(name) + (salt ? '\u0003' + salt : '')).slice(0, 12)
}

/** 从大题标题里去掉序号：「一、单项选择题」→「单项选择题」 */
export function stripSectionNo(title: string): string {
  return title
    .replace(/^\s*(?:第[一二三四五六七八九十百\d]+(?:部分|大题|题)|[一二三四五六七八九十]+|[（(][一二三四五六七八九十\d]+[)）]|\d+|[IVX]+)\s*[、.．:：]?\s*/u, '')
    .replace(/[（(].*$/u, '')
    .trim()
}

/** 「2024～2025学年」「2024-25」→「2024-2025」 */
export function normalizeYear(s: string | null | undefined): string | undefined {
  if (!s) return undefined
  const t = s.normalize('NFKC')
  const m = /(20\d{2})\s*(?:[-~～—–至到]|\s)\s*(20\d{2}|\d{2})/.exec(t)
  if (m) {
    const y2 = m[2].length === 2 ? m[1].slice(0, 2) + m[2] : m[2]
    return `${m[1]}-${y2}`
  }
  const one = /(20\d{2})/.exec(t)
  return one ? one[1] : undefined
}

/** 截短：保留开头和结尾（结尾常是「求 X」这样的问法） */
export function clipMiddle(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const tail = Math.floor(max * 0.35)
  const head = max - tail - 1
  return t.slice(0, head) + '…' + t.slice(t.length - tail)
}
