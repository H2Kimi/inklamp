/**
 * 答案核算：把学生输入和 AnswerSpec 做等价比较。
 * - scalar：按有理数比较（1/2、0.5、\frac{1}{2} 等价）
 * - matrix：逐元素有理数比较，能认出「写成了转置」
 * - vector_set：基础解系这类「同一子空间的任意一组基」都算对；满秩时要求逐个平行
 * - choice：不区分大小写和顺序；判断题认 对/错/√/×/T/F 等写法
 * - text：物理、高数、线代与概率的特定格式按各自规则核对，其余文字规范化后比较
 */
import type { AnswerSpec, Rational } from '../types.ts'
import { type Q, ZERO, normalizeMathChars, parseRational, q, qAdd, qEq, qIsZero, qMul, qNeg, qs } from './rational.ts'
import { rank, shape, toPlainMatrix, toQMatrix, transpose } from './matrix.ts'
import { parseMatrixInput, parseVectorList } from './parse.ts'
import { verifyStructuredText } from './structured-answers.ts'
import { oralNumber, eventForm } from './verify-oral.ts'
import { close, verifyCalculusText } from './verify-calculus.ts'
import { verifyCalculus2Text, verifyOralFormula } from './verify-calculus2.ts'
import { verifyPhysicsText } from './physics-answer.ts'
import { verifyStepsText } from '../steps/verify.ts'
import { verifyEconText } from '../econ/verify.ts'

/** unreadable：读不懂写法（不是数值不对），判分时可以交给学生自评（2026-12 M2 收尾新增） */
export type VerifyResult = { ok: boolean; normalized: string; reason?: string; unreadable?: true }

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/* ============================== 标量 ============================== */

/** 解析标量答案：允许 "D=-282"、"答：33"、"−\frac{3}{2}"、"1.5" */
export function parseScalarInput(input: string): Q {
  let t = normalizeMathChars(input).trim()
  t = t.replace(/^答[:]?/, '').trim()
  const eq = t.lastIndexOf('=')
  if (eq >= 0) t = t.slice(eq + 1)
  t = t.replace(/[。.]+$/, '').trim()
  return parseRational(t)
}

function verifyScalar(value: Rational, input: string): VerifyResult {
  const expected = q(value)
  let got: Q
  try {
    got = parseScalarInput(input)
  } catch (e) {
    return { ok: false, normalized: input.trim(), reason: `看不懂这个数：${errMsg(e)}`, unreadable: true }
  }
  if (qEq(got, expected)) return { ok: true, normalized: qs(got) }
  const reason = !qIsZero(expected) && qEq(got, qNeg(expected)) ? '数值不对（符号可能反了）' : '数值不对'
  return { ok: false, normalized: qs(got), reason }
}

/* ============================== 矩阵 ============================== */

function verifyMatrix(rows: Rational[][], input: string): VerifyResult {
  const expected = toQMatrix(rows)
  let got: Q[][]
  try {
    got = parseMatrixInput(input)
  } catch (e) {
    return { ok: false, normalized: input.trim(), reason: `看不懂这个矩阵：${errMsg(e)}`, unreadable: true }
  }
  const normalized = toPlainMatrix(got)
  const [m, n] = shape(expected)
  const [gm, gn] = shape(got)
  if (gm !== m || gn !== n) {
    if (gm === n && gn === m && sameMatrix(transpose(got), expected)) {
      return { ok: false, normalized, reason: '看起来写成了转置' }
    }
    return { ok: false, normalized, reason: `矩阵大小不对：应为 ${m}×${n}，读到的是 ${gm}×${gn}` }
  }
  const wrong: string[] = []
  for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) if (!qEq(got[i][j], expected[i][j])) wrong.push(`第 ${i + 1} 行第 ${j + 1} 列`)
  if (wrong.length === 0) return { ok: true, normalized }
  if (m === n && m > 1 && sameMatrix(transpose(got), expected)) return { ok: false, normalized, reason: '看起来写成了转置' }
  const list = wrong.length > 3 ? `${wrong.slice(0, 3).join('、')} 等 ${wrong.length} 处` : wrong.join('、')
  return { ok: false, normalized, reason: `${list}不对` }
}

function sameMatrix(A: Q[][], B: Q[][]): boolean {
  if (A.length !== B.length) return false
  return A.every((r, i) => r.length === B[i].length && r.every((x, j) => qEq(x, B[i][j])))
}

