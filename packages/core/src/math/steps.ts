/**
 * 例题讲解用的「关键中间结果」：由内核算出，放进课堂提示词，要求老师讲解里的数字和这里一致、不许自己另算。
 * exampleSteps(family, seed) 按 seed 生成变式并读取关键结果；能从往年题读出参数时也可直接计算。
 *
 * 输出里的公式都是 LaTeX（不带 $），steps 是 Markdown + $LaTeX$ 的分步要点。
 */
import type { AnswerSpec } from '../types.ts'
import { type Q, q, qAdd, qEq, qIsZero, qMul, qNeg, qToLatex, qs } from './rational.ts'
import { cofactor, det, identity, inverse, matMul, matScale, matSub, rref, toLatexMatrix, toQMatrix, transpose } from './matrix.ts'
import { type VariantFamilyId, familiesIn, variantFamily } from './families.ts'
import { extractLatexMatrices } from './parse.ts'

type Num = number | string | Q

export interface StepFact {
  /** 中文名，例：「|A−2E|」「(A−2E)^{-1}」「主元列」 */
  name: string
  /** LaTeX（不带 $）；text 为 true 时是纯文字 */
  value: string
  text?: boolean
}

export interface ExampleSteps {
  family: VariantFamilyId
  /** 按 seed 生成时有；按参数直接算时为 undefined */
  seed?: number
  /** 题干（Markdown + $LaTeX$） */
  stem: string
  answer: AnswerSpec
  /** 给人看的答案（Markdown + $LaTeX$） */
  answerContent: string
  /** 关键中间结果 */
  facts: StepFact[]
  /** 分步要点（Markdown + $LaTeX$），讲解按这个顺序 */
  steps: string[]
}

const sgnTerm = (c: Q, first: boolean, body: string): string => {
  const neg = c.n < 0n
  const abs = neg ? qNeg(c) : c
  const coef = qEq(abs, q(1)) ? '' : qToLatex(abs)
  return `${neg ? '-' : first ? '' : '+'}${coef}${body}`
}

/* ============================== 矩阵方程 AX = B + kX ============================== */

export interface MatrixEquationSteps {
  k: Q
  /** 系数矩阵 A − kE */
  M: Q[][]
  detM: Q
  /** (A − kE)^{-1}；不可逆时为 null */
  inv: Q[][] | null
  /** 解 X；不唯一时为 null */
  X: Q[][] | null
}

/** AX = B + kX：移项得 (A − kE)X = B。返回系数矩阵、它的行列式、逆矩阵和解 */
export function matrixEquationCore(A: readonly (readonly Num[])[], B: readonly (readonly Num[])[], k: Num): MatrixEquationSteps {
  const QA = toQMatrix(A)
  const QB = toQMatrix(B)
  const kk = q(k)
  const M = matSub(QA, matScale(identity(QA.length), kk))
  const detM = det(M)
  const inv = qIsZero(detM) ? null : inverse(M)
  const X = inv ? matMul(inv, QB) : null
  return { k: kk, M, detM, inv, X }
}

function kTerm(k: Q): string {
  // AX − kX：k = 1 → "-X"，k = −2 → "+2X"
  return sgnTerm(qNeg(k), false, 'X')
}

function kE(k: Q): string {
  return sgnTerm(qNeg(k), false, 'E')
}

export function matrixEquationSteps(A: readonly (readonly Num[])[], B: readonly (readonly Num[])[], k: Num, stem = ''): Omit<ExampleSteps, 'family'> & { family: 'matrix_equation' } {
  const c = matrixEquationCore(A, B, k)
  if (!c.inv || !c.X) throw new Error('A − kE 不可逆，这道题没有唯一解')
  const QA = toQMatrix(A)
  const QB = toQMatrix(B)
  const Mname = `A${kE(c.k)}`
  const facts: StepFact[] = [
    { name: '移项后的方程', value: `(${Mname})X=B` },
    { name: Mname, value: toLatexMatrix(c.M) },
    { name: `|${Mname}|`, value: qToLatex(c.detM) },
    { name: `(${Mname})^{-1}`, value: toLatexMatrix(c.inv) },
    { name: 'X', value: toLatexMatrix(c.X) },
  ]
  const aug = c.M.map((r, i) => [...r, ...QB[i]])
  const red = rref(aug)
  const steps = [
    `移项：$AX${kTerm(c.k)}=B$，即 $(${Mname})X=B$。`,
    `$${Mname}=${toLatexMatrix(c.M)}$，$|${Mname}|=${qToLatex(c.detM)}\\ne 0$，所以 $${Mname}$ 可逆，$X=(${Mname})^{-1}B$。`,
    `求逆（或对 $(${Mname}\\mid B)$ 作初等行变换化成 $(E\\mid X)$）：$(${Mname})^{-1}=${toLatexMatrix(c.inv)}$。`,
    `$X=(${Mname})^{-1}B=${toLatexMatrix(c.X)}$。`,
    `验算：$AX=${toLatexMatrix(matMul(QA, c.X))}$，$B${sgnTerm(c.k, false, 'X')}=${toLatexMatrix(matSub(QB, matScale(c.X, qNeg(c.k))))}$，两边相等。`,
  ]
  // 行变换的终点就是 (E | X)，和逆矩阵算出来的一致（内核自检）
  const Xr = red.R.map((r) => r.slice(QA.length))
  if (!Xr.every((r, i) => r.every((x, j) => qEq(x, c.X![i][j])))) throw new Error('内部错误：行变换结果和逆矩阵结果不一致')
  return {
    family: 'matrix_equation',
    stem,
    answer: { type: 'matrix', rows: c.X.map((r) => r.map(qs)) },
    answerContent: `$X=${toLatexMatrix(c.X)}$`,
    facts,
    steps,
  }
}

