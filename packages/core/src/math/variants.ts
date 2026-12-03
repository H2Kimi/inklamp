/**
 * 母题变式：先定答案再造题，数字全部由代码生成并用有理数内核复核。
 * 同一 seed 结果完全相同。题干措辞和线代真题一致（中文 + LaTeX）。
 *
 * - variantMatrixEquation：AX = B + kX（k ∈ ±1, ±2, ±3），A − kE 的行列式为 ±1，X 为 |元素| ≤ 9 的整数矩阵
 * - variantMaxIndependentSet：4~5 个 3 维或 4 维整数向量，指定主元列和依赖关系，行最简形系数是小整数
 * - variantCofactorCombination：4 阶整数行列式某一行代数余子式的组合
 */
import type { AnswerSpec } from '../types.ts'
import type { ExampleSteps } from './steps.ts'
import { type Q, q, qEq, qIsZero, qToNumber, qs } from './rational.ts'
import { cofactorRowCombination, det, identity, matScale, matSub, rank, rref, solveLeft, toLatexMatrix, toQMatrix, transpose } from './matrix.ts'
import { type LinearRelations, formatLinearRelations } from './verify.ts'
import { type Rng, createRng } from './random.ts'

export interface Variant<P extends object> {
  stem: string
  answer: AnswerSpec
  params: P
}

export interface VariantWithSteps<P extends object> extends Variant<P> {
  explanation: Pick<ExampleSteps, 'facts' | 'steps'>
}

/** 生成题目时保留同一轮计算的中间结果，供 exampleSteps 直接使用。 */
export function variantWithSteps<F extends string, P extends object>(
  family: F,
  seed: number,
  params: P,
  { stem, answer, answerContent, facts, steps }: Omit<ExampleSteps, 'family' | 'seed'>,
): VariantWithSteps<P & { family: F; seed: number; answerContent: string }> {
  return { stem, answer, params: { ...params, family, seed, answerContent }, explanation: { facts, steps } }
}

/* ============================== 整数小工具 ============================== */

type IntMat = number[][]

function intMul(A: IntMat, B: IntMat): IntMat {
  return A.map((row) => B[0].map((_, j) => row.reduce((s, a, k) => s + a * B[k][j], 0)))
}
const maxAbs = (M: IntMat): number => Math.max(...M.flat().map(Math.abs))
const zeroCount = (M: IntMat): number => M.flat().filter((x) => x === 0).length
const toLatex = (M: IntMat, env: 'pmatrix' | 'vmatrix' | 'bmatrix' = 'pmatrix'): string => toLatexMatrix(toQMatrix(M), env)

/** 系数写法：1 → ""、−1 → "-"、首项正数不写加号 */
function signedCoef(c: number, first: boolean): string {
  const sign = c < 0 ? '-' : first ? '' : '+'
  const a = Math.abs(c)
  return sign + (a === 1 ? '' : String(a))
}

/** 偏向小数字的随机整数：先以 pSmall 的概率从 [−small, small] 取，否则从 [−big, big] 取 */
function biasedInt(rng: Rng, small: number, big: number, pSmall: number): number {
  return rng.chance(pSmall) ? rng.int(-small, small) : rng.int(-big, big)
}

function nonzeroInt(rng: Rng, lo: number, hi: number): number {
  for (;;) {
    const v = rng.int(lo, hi)
    if (v !== 0) return v
  }
}

/* ============================== AX = B + kX ============================== */

export interface MatrixEquationParams {
  family: 'matrix_equation'
  seed: number
  /** 方程 AX = B + kX 里的 k */
  k: number
  A: number[][]
  B: number[][]
  X: number[][]
  /** 系数矩阵 A − kE（行列式 ±1） */
  M: number[][]
  detM: number
  /** 给人看的答案（Markdown + LaTeX） */
  answerContent: string
}

/** 用初等矩阵造 3 阶整数矩阵，行列式 ±1：M = P·L·U */
function randomUnimodular(rng: Rng, n: number): IntMat {
  const L: IntMat = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : i > j ? rng.int(-2, 2) : 0)))
  const U: IntMat = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? (rng.chance(0.5) ? 1 : -1) : i < j ? rng.int(-2, 2) : 0)),
  )
  const LU = intMul(L, U)
  const perm = rng.shuffle(Array.from({ length: n }, (_, i) => i))
  return perm.map((p) => LU[p].slice())
}