/* ============================== 向量组 ============================== */

function vecText(v: Q[]): string {
  return `(${v.map(qs).join(',')})`
}

/** u 是否为 v 的非零倍数 */
function parallel(u: Q[], v: Q[]): boolean {
  return rank([u, v]) === 1 && u.some((x) => !qIsZero(x)) && v.some((x) => !qIsZero(x))
}

function verifyVectorSet(vectors: Rational[][], input: string): VerifyResult {
  const S = toQMatrix(vectors)
  const dim = S.length > 0 ? S[0].length : 0
  let V: Q[][]
  try {
    V = parseVectorList(input, dim || undefined)
  } catch (e) {
    return { ok: false, normalized: input.trim(), reason: `看不懂这组向量：${errMsg(e)}`, unreadable: true }
  }
  const normalized = V.map(vecText).join(',')
  if (S.length === 0) {
    return V.length === 0 ? { ok: true, normalized } : { ok: false, normalized, reason: '标准答案为空（只有零解）' }
  }
  if (V.some((v) => v.length !== dim)) return { ok: false, normalized, reason: `向量维数不对：应为 ${dim} 维` }
  const r = rank(S)
  if (V.length !== r) return { ok: false, normalized, reason: `向量个数不对：应为 ${r} 个` }
  if (rank(V) !== V.length) return { ok: false, normalized, reason: '所给向量线性相关，不能作为一组基' }
  if (r < dim) {
    // 真子空间（基础解系等）：任意一组基都对，只要张成同一空间
    for (let i = 0; i < V.length; i++) {
      if (rank([...S, V[i]]) !== r) return { ok: false, normalized, reason: `第 ${i + 1} 个向量不在标准答案的空间里` }
    }
    return { ok: true, normalized }
  }
  // 满秩时「张成同一空间」没有意义，改为逐个平行匹配（如各特征值的特征向量）
  const used = new Set<number>()
  for (let i = 0; i < V.length; i++) {
    const j = S.findIndex((s, k) => !used.has(k) && parallel(V[i], s))
    if (j < 0) return { ok: false, normalized, reason: `第 ${i + 1} 个向量和标准答案里的向量都不成比例` }
    used.add(j)
  }
  return { ok: true, normalized }
}

/* ============================== 选择题 ============================== */

const FALSE_RE = /(不对|不正确|不是|错误|错|×|✗|✘|false|^f$|否|^no$|^n$)/i
const TRUE_RE = /(对|正确|√|✓|✔|true|^t$|是|^yes$|^y$)/i

function tfValue(s: string): boolean | null {
  const t = s.normalize('NFKC').trim()
  if (FALSE_RE.test(t)) return false
  if (TRUE_RE.test(t)) return true
  return null
}

/** 从输入里取出选项字母（大写、去重、排序） */
export function extractChoiceLetters(input: string): string[] {
  const t = input.normalize('NFKC')
  const toks = t.match(/[A-Za-z]+/g) ?? []
  let letters: string[]
  if (toks.length === 1) letters = [...toks[0]]
  else letters = toks.filter((x) => x.length === 1)
  if (letters.length === 0 && toks.length > 0) letters = [...toks.join('')]
  return [...new Set(letters.map((c) => c.toUpperCase()))].sort()
}

