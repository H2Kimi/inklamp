/**
 * 判分（纯函数）：
 * - 程序核对：math.verifyAnswer（换数题、程序认得出的往年题、AI 出的经程序核对过的题）
 * - 直接比对：选择题比字母；填空题规范化后比（1/2、0.5、\frac{1}{2} 等价；「R(A)=2」取等号右边；≤ 和 \le 等价；
 *   逗号隔开的几个值不计顺序；参考答案是矩阵的按数值比；集合式 Ā、A^c、\overline{A} 同一种写法）；参考答案可以有几种等价写法
 * - 程序比不了的（写法读不懂、集合式写法不同）：交给学生自评（pending_self），不直接记 0 分
 * - 按要点：AI 判（server 调模型）或学生自评；证据必须是学生原文
 * 没答的不判（0 分，不记作答）。得分到满分的 8 成算「做对」（进不进错题本、掌握度按这个）。
 */
import { extractChoiceLetters, normalizeMathChars, parseMatrixInput, parseScalarInput, verifyAnswer } from '../math/index.ts'
import { qEq, qs } from '../math/rational.ts'
import type { AnswerSpec } from '../types.ts'
import type { ItemGrade, ItemKey, ItemKind, MockAnswer, RubricAward, RubricItem } from './types.ts'

/** 得分到满分的这个比例算做对 */
export const CORRECT_RATIO = 0.8

export const isCorrect = (score: number, max: number) => max > 0 && score >= CORRECT_RATIO * max - 1e-9

/* ============================== 作答 ============================== */

/** 矩阵格子 → 「1, 2; 3, 4」（空格子写 ?，核对会说看不懂） */
export function cellsText(cells: string[][]): string {
  return cells.map((r) => r.map((c) => c.trim() || '?').join(', ')).join('; ')
}

/** 学生写了东西没有（在纸上做也算答了） */
export function answered(a: MockAnswer | null | undefined): boolean {
  if (!a) return false
  if (a.paper) return true
  if (a.choice && a.choice.length > 0) return true
  if (a.text && a.text.trim() !== '') return true
  return !!a.cells && a.cells.some((r) => r.some((c) => c.trim() !== ''))
}

/** 作答写成一行字（存进作答记录的 input、错题本「我的答案」） */
export function answerText(a: MockAnswer | null | undefined): string {
  if (!a) return ''
  if (a.choice && a.choice.length) return [...a.choice].sort().join('')
  if (a.cells && a.cells.some((r) => r.some((c) => c.trim()))) return cellsText(a.cells)
  if (a.text && a.text.trim()) return a.text.trim()
  return a.paper ? '（在纸上做的）' : ''
}

/* ============================== 选择题 ============================== */

export function matchChoice(keys: string[], a: MockAnswer): { ok: boolean; normalized: string } {
  const got = a.choice && a.choice.length ? [...new Set(a.choice.map((c) => c.toUpperCase()))].sort() : extractChoiceLetters(a.text ?? '')
  const want = [...new Set(keys.map((k) => k.toUpperCase()))].sort()
  return { ok: got.length > 0 && got.join('') === want.join(''), normalized: got.join('') }
}

/* ============================== 填空题 ============================== */

const TEX_SYMBOLS: [RegExp, string][] = [
  [/\\(?:neq|ne)(?![a-zA-Z])/g, '≠'],
  [/\\(?:leq|le|leqslant)(?![a-zA-Z])/g, '≤'],
  [/\\(?:geq|ge|geqslant)(?![a-zA-Z])/g, '≥'],
  [/<=/g, '≤'],
  [/>=/g, '≥'],
  [/!=/g, '≠'],
  [/\\infty(?![a-zA-Z])/g, '∞'],
  [/\\pm(?![a-zA-Z])/g, '±'],
  [/\\(?:d|t)frac(?![a-zA-Z])/g, '\\frac'],
  [/\\mathrm\{([^{}]*)\}/g, '$1'],
  [/\\text\{([^{}]*)\}/g, '$1'],
  [/\\operatorname\{([^{}]*)\}/g, '$1'],
]