/** 系数矩阵要像真题：元素不大、不太稀疏、不是三角阵、每行至少两个非零元 */
function niceCoefficient(M: IntMat): boolean {
  const n = M.length
  if (maxAbs(M) > 4 || zeroCount(M) > 3) return false
  if (M.some((r) => r.filter((x) => x !== 0).length < 2)) return false
  let upper = true
  let lower = true
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i > j && M[i][j] !== 0) upper = false
      if (i < j && M[i][j] !== 0) lower = false
    }
  return !upper && !lower
}

export function variantMatrixEquation(seed: number): Variant<MatrixEquationParams> {
  const rng = createRng(`matrix_equation:${seed}`)
  const k = rng.pick([1, -1, 2, -2, 3, -3])
  const n = 3
  const p = 2
  for (let attempt = 0; ; attempt++) {
    // 约束逐步放宽，保证一定能结束；硬约束（det = ±1、|X| ≤ 9）始终成立
    const bLimit = attempt < 400 ? 12 : attempt < 2000 ? 20 : 99
    const M = randomUnimodular(rng, n)
    if (attempt < 4000 && !niceCoefficient(M)) continue
    const A = M.map((r, i) => r.map((x, j) => (i === j ? x + k : x)))
    if (maxAbs(A) > 9 || (attempt < 4000 && zeroCount(A) > 2)) continue
    for (let t = 0; t < 30; t++) {
      const X: IntMat = Array.from({ length: n }, () => Array.from({ length: p }, () => biasedInt(rng, 4, 9, 0.55)))
      if (zeroCount(X) > 2) continue
      if ([0, 1].some((j) => X.every((r) => r[j] === 0))) continue
      const B = intMul(M, X)
      if (maxAbs(B) > bLimit || zeroCount(B) > 2) continue
      return buildMatrixEquation(seed, k, A, B, X, M)
    }
  }
}

function buildMatrixEquation(seed: number, k: number, A: IntMat, B: IntMat, X: IntMat, M: IntMat): Variant<MatrixEquationParams> {
  // 用有理数内核复核：det(A − kE) = ±1，且 (A − kE)X = B 的唯一解就是 X
  const QA = toQMatrix(A)
  const QM = matSub(QA, matScale(identity(3), q(k)))
  const d = det(QM)
  if (!(qEq(d, q(1)) || qEq(d, q(-1)))) throw new Error('内部错误：系数矩阵行列式不是 ±1')
  const QX = solveLeft(QM, toQMatrix(B))
  if (!QX || QX.some((r, i) => r.some((x, j) => !qEq(x, q(X[i][j]))))) throw new Error('内部错误：解出的 X 与预设不一致')
  const kText = k === 1 ? '+' : k === -1 ? '-' : k > 0 ? `+${k}` : String(k)
  const stem = `设$A=${toLatex(A)}$，$B=${toLatex(B)}$，且满足矩阵方程$AX=B${kText}X$，求矩阵$X$．`
  return {
    stem,
    answer: { type: 'matrix', rows: QX.map((r) => r.map(qs)) },
    params: {
      family: 'matrix_equation',
      seed,
      k,
      A,
      B,
      X,
      M,
      detM: Number(d.n),
      answerContent: `$X=${toLatexMatrix(QX)}$`,
    },
  }
}

/* ============================== 极大无关组 ============================== */

export interface MaxIndependentSetParams {
  family: 'max_independent_set'
  seed: number
  dim: number
  count: number
  rank: number
  /** vectors[i] 是 α_{i+1} */
  vectors: number[][]
  /** 极大无关组（主元列），下标从 1 开始 */
  basis: number[]
  /** 其余向量的表示式，系数都是小整数 */
  relations: { index: number; terms: { index: number; coeff: number }[] }[]
  /** 以向量为列的矩阵的行最简形 */
  rref: number[][]
  answerContent: string
}

const SET_SHAPES: readonly { dim: number; count: number; rank: number }[] = [
  { dim: 3, count: 5, rank: 3 }, // 2023–24、2024–25 真题的形状
  { dim: 3, count: 5, rank: 3 },
  { dim: 4, count: 4, rank: 2 }, // 2025–26 真题的形状
  { dim: 3, count: 4, rank: 2 },
  { dim: 3, count: 4, rank: 3 },
  { dim: 3, count: 5, rank: 2 },
  { dim: 4, count: 4, rank: 3 },
  { dim: 4, count: 5, rank: 3 },
]