function verifyChoice(keys: string[], input: string): VerifyResult {
  // 判断题：标准答案是 对/错（或 T/F）。键是单个字母时，只有学生没写字母才按对错理解
  if (keys.length === 1) {
    const key = keys[0].normalize('NFKC').trim()
    const kv = tfValue(key)
    if (kv !== null && (!/^[A-Za-z]$/.test(key) || !/[A-Za-z]/.test(input.normalize('NFKC')))) {
      const got = tfValue(input)
      if (got === null) return { ok: false, normalized: input.trim(), reason: '没有读出是「对」还是「错」' }
      const normalized = got ? '对' : '错'
      return got === kv ? { ok: true, normalized } : { ok: false, normalized, reason: '判断反了' }
    }
  }
  const allLetters = keys.length > 0 && keys.every((k) => /^[A-Za-z]$/.test(k.normalize('NFKC').trim()))
  if (allLetters) {
    const want = [...new Set(keys.map((k) => k.normalize('NFKC').trim().toUpperCase()))].sort()
    const got = extractChoiceLetters(input)
    const normalized = got.join('')
    if (got.length === 0) return { ok: false, normalized, reason: '没有读到选项字母' }
    if (got.join() === want.join()) return { ok: true, normalized }
    const missing = want.filter((k) => !got.includes(k))
    const extra = got.filter((k) => !want.includes(k))
    if (want.length > 1 && extra.length === 0 && missing.length > 0) return { ok: false, normalized, reason: '少选了' }
    if (want.length > 1 && missing.length === 0 && extra.length > 0) return { ok: false, normalized, reason: '多选了' }
    return { ok: false, normalized, reason: '选项不对' }
  }
  // 其他文字选项：按集合比较
  const norm = (s: string): string => s.normalize('NFKC').trim().toLowerCase()
  const want = [...new Set(keys.map(norm))].sort()
  const got = [...new Set(input.split(/[,，、;；\s]+/).map(norm).filter((x) => x !== ''))].sort()
  const normalized = got.join(',')
  return got.join('\u0000') === want.join('\u0000') ? { ok: true, normalized } : { ok: false, normalized, reason: '选项不对' }
}

/* ============================== 线性关系（极大无关组） ============================== */

/** 「极大无关组 + 其余向量的表示式」的结构化形式；下标从 1 开始，和题目里的 α_i 一致 */
export interface LinearRelations {
  basis: number[]
  relations: { index: number; terms: { index: number; coeff: Q }[] }[]
}

const COEF = String.raw`(?:\([+-]?\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?\)|\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?)`
const TERM = String.raw`${COEF}?α\d+`
// 每次新建正则，避免全局正则的 lastIndex 串用
const eqRe = (): RegExp => new RegExp(String.raw`α(\d+)=((?:[+-]?${TERM})(?:[+-]${TERM})*|0)(?![\d.α])`, 'g')
const termRe = (): RegExp => new RegExp(String.raw`([+-]?)(${COEF})?α(\d+)`, 'g')

function relationText(s: string): string {
  return normalizeMathChars(s)
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1/$2)')
    .replace(/\\[dt]?frac\s*(\d)\s*(\d)/g, '($1/$2)')
    .replace(/\\?alpha/gi, 'α')
    .replace(/ɑ/g, 'α')
    .replace(/(?<![A-Za-z\\])a(?=\s*_?\s*\{?\s*\d)/g, 'α')
    // 换行、以及「空白 + αk =」都当作语句分隔，免得几条表示式粘在一起
    .replace(/\n/g, ';')
    .replace(/\s+(?=α\s*_?\s*\{?\s*\d+\s*\}?\s*=)/g, ';')
    .replace(/[\s_{}*]/g, '')
}

/**
 * 解析「α1,α2,α4；α3=-α1-α2，α5=α1+α2+α4」这类答案。
 * 认 α / \alpha / alpha / a 写法、下标 α_{1}、系数 2α1 / 1/2α1 / (1/2)α1 / \frac{1}{2}α1。
 * 读不到任何 α 时返回 null。
 */
export function parseLinearRelations(input: string): LinearRelations | null {
  const t = relationText(input)
  const relations: LinearRelations['relations'] = []
  const seen = new Set<number>()
  let rest = t
  for (const m of t.matchAll(eqRe())) {
    const index = Number(m[1])
    rest = rest.replace(m[0], ';')
    if (seen.has(index)) continue
    seen.add(index)
    const acc = new Map<number, Q>()
    if (m[2] !== '0') {
      for (const tm of m[2].matchAll(termRe())) {
        let c = tm[2] ? parseRational(tm[2]) : q(1)
        if (tm[1] === '-') c = qNeg(c)
        const k = Number(tm[3])
        acc.set(k, qAdd(acc.get(k) ?? ZERO, c))
      }
    }
    const terms = [...acc.entries()]
      .filter(([, c]) => !qIsZero(c))
      .sort((a, b) => a[0] - b[0])
      .map(([k, c]) => ({ index: k, coeff: c }))
    relations.push({ index, terms })
  }
  let basis = [...new Set([...rest.matchAll(/α(\d+)/g)].map((m) => Number(m[1])))]
  if (basis.length === 0) basis = [...new Set(relations.flatMap((r) => r.terms.map((x) => x.index)))]
  if (basis.length === 0 && relations.length === 0) return null
  basis.sort((a, b) => a - b)
  relations.sort((a, b) => a.index - b.index)
  return { basis, relations }
}

