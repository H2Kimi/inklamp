/**
 * 学生输入 / 题干里的矩阵、向量解析。
 * 支持："1,0;0,0;2,1"、多行（空格或逗号分隔）、中文逗号分号、分数 1/2、
 * 减号 −（U+2212）、LaTeX 的 pmatrix / bmatrix / vmatrix / matrix / array、
 * 以及 [[1,0],[0,0]]、(1,0;0,0) 这类括号写法。
 */
import { type Q, normalizeMathChars, parseRational } from './rational.ts'

/** LaTeX 矩阵环境（含 array），捕获环境名和内容。每次新建，避免全局正则的 lastIndex 串用 */
const latexMatrixRe = (): RegExp => /\\begin\{([pbBvV]?matrix|smallmatrix|array)\}(?:\{[^}]*\})?([\s\S]*?)\\end\{\1\}/g

function parseCell(raw: string, row: number, col: number): Q {
  const cell = raw.trim()
  if (cell === '') throw new Error(`第 ${row + 1} 行第 ${col + 1} 列是空的`)
  try {
    return parseRational(cell)
  } catch (e) {
    throw new Error(`第 ${row + 1} 行第 ${col + 1} 列「${cell}」看不懂：${(e as Error).message}`)
  }
}

function ensureRect(rows: Q[][]): Q[][] {
  if (rows.length === 0) throw new Error('没有读到矩阵元素')
  const n = rows[0].length
  rows.forEach((r, i) => {
    if (r.length !== n) throw new Error(`每行元素个数不一致：第 1 行 ${n} 个，第 ${i + 1} 行 ${r.length} 个`)
  })
  return rows
}

/** 解析 LaTeX 矩阵环境的内容（"1&0\\0&1"） */
function parseLatexBody(body: string): Q[][] {
  const cleaned = body.replace(/\\hline/g, '')
  const rowTexts = cleaned
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map((r) => r.trim())
    .filter((r) => r !== '')
  return ensureRect(rowTexts.map((r, i) => r.split('&').map((c, j) => parseCell(c, i, j))))
}

/** 拆一行文字为元素：有逗号按逗号拆，有 & 按 & 拆，否则按空白拆 */
function splitRow(row: string): string[] {
  if (/[,、]/.test(row)) return row.split(/[,、]/)
  if (row.includes('&')) return row.split('&')
  if (row.includes('\t')) return row.split('\t')
  // 按空白拆，但把孤立的正负号和后面的数粘起来（"1 - 2" 视为 1、-2）
  const toks = row.trim().split(/\s+/)
  const out: string[] = []
  for (let k = 0; k < toks.length; k++) {
    if ((toks[k] === '-' || toks[k] === '+') && k + 1 < toks.length) {
      out.push(toks[k] + toks[k + 1])
      k++
    } else out.push(toks[k])
  }
  return out
}

/** 一串纯文本行 → 矩阵 */
function parsePlainRows(text: string): Q[][] {
  const rowTexts = text
    .split(/[;\n]|\\\\/)
    .map((r) => r.trim())
    .filter((r) => r !== '')
  return ensureRect(rowTexts.map((r, i) => splitRow(r).map((c, j) => parseCell(c, i, j))))
}