export function variantMaxIndependentSet(seed: number): Variant<MaxIndependentSetParams> {
  const rng = createRng(`max_independent_set:${seed}`)
  const { dim, count, rank: r } = rng.pick(SET_SHAPES)
  // 主元列：α1、α2 必为主元（否则 α2 与 α1 平行，题目太水），其余随机
  const rest = rng.shuffle(Array.from({ length: count - 2 }, (_, i) => i + 2)).slice(0, r - 2)
  const pivots = [0, 1, ...rest].sort((a, b) => a - b)
  const nonPivots = Array.from({ length: count }, (_, i) => i).filter((i) => !pivots.includes(i))

  for (let attempt = 0; ; attempt++) {
    const strict = attempt < 3000
    // 依赖关系：非主元列 j 只能用它前面的主元表示，至少用到两个，系数 ±1（偶尔 ±2）
    const coeffs = new Map<number, number[]>()
    for (const j of nonPivots) {
      const before = pivots.filter((pc) => pc < j)
      let cs: number[]
      do {
        cs = before.map(() => (rng.chance(0.78) ? (rng.chance(0.82) ? 1 : 2) * (rng.chance(0.5) ? 1 : -1) : 0))
      } while (cs.filter((c) => c !== 0).length < Math.min(2, before.length))
      coeffs.set(j, [...cs, ...Array(r - before.length).fill(0)])
    }
    // 主元向量：小整数
    const basisVecs: IntMat = Array.from({ length: r }, () => Array.from({ length: dim }, () => biasedInt(rng, 3, 5, 0.7)))
    const vectors: IntMat = []
    for (let j = 0; j < count; j++) {
      const pi = pivots.indexOf(j)
      if (pi >= 0) vectors.push(basisVecs[pi].slice())
      else {
        const cs = coeffs.get(j)!
        vectors.push(Array.from({ length: dim }, (_, d) => cs.reduce((s, c, i) => s + c * basisVecs[i][d], 0)))
      }
    }
    if (maxAbs(vectors) > 9) continue
    if (vectors.some((v) => v.every((x) => x === 0))) continue
    if (strict && vectors.some((v) => v.filter((x) => x === 0).length > (dim === 3 ? 1 : 2))) continue
    if (hasParallelPair(vectors)) continue
    // 用有理数内核复核：主元列和行最简形系数与预设一致
    const cols = transpose(toQMatrix(vectors))
    const red = rref(cols)
    if (red.rank !== r || red.pivots.join() !== pivots.join()) continue
    const ok = nonPivots.every((j) => {
      const cs = coeffs.get(j)!
      return cs.every((c, i) => qEq(red.R[i][j], q(c)))
    })
    if (!ok) throw new Error('内部错误：行最简形系数与预设不一致')
    return buildMaxIndependentSet(seed, dim, count, r, vectors, pivots, nonPivots, coeffs, red.R)
  }
}

function hasParallelPair(vs: IntMat): boolean {
  for (let a = 0; a < vs.length; a++)
    for (let b = a + 1; b < vs.length; b++) {
      if (rank(toQMatrix([vs[a], vs[b]])) < 2) return true
    }
  return false
}

function buildMaxIndependentSet(
  seed: number,
  dim: number,
  count: number,
  r: number,
  vectors: IntMat,
  pivots: number[],
  nonPivots: number[],
  coeffs: Map<number, number[]>,
  R: Q[][],
): Variant<MaxIndependentSetParams> {
  const basis = pivots.map((p) => p + 1)
  const relations = nonPivots.map((j) => ({
    index: j + 1,
    terms: coeffs
      .get(j)!
      .map((c, i) => ({ index: pivots[i] + 1, coeff: c }))
      .filter((t) => t.coeff !== 0),
  }))
  const rel: LinearRelations = {
    basis,
    relations: relations.map((x) => ({ index: x.index, terms: x.terms.map((t) => ({ index: t.index, coeff: q(t.coeff) })) })),
  }
  const vecs = vectors.map((v, i) => `$\\alpha_${i + 1}=${toLatex(v.map((x) => [x]))}$`).join('，')
  const stem = `求向量组${vecs}的一个极大无关组，并用极大无关组表示其余向量．`
  const basisLatex = basis.map((i) => `\\alpha_${i}`).join(',')
  const relLatex = relations
    .map((x) => `$\\alpha_${x.index}=${x.terms.map((t, k) => `${signedCoef(t.coeff, k === 0)}\\alpha_${t.index}`).join('')}$`)
    .join('，')
  return {
    stem,
    // 任意正确的极大无关组都算对（不只是主元列那一组）
    answer: { type: 'independent_set', vectors: vectors.map((v) => v.map((x) => String(x))), value: formatLinearRelations(rel) },
    params: {
      family: 'max_independent_set',
      seed,
      dim,
      count,
      rank: r,
      vectors,
      basis,
      relations,
      rref: R.map((row) => row.map((x) => qToNumber(x))),
      answerContent: `极大无关组为 $${basisLatex}$，且 ${relLatex}`,
    },
  }
}