function coefText(c: Q, first: boolean): string {
  const neg = c.n < 0n
  const a = neg ? qNeg(c) : c
  const body = a.d === 1n ? (a.n === 1n ? '' : a.n.toString()) : `(${qs(a)})`
  return (neg ? '-' : first ? '' : '+') + body
}

/** 线性关系 → 规范文本，例「α1,α2,α4；α3=-α1-α2，α5=α1+α2+α4」 */
export function formatLinearRelations(rel: LinearRelations): string {
  const basis = rel.basis.map((i) => `α${i}`).join(',')
  const eqs = rel.relations.map((r) => {
    const rhs = r.terms.length === 0 ? '0' : r.terms.map((t, k) => `${coefText(t.coeff, k === 0)}α${t.index}`).join('')
    return `α${r.index}=${rhs}`
  })
  return eqs.length > 0 ? `${basis}；${eqs.join('，')}` : basis
}

function compareRelations(want: LinearRelations, got: LinearRelations): string | null {
  if (want.basis.join() !== got.basis.join()) return '极大无关组和标准答案不同（若你的取法也是极大无关组，请对照自评）'
  const gotMap = new Map(got.relations.map((r) => [r.index, r]))
  for (const w of want.relations) {
    const g = gotMap.get(w.index)
    if (!g) return `缺少 α${w.index} 的表示式`
    const same = w.terms.length === g.terms.length && w.terms.every((t, k) => t.index === g.terms[k].index && qEq(t.coeff, g.terms[k].coeff))
    if (!same) return `α${w.index} 的表示式不对`
  }
  const extra = got.relations.find((r) => !want.relations.some((w) => w.index === r.index))
  if (extra) return `α${extra.index} 不需要表示（它在极大无关组里或题目没有这个向量）`
  return null
}

/**
 * 按题目给的向量核对极大无关组答案：任何一组正确的极大无关组（不一定是主元列）
 * 加上正确的表示式都算对。vectors[i] 是 α_{i+1}。
 */
export function verifyIndependentSet(vectors: readonly (readonly Q[])[], input: string): VerifyResult {
  const rel = parseLinearRelations(input)
  if (!rel) return { ok: false, normalized: input.trim(), reason: '没有读到 α 向量' }
  const normalized = formatLinearRelations(rel)
  const n = vectors.length
  const all = [...rel.basis, ...rel.relations.flatMap((r) => [r.index, ...r.terms.map((t) => t.index)])]
  const bad = all.find((i) => i < 1 || i > n)
  if (bad !== undefined) return { ok: false, normalized, reason: `题目里没有 α${bad}` }
  const cols = vectors.map((v) => v.slice())
  const r = rank(cols)
  if (rel.basis.length !== r) return { ok: false, normalized, reason: `极大无关组应含 ${r} 个向量` }
  if (rank(rel.basis.map((i) => cols[i - 1])) !== r) return { ok: false, normalized, reason: '所选向量线性相关，不是极大无关组' }
  const basisSet = new Set(rel.basis)
  for (const rr of rel.relations) {
    if (basisSet.has(rr.index)) return { ok: false, normalized, reason: `α${rr.index} 在极大无关组里，不需要表示` }
    const outside = rr.terms.find((t) => !basisSet.has(t.index))
    if (outside) return { ok: false, normalized, reason: `α${rr.index} 的表示式用了极大无关组以外的 α${outside.index}` }
    const target = cols[rr.index - 1]
    const sum = target.map((_, k) => rr.terms.reduce((acc, t) => qAdd(acc, qMul(t.coeff, cols[t.index - 1][k])), ZERO))
    if (!sum.every((x, k) => qEq(x, target[k]))) return { ok: false, normalized, reason: `α${rr.index} 的表示式不对` }
  }
  const missing: number[] = []
  for (let i = 1; i <= n; i++) if (!basisSet.has(i) && !rel.relations.some((x) => x.index === i)) missing.push(i)
  if (missing.length > 0) return { ok: false, normalized, reason: `缺少 ${missing.map((i) => `α${i}`).join('、')} 的表示式` }
  return { ok: true, normalized }
}