/* ============================== 极大无关组 ============================== */

export interface IndependentSetCore {
  /** 以 α1…αn 为列的矩阵 */
  A: Q[][]
  /** A 的行最简形 */
  R: Q[][]
  /** 主元列（从 1 开始），就是一个极大无关组 */
  basis: number[]
  rank: number
  /** 非主元列 αj = Σ c·α_basis */
  relations: { index: number; terms: { index: number; coeff: Q }[] }[]
}

/** vectors[i] 是 α_{i+1} */
export function independentSetCore(vectors: readonly (readonly Num[])[]): IndependentSetCore {
  const A = transpose(toQMatrix(vectors))
  const { R, pivots, rank } = rref(A)
  const n = vectors.length
  const relations = Array.from({ length: n }, (_, j) => j)
    .filter((j) => !pivots.includes(j))
    .map((j) => ({
      index: j + 1,
      terms: pivots.map((p, i) => ({ index: p + 1, coeff: R[i][j] })).filter((t) => !qIsZero(t.coeff)),
    }))
  return { A, R, basis: pivots.map((p) => p + 1), rank, relations }
}

function relationLatex(r: { index: number; terms: { index: number; coeff: Q }[] }): string {
  const rhs = r.terms.length ? r.terms.map((t, k) => sgnTerm(t.coeff, k === 0, `\\alpha_${t.index}`)).join('') : '0'
  return `\\alpha_${r.index}=${rhs}`
}

export function independentSetSteps(vectors: readonly (readonly Num[])[], stem = ''): Omit<ExampleSteps, 'family'> & { family: 'max_independent_set' } {
  const c = independentSetCore(vectors)
  const n = vectors.length
  const cols = Array.from({ length: n }, (_, i) => `\\alpha_${i + 1}`).join(',')
  const basisLatex = c.basis.map((i) => `\\alpha_${i}`).join(',')
  const rels = c.relations.map(relationLatex)
  const facts: StepFact[] = [
    { name: `A=(${cols})`, value: toLatexMatrix(c.A) },
    { name: '行最简形', value: toLatexMatrix(c.R) },
    { name: '秩', value: String(c.rank) },
    { name: '主元列', value: c.basis.map((i) => `第 ${i} 列`).join('、'), text: true },
    { name: '极大无关组', value: basisLatex },
    ...rels.map((r, i) => ({ name: `表示式 ${i + 1}`, value: r })),
  ]
  const steps = [
    `以向量为列拼成矩阵 $A=(${cols})=${toLatexMatrix(c.A)}$。`,
    `只用初等行变换化成行最简形：$${toLatexMatrix(c.R)}$。`,
    `主元在第 ${c.basis.join('、')} 列，秩为 ${c.rank}，所以 $${basisLatex}$ 是一个极大无关组。`,
    rels.length
      ? `非主元列的数字就是表示系数：${rels.map((r) => `$${r}$`).join('，')}。`
      : '没有非主元列：向量组本身线性无关。',
  ]
  const value = `极大无关组为 $${basisLatex}$${rels.length ? `，且 ${rels.map((r) => `$${r}$`).join('，')}` : ''}`
  return {
    family: 'max_independent_set',
    stem,
    answer: { type: 'independent_set', vectors: vectors.map((v) => v.map((x) => qs(q(x)))) },
    answerContent: value,
    facts,
    steps,
  }
}

/* ============================== 代数余子式的线性组合 ============================== */