/* ============================== 代数余子式组合 ============================== */

export interface CofactorCombinationParams {
  family: 'cofactor_combination'
  seed: number
  D: number[][]
  /** 行号，从 1 开始（和题干 A_{ij} 一致） */
  rowNo: number
  /** 第 rowNo 行各代数余子式的系数 */
  coeffs: number[]
  /** 把第 rowNo 行换成 coeffs 后的行列式（答案就是它的值） */
  replaced: number[][]
  answer: number
  /** 原行列式 D 的值 */
  detD: number
  /** 常见错误：误把第 rowNo 列换成 coeffs 得到的值 */
  wrongColumnAnswer: number
  answerContent: string
}

function randomEntry(rng: Rng): number {
  const u = rng.next()
  if (u < 0.12) return 0
  if (u < 0.32) return rng.chance(0.5) ? 1 : -1
  if (u < 0.7) return nonzeroInt(rng, -5, 5)
  return nonzeroInt(rng, -9, 9)
}

export function variantCofactorCombination(seed: number): Variant<CofactorCombinationParams> {
  const rng = createRng(`cofactor_combination:${seed}`)
  const n = 4
  const row = rng.int(0, n - 1)
  for (let attempt = 0; ; attempt++) {
    const strict = attempt < 3000
    const limit = attempt < 1500 ? 300 : attempt < 3000 ? 600 : Infinity
    const D: IntMat = Array.from({ length: n }, () => Array.from({ length: n }, () => randomEntry(rng)))
    const zeroPos = rng.chance(0.8) ? rng.int(0, n - 1) : -1
    const coeffs = Array.from({ length: n }, (_, j) => (j === zeroPos ? 0 : rng.chance(0.7) ? nonzeroInt(rng, -4, 4) : nonzeroInt(rng, -9, 9)))
    const replaced = D.map((r, i) => (i === row ? coeffs.slice() : r.slice()))
    if (strict) {
      const z = zeroCount(replaced)
      const ones = replaced.flat().filter((x) => Math.abs(x) === 1).length
      if (z < 1 || z > 4 || ones < 3 || zeroCount(D) > 4) continue
    }
    const QD = toQMatrix(D)
    const ans = cofactorRowCombination(QD, row, coeffs.map((c) => q(c)))
    if (qIsZero(ans) || Math.abs(qToNumber(ans)) > limit) continue
    const wrong = cofactorRowCombination(transpose(QD), row, coeffs.map((c) => q(c)))
    if (strict && qEq(wrong, ans)) continue
    return buildCofactor(seed, D, row, coeffs, replaced, ans, wrong, det(QD))
  }
}

function buildCofactor(seed: number, D: IntMat, row: number, coeffs: number[], replaced: IntMat, ans: Q, wrong: Q, detD: Q): Variant<CofactorCombinationParams> {
  const rowNo = row + 1
  const expr = coeffs
    .map((c, j) => ({ c, j }))
    .filter((t) => t.c !== 0)
    .map((t, k) => `${signedCoef(t.c, k === 0)}A_{${rowNo}${t.j + 1}}`)
    .join('')
  const stem = `设$D=${toLatex(D, 'vmatrix')}$，$D$中元素$a_{ij}$的代数余子式为$A_{ij}$，求$${expr}$．`
  return {
    stem,
    answer: { type: 'scalar', value: qs(ans) },
    params: {
      family: 'cofactor_combination',
      seed,
      D,
      rowNo,
      coeffs,
      replaced,
      answer: qToNumber(ans),
      detD: qToNumber(detD),
      wrongColumnAnswer: qToNumber(wrong),
      answerContent: `$${expr}=${toLatex(replaced, 'vmatrix')}=${qs(ans)}$`,
    },
  }
}