/** 填空答案规范化：全角半角、$、空格、LaTeX 写法、句末标点、「答：」 */
export function normalizeBlank(s: string): string {
  let t = normalizeMathChars(s)
  for (const [re, to] of TEX_SYMBOLS) t = t.replace(re, to)
  t = t
    .replace(/^\s*答\s*[:：]?/, '')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/\s+/g, '')
    .replace(/[。.;；，,、]+$/, '')
  return t
}

function scalarOf(s: string) {
  try {
    return parseScalarInput(s)
  } catch {
    return null
  }
}

function sameValue(a: string, b: string): boolean {
  const na = normalizeBlank(a)
  const nb = normalizeBlank(b)
  if (na === nb && na !== '') return true
  const qa = scalarOf(a)
  const qb = scalarOf(b)
  if (qa && qb) return qEq(qa, qb)
  // 「R(A)=2」对「2」：只比等号右边（左边是题目里的记号）
  const ra = na.includes('=') ? na.slice(na.lastIndexOf('=') + 1) : na
  const rb = nb.includes('=') ? nb.slice(nb.lastIndexOf('=') + 1) : nb
  return ra !== '' && ra === rb
}

const splitList = (s: string) =>
  normalizeBlank(s)
    .replace(/^[{(]|[})]$/g, '')
    .split(/[,，;；、]/)
    .filter(Boolean)

/** 逗号隔开的几个值（例如几个特征值）：不计顺序，个数和每个值都要对 */
function sameList(key: string, input: string): boolean {
  const a = splitList(key)
  const b = splitList(input)
  if (a.length < 2 || a.length !== b.length) return false
  const used = new Set<number>()
  for (const x of a) {
    const j = b.findIndex((y, i) => !used.has(i) && sameValue(x, y))
    if (j < 0) return false
    used.add(j)
  }
  return true
}

/* ------------------------------ 矩阵、集合式的填空 ------------------------------ */

/** 参考答案是不是一个矩阵（LaTeX 矩阵环境或 [[…],[…]]，至少两个数）；是就返回这个矩阵 */
export function blankMatrix(key: string): ReturnType<typeof parseMatrixInput> | null {
  if (!/\\begin\{[pbvBV]?matrix\}|\[\s*\[/.test(key)) return null
  // LaTeX 矩阵在哪都认；「A^3=[[1,6],[0,1]]」这种取等号右边
  for (const text of [key, key.slice(key.lastIndexOf('=') + 1)]) {
    try {
      const m = parseMatrixInput(text)
      if (m.length * (m[0]?.length ?? 0) >= 2) return m
    } catch {
      /* 试下一种 */
    }
  }
  return null
}

const SET_MARK = /[∪∩∁]|\\(?:cup|cap|overline|bar|complement)(?![a-zA-Z])|\^\s*\{?\s*[cC]\s*\}?|[\u0304\u0305]/

/** 参考答案是不是集合（事件）运算式：有 ∪ ∩ 补集记号、只用大写字母 */
export function isSetExpr(key: string): boolean {
  const t = key.normalize('NFD')
  return SET_MARK.test(t) && /[A-Z]/.test(t) && !/[0-9a-z]{2,}/.test(t.replace(/\\[a-zA-Z]+/g, ''))
}

/**
 * 集合式规范成一种写法：Ā、A 上划线、\overline{A}、\bar A、A^{c}、A^C、∁A 都写成 A^c；
 * \overline{AB} 写成 (AB)^c；∩ 和不写（AB）一样；\cup 写成 ∪；空格、$ 去掉。
 */
export function normalizeSetExpr(s: string): string {
  // 先把上划线（组合字符）换成 ^c，再做全角半角、$、LaTeX 空格的规范化（NFKC 会把 A 和上划线又合成 Ā）
  let t = normalizeMathChars(s.normalize('NFD').replace(/([A-Za-z)])[\u0304\u0305]/g, '$1^c'))
  t = t.replace(/\\cup(?![a-zA-Z])/g, '∪').replace(/\\cap(?![a-zA-Z])|∩/g, '').replace(/\\(?:left|right)(?![a-zA-Z])/g, '')
  for (let k = 0; k < 3; k++) {
    t = t.replace(/\\(?:overline|bar)\s*\{([^{}]+)\}/g, (_, x: string) => (/^\s*[A-Z]\s*$/.test(x) ? `${x.trim()}^c` : `(${x})^c`))
  }
  return t
    .replace(/\\(?:overline|bar)\s*([A-Z])/g, '$1^c')
    .replace(/(?:\\complement|∁)\s*([A-Z])/g, '$1^c')
    .replace(/\^\s*\{\s*[cC]\s*\}|\^\s*[cC](?![a-zA-Z])/g, '^c')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/\s+/g, '')
    .replace(/[。.;；，,、]+$/, '')
}