/* ============================== 文字 ============================== */

const GREEK: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  eta: 'η',
  theta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  xi: 'ξ',
  pi: 'π',
  sigma: 'σ',
  phi: 'φ',
  varphi: 'φ',
}

/** 文字答案规范化：全角转半角、去空白和 $、小写、LaTeX 希腊字母转字符、去下标记号和句末标点 */
export function normalizeText(s: string): string {
  return normalizeMathChars(s)
    .replace(/\\([a-zA-Z]+)/g, (m, name: string) => GREEK[name] ?? m)
    .replace(/[\s_{}]/g, '')
    .replace(/、/g, ',')
    .replace(/[。.!！]+$/, '')
    .toLowerCase()
}

function verifyText(value: string, input: string): VerifyResult {
  const steps = verifyStepsText(value, input)
  if (steps) return steps
  const physics = verifyPhysicsText(value, input)
  if (physics) return physics
  const calculus = verifyCalculusText(value, input)
  if (calculus) return calculus
  const calculus2 = verifyCalculus2Text(value, input)
  if (calculus2) return calculus2
  const structured = verifyStructuredText(value, input)
  if (structured) return structured
  const want = normalizeText(value)
  const got = normalizeText(input)
  if (/[∪∩]|\\(?:cup|cap)/.test(value)) {
    const standard = eventForm(value)
    if (standard && standard === eventForm(input)) return { ok: true, normalized: standard }
  }
  // 有理数优先精确比较，根式和 π 等封闭算式按已有高数容差比较。
  if (/[√π²³⁰¹⁴-⁹]|\\?sqrt|\\?pi|(?:sin|cos|tan|log|ln|exp|abs)\s*[( {]/i.test(value + ' ' + input)) {
    const a = oralNumber(value), b = oralNumber(input)
    if (a !== undefined && b !== undefined) return { ok: close(a, b), normalized: input.trim() }
  }
  const formula = verifyOralFormula(value, input)
  if (formula) return formula
  if (want === got) return { ok: true, normalized: got }
  // 极大无关组一类：按线性关系语义比较
  if (/=/.test(value)) {
    const wr = parseLinearRelations(value)
    const gr = wr ? parseLinearRelations(input) : null
    if (wr && wr.relations.length > 0) {
      if (!gr) return { ok: false, normalized: got, reason: '没有读到 α 向量的表示式' }
      const reason = compareRelations(wr, gr)
      const normalized = formatLinearRelations(gr)
      return reason ? { ok: false, normalized, reason } : { ok: true, normalized }
    }
  }
  // 纯数值
  try {
    const a = parseScalarInput(value)
    const b = parseScalarInput(input)
    return qEq(a, b) ? { ok: true, normalized: qs(b) } : { ok: false, normalized: qs(b), reason: '数值不对' }
  } catch {
    const a = oralNumber(value), b = oralNumber(input)
    if (a !== undefined && b !== undefined) return { ok: close(a, b), normalized: input.trim() }
    // 不是算式，按文字比较
  }
  return { ok: false, normalized: got, reason: '和标准答案不一致' }
}

/* ============================== 总入口 ============================== */

/** 核对学生答案。normalized 是从输入里读到的规范形式，可回显给学生确认 */
export function verifyAnswer(spec: AnswerSpec, input: string): VerifyResult {
  const raw = typeof input === 'string' ? input : String(input ?? '')
  const econ = spec.type === 'text' && verifyEconText(spec.value, raw)
  if (econ) return econ
  if (raw.trim() === '') return { ok: false, normalized: '', reason: '没有填写答案' }
  switch (spec.type) {
    case 'scalar':
      return verifyScalar(spec.value, raw)
    case 'matrix':
      return verifyMatrix(spec.rows, raw)
    case 'vector_set':
      return verifyVectorSet(spec.vectors, raw)
    case 'choice':
      return verifyChoice(spec.keys, raw)
    case 'text':
      return verifyText(spec.value, raw)
    case 'independent_set':
      return verifyIndependentSet(
        spec.vectors.map((v) => v.map((x) => q(x))),
        raw,
      )
    default: {
      const never: never = spec
      return { ok: false, normalized: raw.trim(), reason: `不支持的答案类型：${(never as { type: string }).type}` }
    }
  }
}