export interface CofactorCore {
  D: Q[][]
  detD: Q
  /** 第 row 行各元素的代数余子式 A_{row,j} */
  cofactors: Q[]
  /** 把第 row 行换成系数后的行列式 */
  replaced: Q[][]
  /** Σ k_j A_{row,j} */
  value: Q
  /** 常见错误：误把第 row 列换成系数得到的值 */
  wrongColumnValue: Q
}

/** row 从 0 开始 */
export function cofactorCore(D: readonly (readonly Num[])[], row: number, coeffs: readonly Num[]): CofactorCore {
  const QD = toQMatrix(D)
  const ks = coeffs.map((c) => q(c))
  const cofactors = QD[row].map((_, j) => cofactor(QD, row, j))
  const value = cofactors.reduce((s, a, j) => qAdd(s, qMul(ks[j], a)), q(0))
  const replaced = QD.map((r, i) => (i === row ? ks.slice() : r.slice()))
  const viaDet = det(replaced)
  if (!qEq(viaDet, value)) throw new Error('内部错误：按定义算和换行后的行列式不一致')
  const wrongCol = QD.map((r, i) => r.map((x, j) => (j === row ? ks[i] : x)))
  return { D: QD, detD: det(QD), cofactors, replaced, value, wrongColumnValue: det(wrongCol) }
}

export function cofactorSteps(D: readonly (readonly Num[])[], row: number, coeffs: readonly Num[], stem = ''): Omit<ExampleSteps, 'family'> & { family: 'cofactor_combination' } {
  const c = cofactorCore(D, row, coeffs)
  const r = row + 1
  const ks = coeffs.map((x) => q(x))
  const expr = ks
    .map((k, j) => ({ k, j }))
    .filter((t) => !qIsZero(t.k))
    .map((t, i) => sgnTerm(t.k, i === 0, `A_{${r}${t.j + 1}}`))
    .join('')
  const facts: StepFact[] = [
    { name: '行号', value: `第 ${r} 行（$A_{ij}$ 的第一个下标 $i$ 是行号，第二个下标 $j$ 是列号）`, text: true },
    { name: 'D', value: qToLatex(c.detD) },
    ...c.cofactors.map((a, j) => ({ name: `A_{${r}${j + 1}}`, value: qToLatex(a) })),
    { name: `把第 ${r} 行换成 (${ks.map(qToLatex).join(',')}) 后的行列式`, value: `${toLatexMatrix(c.replaced, 'vmatrix')}=${qToLatex(c.value)}` },
    { name: expr, value: qToLatex(c.value) },
    { name: `常见错误：误换第 ${r} 列得到`, value: qToLatex(c.wrongColumnValue) },
  ]
  const steps = [
    `每一项都是 $A_{${r}j}$（第一个下标 ${r} 是行号），都属于第 ${r} 行。$A_{${r}j}$ 是划掉第 ${r} 行算出来的，和第 ${r} 行的元素无关，所以 $${expr}$ 等于把 $D$ 的第 ${r} 行换成 $(${ks.map(qToLatex).join(',')})$ 得到的行列式（新行列式按第 ${r} 行展开就是这个式子）。`,
    `换行后：$${toLatexMatrix(c.replaced, 'vmatrix')}$。`,
    `算这个 4 阶行列式（先用倍加把一列化出 0 再展开）：结果是 $${qToLatex(c.value)}$。`,
    `对照：各代数余子式 ${c.cofactors.map((a, j) => `$A_{${r}${j + 1}}=${qToLatex(a)}$`).join('，')}，代入 $${expr}$ 也是 $${qToLatex(c.value)}$。`,
    `注意换的是第 ${r} 行，不是第 ${r} 列；换成列会得到 $${qToLatex(c.wrongColumnValue)}$，是错的。`,
  ]
  return {
    family: 'cofactor_combination',
    stem,
    answer: { type: 'scalar', value: qs(c.value) },
    answerContent: `$${expr}=${qToLatex(c.value)}$`,
    facts,
    steps,
  }
}

/* ============================== 按 seed ============================== */

/** 按母题和 seed 生成变式，再算关键中间结果（同一 seed 结果相同；答案和变式题的标准答案一致） */
export function exampleSteps(family: VariantFamilyId, seed: number): ExampleSteps {
  const f = variantFamily(family)
  if (!f) throw new Error(`不认识的母题：${family}`)
  const v = f.make(seed)
  if ('explanation' in v) {
    return { ...v.explanation, family, seed, stem: v.stem, answer: v.answer, answerContent: v.params.answerContent }
  }
  const { params, stem, answer } = v
  switch (params.family) {
    case 'matrix_equation':
      return { ...matrixEquationSteps(params.A, params.B, params.k, stem), seed, answer }
    case 'max_independent_set':
      return { ...independentSetSteps(params.vectors, stem), seed, answer }
    case 'cofactor_combination':
      return { ...cofactorSteps(params.D, params.rowNo - 1, params.coeffs, stem), seed, answer }
  }
}