export interface BlankMatch {
  ok: boolean
  normalized: string
  /** 程序比不了（矩阵读不懂、集合式写法不一样）：交给学生自评，不直接记 0 分 */
  unsure?: true
  reason?: string
}

export function matchBlank(keys: string[], input: string): BlankMatch {
  const normalized = normalizeBlank(input)
  if (!normalized) return { ok: false, normalized }
  const usable = keys.filter((k) => k.trim() !== '')
  if (usable.some((k) => sameValue(k, input) || sameList(k, input))) return { ok: true, normalized }
  // 矩阵：按数值逐个比（[[1,6],[0,1]]、分行、空格分隔、LaTeX 都认）
  const matrices = usable.map(blankMatrix).filter((m) => m !== null)
  if (matrices.length) {
    let readable = false
    for (const rows of matrices) {
      const v = verifyAnswer({ type: 'matrix', rows: rows.map((r) => r.map(qs)) }, input)
      if (v.ok) return { ok: true, normalized: v.normalized }
      if (!v.unreadable) readable = true
    }
    return readable ? { ok: false, normalized } : { ok: false, normalized, unsure: true, reason: '矩阵没读懂，对照参考答案自己打分' }
  }
  // 集合（事件）运算式：Ā、A^c、\overline{A} 都认；写法不同（例如德摩根律变形过）程序比不了，交给学生自评
  const sets = usable.filter(isSetExpr)
  if (sets.length) {
    const got = normalizeSetExpr(input)
    if (sets.some((k) => normalizeSetExpr(k) === got)) return { ok: true, normalized: got }
    return { ok: false, normalized: got, unsure: true, reason: '集合的写法程序比不了，对照参考答案自己打分' }
  }
  return { ok: false, normalized }
}

/* ============================== 按要点 ============================== */

/** 证据要能在学生原文里找到（忽略空白和 $）；找不到的那一条按 0 分算 */
export function evidenceFound(evidence: string, studentText: string): boolean {
  const clean = (s: string) => s.normalize('NFKC').replace(/[\s$]/g, '')
  const e = clean(evidence)
  return e.length >= 2 && clean(studentText).includes(e)
}

/** 把 AI 给的每条要点得分整理好：分数夹在 0 到这条的分值之间、证据对不上原文的归零；总分夹在 0 到满分 */
export function settleRubric(
  rubric: RubricItem[],
  awards: { got: number; evidence: string | null; note?: string }[],
  studentText: string,
  max: number,
): { points: RubricAward[]; score: number } {
  const points: RubricAward[] = rubric.map((r, i) => {
    const a = awards[i]
    let got = a && Number.isFinite(a.got) ? Math.max(0, Math.min(r.score, a.got)) : 0
    const ev = a?.evidence && evidenceFound(a.evidence, studentText) ? a.evidence : null
    if (!ev) got = 0
    return { text: r.text, max: r.score, got: Math.round(got * 2) / 2, evidence: ev, ...(a?.note ? { note: a.note } : {}) }
  })
  const sum = points.reduce((s, p) => s + p.got, 0)
  return { points, score: Math.max(0, Math.min(max, Math.round(sum * 2) / 2)) }
}