/** 去掉 "X =" 之类的前缀和首尾标点 */
function stripPrefix(t: string): string {
  return t
    .trim()
    .replace(/^(?:答[:：]?\s*)?/, '')
    .replace(/^[A-Za-z][A-Za-z0-9_^{}'\\]*\s*=\s*/, '')
    .replace(/[。.]+$/, '')
    .trim()
}

/** 全部内容被一对括号包住时返回里面的部分，否则返回 null */
function unwrapOuter(t: string): string | null {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const open = t[0]
  const close = pairs[open]
  if (!close || t[t.length - 1] !== close) return null
  let depth = 0
  for (let k = 0; k < t.length; k++) {
    if (t[k] === '(' || t[k] === '[' || t[k] === '{') depth++
    else if (t[k] === ')' || t[k] === ']' || t[k] === '}') depth--
    if (depth === 0 && k < t.length - 1) return null // 第一个括号在中途就闭合了
  }
  return t.slice(1, -1)
}

/** 形如 "(1,2),(3,4)" 或 "[1,2],[3,4]"：返回各组内容；不是这种形状返回 null */
function bracketGroups(t: string): string[] | null {
  if (!/^\s*[[(][^[\]()]*[\])](?:\s*[,;]?\s*[[(][^[\]()]*[\])])*\s*$/.test(t)) return null
  return [...t.matchAll(/[[(]([^[\]()]*)[\])]/g)].map((m) => m[1])
}

/**
 * 解析矩阵输入。看不懂时抛出带中文原因的 Error。
 * 例："1,0;0,0;2,1"、"1 0\n0 0\n2 1"、"1，0；0，0"、"\begin{pmatrix}1&0\\0&1\end{pmatrix}"、"[[1,0],[0,1]]"
 */
export function parseMatrixInput(s: string): Q[][] {
  const t0 = normalizeMathChars(s)
  // LaTeX 环境：取第一个矩阵
  const m = latexMatrixRe().exec(t0)
  if (m) return parseLatexBody(m[2])

  let t = stripPrefix(t0)
  if (t === '') throw new Error('没有填写矩阵')
  // 剥掉最外层括号：[[1,0],[0,1]] → [1,0],[0,1]；(1,0;0,1) → 1,0;0,1
  for (let k = 0; k < 2; k++) {
    const inner = unwrapOuter(t)
    if (inner === null) break
    // 只有一层括号且里面没有行分隔时，可能是 "(1,2,3)" 这种行向量，照样剥
    t = inner.trim()
    if (bracketGroups(t)) break
  }
  const groups = bracketGroups(t)
  if (groups) return ensureRect(groups.map((g, i) => splitRow(g).map((c, j) => parseCell(c, i, j))))
  return parsePlainRows(t)
}

/** 从一段文字（题干）里依次取出所有 LaTeX 矩阵 */
export function extractLatexMatrices(s: string): { env: string; rows: Q[][]; index: number }[] {
  const out: { env: string; rows: Q[][]; index: number }[] = []
  for (const m of s.matchAll(latexMatrixRe())) {
    out.push({ env: m[1], rows: parseLatexBody(normalizeMathChars(m[2])), index: m.index ?? 0 })
  }
  return out
}

/**
 * 解析一组向量（基础解系、特征向量等）。
 * - LaTeX：每个矩阵环境是一个向量（列向量或行向量都行）；多列矩阵按 dim 判断列是向量还是行是向量
 * - 括号组："(1,0,2)^T,(0,1,1)^T" 每组一个向量，组外的 "ξ1=" 等文字忽略
 * - 纯文本："1,0,2;0,1,1" 每行一个向量；若行数等于 dim 而列数不等于 dim，则每列一个向量
 */
export function parseVectorList(s: string, dim?: number): Q[][] {
  const t0 = normalizeMathChars(s)
  const envs = [...t0.matchAll(latexMatrixRe())].map((m) => parseLatexBody(m[2]))
  if (envs.length > 0) {
    const out: Q[][] = []
    for (const M of envs) {
      const rows = M.length
      const cols = M[0].length
      if (cols === 1) out.push(M.map((r) => r[0]))
      else if (rows === 1) out.push(M[0].slice())
      else out.push(...matrixToVectors(M, dim))
    }
    return out
  }
  const groups = [...t0.matchAll(/[[(]([^[\]()]*)[\])]/g)].map((m) => m[1]).filter((g) => /\d/.test(g))
  if (groups.length > 0 && !/^\s*[[(]\s*[[(]/.test(t0)) {
    return groups.map((g, i) => splitRow(g).map((c, j) => parseCell(c, i, j)))
  }
  return matrixToVectors(parseMatrixInput(t0), dim)
}

function matrixToVectors(M: Q[][], dim?: number): Q[][] {
  const rows = M.length
  const cols = M[0].length
  if (dim !== undefined && rows === dim && cols !== dim) {
    return Array.from({ length: cols }, (_, j) => M.map((r) => r[j]))
  }
  return M.map((r) => r.slice())
}

/** 从开头读一个括号向量或 LaTeX 行、列向量，保留未读取的部分供复合答案校验。 */
export function readVector(input: string): { vector: Q[]; rest: string } {
  const t = input.trimStart()
  const env = t.startsWith('\\begin{') ? latexMatrixRe().exec(t) : null
  let rows: Q[][]
  let end: number
  if (env?.index === 0) {
    rows = parseLatexBody(env[2])
    end = env[0].length
  } else {
    if (!/^[[(]/.test(t)) throw new Error('向量须用括号或矩阵环境表示')
    const closeFor: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
    const closes: string[] = []
    end = 0
    for (const char of t) {
      end += char.length
      if (closeFor[char]) closes.push(closeFor[char])
      else if (/[)\]}]/.test(char) && closes.pop() !== char) throw new Error('向量中的括号不匹配')
      if (closes.length === 0) break
    }
    if (closes.length > 0) throw new Error('向量中的括号未闭合')
    rows = parseMatrixInput(t.slice(0, end))
  }
  if (rows.length !== 1 && rows[0].length !== 1) throw new Error('每个向量须为单行或单列')
  const rest = t.slice(end).replace(/^\s*(?:\^\{?\s*(?:\\(?:mathrm|mathsf|text)\s*\{?\s*[Tt]\s*\}?|\\top|[Tt])\s*\}?|')/, '').trimStart()
  return { vector: rows.length === 1 ? rows[0] : rows.map((row) => row[0]), rest }
}