/** 把例题写成提示词里的一段（给老师看的「程序算好的例题」） */
export function exampleStepsText(ex: ExampleSteps): string {
  return [
    `题目：${ex.stem}`,
    `关键中间结果：`,
    ...ex.facts.map((f) => `- ${f.name}：${f.text ? f.value : `$${f.value}$`}`),
    `分步：`,
    ...ex.steps.map((s, i) => `${i + 1}. ${s}`),
    `答案：${ex.answerContent}`,
  ].join('\n')
}

/** 短一点的写法（往年题摘录后面附的程序核算结果）：中间结果和答案，不带分步 */
export function exampleFactsText(ex: ExampleSteps): string {
  return [...ex.facts.map((f) => `${f.name}：${f.text ? f.value : `$${f.value}$`}`), `答案：${ex.answerContent}`].join('；')
}

/* ============================== 从题干算（往年题） ============================== */

/**
 * 认得出的往年题（矩阵方程 AX=B+kX、代数余子式的线性组合、极大无关组）：从题干里读出矩阵，用内核算出答案和中间结果。
 * 读不出来、读出来的东西不成题（不可逆、行号不一致、向量维数不一）都返回 null，调用方照旧按「没有标准答案」处理。
 */
export function stemSteps(stem: string): ExampleSteps | null {
  for (const fam of familiesIn(stem)) {
    try {
      const r = fam === 'matrix_equation' ? stemMatrixEquation(stem)
        : fam === 'cofactor_combination' ? stemCofactor(stem)
        : fam === 'max_independent_set' ? stemIndependentSet(stem)
        : null
      if (r) return r
    } catch {
      /* 读不出来就换下一个母题 */
    }
  }
  return null
}

function stemMatrixEquation(stem: string): ExampleSteps | null {
  const mats = extractLatexMatrices(stem).map((m) => m.rows)
  if (mats.length < 2) return null
  const [A, B] = mats
  const n = A.length
  if (n < 2 || A.some((r) => r.length !== n) || B.length !== n) return null
  const flat = stem.replace(/\s+/g, '')
  const m = /AX=B(?:([+-])(\d*)X)?(?![A-Za-z0-9])/.exec(flat)
  if (!m) return null
  const k = m[1] ? (m[1] === '-' ? -1 : 1) * (m[2] ? Number(m[2]) : 1) : 0
  const c = matrixEquationCore(A, B, k)
  if (!c.inv || !c.X) return null
  return matrixEquationSteps(A, B, k, stem)
}

function stemCofactor(stem: string): ExampleSteps | null {
  const D = extractLatexMatrices(stem)
    .map((m) => m.rows)
    .find((M) => M.length >= 3 && M.every((r) => r.length === M.length))
  if (!D) return null
  // 要求的式子：最后一个含 A_{数字数字} 的公式（跳过「代数余子式为 $A_{ij}$」）
  const exprs = [...stem.matchAll(/\$([^$]*)\$/g)].map((x) => x[1]).filter((e) => /A_\{?\d\}?\{?\d\}?/.test(e))
  const expr = exprs.at(-1)
  if (!expr) return null
  const coeffs: Q[] = D.map(() => q(0))
  let row = -1
  let terms = 0
  for (const t of expr.replace(/\s+/g, '').matchAll(/([+-]?)(\d*)A_\{?(\d)\}?\{?(\d)\}?/g)) {
    const i = Number(t[3]) - 1
    const j = Number(t[4]) - 1
    if ((row >= 0 && i !== row) || i < 0 || i >= D.length || j < 0 || j >= D.length) return null
    row = i
    coeffs[j] = qAdd(coeffs[j], q((t[1] === '-' ? -1 : 1) * (t[2] ? Number(t[2]) : 1)))
    terms++
  }
  if (row < 0 || terms === 0) return null
  return cofactorSteps(D, row, coeffs, stem)
}

function stemIndependentSet(stem: string): ExampleSteps | null {
  const vecs = extractLatexMatrices(stem)
    .map((m) => m.rows)
    .filter((M) => M.length >= 2 && M.every((r) => r.length === 1))
    .map((M) => M.map((r) => r[0]))
  if (vecs.length < 2 || vecs.some((v) => v.length !== vecs[0].length)) return null
  return independentSetSteps(vecs, stem)
}