/** 评分要点的分值按比例换到这道题的分值（AI 给的要点分加起来不一定正好等于分值） */
export function scaleRubric(rubric: RubricItem[], max: number): RubricItem[] {
  const sum = rubric.reduce((s, r) => s + Math.max(0, r.score), 0)
  if (rubric.length === 0) return []
  if (sum <= 0) return rubric.map((r) => ({ text: r.text, score: Math.round((max / rubric.length) * 2) / 2 }))
  if (Math.abs(sum - max) < 1e-9) return rubric.map((r) => ({ ...r }))
  const scaled = rubric.map((r) => ({ text: r.text, score: Math.round(((Math.max(0, r.score) * max) / sum) * 2) / 2 }))
  // 四舍五入后的差额补在最后一条
  const diff = max - scaled.reduce((s, r) => s + r.score, 0)
  scaled[scaled.length - 1].score = Math.max(0, Math.round((scaled[scaled.length - 1].score + diff) * 2) / 2)
  return scaled
}

/* ============================== 一道题 ============================== */

/**
 * 交卷时判一道题。程序核对、直接比对当场定分；按要点的：在纸上做的、选了自己打分的、没接 AI 的等学生自评，其余等 AI 判。
 */
export function gradeItem(
  key: ItemKey,
  kind: ItemKind,
  a: MockAnswer | null | undefined,
  max: number,
  opts: { selfGrade?: boolean; aiReady?: boolean } = {},
): ItemGrade {
  if (!answered(a)) return { status: 'final', score: 0, max, correct: false, answered: false, by: 'none' }
  const ans = a!
  if (key.gradeBy === 'program' && key.spec && !ans.paper) {
    const input = ans.cells && ans.cells.some((r) => r.some((c) => c.trim())) ? cellsText(ans.cells) : (ans.text ?? (ans.choice ?? []).join(''))
    let v = verifyAnswer(key.spec as AnswerSpec, input)
    // 「2 个」「3 维」这种后面带了量词的数：去掉末尾的汉字再认一次
    const bare = input.replace(/[\u4e00-\u9fff]+[。.]?\s*$/, '').trim()
    if (!v.ok && key.spec?.type === 'scalar' && bare && bare !== input.trim()) v = verifyAnswer(key.spec as AnswerSpec, bare)
    // 读不懂写法（不是数值不对）：不直接记 0 分，交给学生对照参考答案自评
    if (!v.ok && v.unreadable) return { status: 'pending_self', score: 0, max, correct: false, answered: true, by: 'self', normalized: v.normalized, ...(v.reason ? { reason: v.reason } : {}) }
    const score = v.ok ? max : 0
    return { status: 'final', score, max, correct: v.ok, answered: true, by: 'program', normalized: v.normalized, ...(v.reason ? { reason: v.reason } : {}) }
  }
  if (key.gradeBy === 'match' && key.match) {
    const blankText = ans.cells && ans.cells.some((r) => r.some((c) => c.trim())) ? cellsText(ans.cells) : ans.text ?? ''
    const m: BlankMatch = kind === 'choice' || key.match.choice ? matchChoice(key.match.choice ?? [], ans) : matchBlank(key.match.blank ?? [], blankText)
    if (!m.ok && m.unsure) return { status: 'pending_self', score: 0, max, correct: false, answered: true, by: 'self', normalized: m.normalized, ...(m.reason ? { reason: m.reason } : {}) }
    const score = m.ok ? max : 0
    return { status: 'final', score, max, correct: m.ok, answered: true, by: 'match', normalized: m.normalized }
  }
  // 按要点
  const self = ans.paper || opts.selfGrade || !opts.aiReady || !key.rubric?.length || !(ans.text ?? '').trim()
  return { status: self ? 'pending_self' : 'pending_ai', score: 0, max, correct: false, answered: true, by: self ? 'self' : 'ai' }
}

/** 学生自己打分（自评、改 AI 的分）：分数夹在 0 到满分，按半分取整 */
export function studentScore(g: ItemGrade, score: number): ItemGrade {
  const s = Math.max(0, Math.min(g.max, Math.round(score * 2) / 2))
  const fromAi = g.by === 'ai' || g.aiScore !== undefined
  const out: ItemGrade = { ...g, status: 'final', score: s, correct: isCorrect(s, g.max), by: fromAi ? 'ai' : 'self' }
  if (fromAi) {
    out.aiScore = g.aiScore ?? g.score
    if (s !== out.aiScore) out.changed = true
    else delete out.changed
  }
  return out
}
