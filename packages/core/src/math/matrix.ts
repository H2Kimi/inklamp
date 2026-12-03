/**
 * 有理数线性代数：行列式、行最简形、逆矩阵、解矩阵方程、代数余子式组合、
 * 零空间（基础解系）、特征多项式、有理特征值、LaTeX 输出。
 * 所有函数都不修改传入的矩阵。下标一律从 0 开始。
 */
import type { Rational } from '../types.ts'
import {
  type Q,
  ONE,
  ZERO,
  frac,
  gcd,
  lcm,
  q,
  qAdd,
  qCmp,
  qDiv,
  qEq,
  qIsZero,
  qMul,
  qNeg,
  qSub,
  qToLatex,
  qs,
} from './rational.ts'

/* ============================== 基本工具 ============================== */

/** 检查是矩形矩阵，返回 [行数, 列数] */
export function shape(M: readonly (readonly Q[])[]): [number, number] {
  const m = M.length
  const n = m === 0 ? 0 : M[0].length
  for (let i = 0; i < m; i++) {
    if (!Array.isArray(M[i]) || M[i].length !== n) throw new RangeError(`矩阵不是矩形：第 ${i + 1} 行有 ${M[i]?.length ?? 0} 个元素，第 1 行有 ${n} 个`)
  }
  return [m, n]
}

function assertSquare(M: readonly (readonly Q[])[], what: string): number {
  const [m, n] = shape(M)
  if (m !== n) throw new RangeError(`${what}需要方阵，传入的是 ${m}×${n}`)
  return n
}

function copy(M: readonly (readonly Q[])[]): Q[][] {
  return M.map((r) => r.slice())
}

/** 任意数值矩阵（number / bigint / Rational 字符串 / Q）→ Q 矩阵 */
export function toQMatrix(M: readonly (readonly (Rational | number | bigint | Q)[])[]): Q[][] {
  return M.map((r) => r.map((x) => q(x)))
}

/** Q 矩阵 → Rational 字符串矩阵（可直接放进 AnswerSpec / JSON） */
export function toRationalMatrix(M: readonly (readonly Q[])[]): Rational[][] {
  return M.map((r) => r.map(qs))
}

/** Q 矩阵 → number 矩阵（要求全是整数且在安全范围内，否则抛错） */
export function toIntMatrix(M: readonly (readonly Q[])[]): number[][] {
  return M.map((r) =>
    r.map((x) => {
      if (x.d !== 1n) throw new RangeError(`不是整数：${qs(x)}`)
      const v = Number(x.n)
      if (!Number.isSafeInteger(v)) throw new RangeError(`整数超出安全范围：${x.n}`)
      return v
    }),
  )
}

export function zeros(m: number, n: number): Q[][] {
  return Array.from({ length: m }, () => Array.from({ length: n }, () => ZERO))
}

export function identity(n: number): Q[][] {
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? ONE : ZERO)))
}

export function transpose(M: readonly (readonly Q[])[]): Q[][] {
  const [m, n] = shape(M)
  return Array.from({ length: n }, (_, j) => Array.from({ length: m }, (_, i) => M[i][j]))
}

export function matAdd(A: readonly (readonly Q[])[], B: readonly (readonly Q[])[]): Q[][] {
  const [m, n] = shape(A)
  const [p, r] = shape(B)
  if (m !== p || n !== r) throw new RangeError(`矩阵加法维数不符：${m}×${n} 与 ${p}×${r}`)
  return A.map((row, i) => row.map((x, j) => qAdd(x, B[i][j])))
}

export function matSub(A: readonly (readonly Q[])[], B: readonly (readonly Q[])[]): Q[][] {
  const [m, n] = shape(A)
  const [p, r] = shape(B)
  if (m !== p || n !== r) throw new RangeError(`矩阵减法维数不符：${m}×${n} 与 ${p}×${r}`)
  return A.map((row, i) => row.map((x, j) => qSub(x, B[i][j])))
}

export function matScale(A: readonly (readonly Q[])[], k: Q): Q[][] {
  return A.map((row) => row.map((x) => qMul(x, k)))
}

export function matMul(A: readonly (readonly Q[])[], B: readonly (readonly Q[])[]): Q[][] {
  const [m, n] = shape(A)
  const [p, r] = shape(B)
  if (n !== p) throw new RangeError(`矩阵乘法维数不符：${m}×${n} 乘 ${p}×${r}`)
  const C = zeros(m, r)
  for (let i = 0; i < m; i++) {
    for (let k = 0; k < n; k++) {
      const a = A[i][k]
      if (qIsZero(a)) continue
      for (let j = 0; j < r; j++) C[i][j] = qAdd(C[i][j], qMul(a, B[k][j]))
    }
  }
  return C
}

export function matEq(A: readonly (readonly Q[])[], B: readonly (readonly Q[])[]): boolean {
  if (A.length !== B.length) return false
  for (let i = 0; i < A.length; i++) {
    if (A[i].length !== B[i].length) return false
    for (let j = 0; j < A[i].length; j++) if (!qEq(A[i][j], B[i][j])) return false
  }
  return true
}

/** 迹 */
export function trace(M: readonly (readonly Q[])[]): Q {
  const n = assertSquare(M, '求迹')
  let t = ZERO
  for (let i = 0; i < n; i++) t = qAdd(t, M[i][i])
  return t
}

/* ============================== 消元相关 ============================== */

/** 行列式（高斯消元，有理数精确计算） */
export function det(M: readonly (readonly Q[])[]): Q {
  const n = assertSquare(M, '行列式')
  const A = copy(M)
  let result = ONE
  for (let c = 0; c < n; c++) {
    let p = c
    while (p < n && qIsZero(A[p][c])) p++
    if (p === n) return ZERO
    if (p !== c) {
      const t = A[p]
      A[p] = A[c]
      A[c] = t
      result = qNeg(result)
    }
    const piv = A[c][c]
    result = qMul(result, piv)
    for (let r = c + 1; r < n; r++) {
      if (qIsZero(A[r][c])) continue
      const f = qDiv(A[r][c], piv)
      for (let j = c; j < n; j++) A[r][j] = qSub(A[r][j], qMul(f, A[c][j]))
    }
  }
  return result
}

/**
 * 行最简形。pivots 是主元所在列（从 0 开始），rank = 主元个数。
 * maxCol：只在前 maxCol 列找主元（用于增广矩阵），默认全部列。
 */
export function rref(M: readonly (readonly Q[])[], maxCol?: number): { R: Q[][]; pivots: number[]; rank: number } {
  const [m, n] = shape(M)
  const R = copy(M)
  const pivots: number[] = []
  const lim = Math.min(maxCol ?? n, n)
  let row = 0
  for (let c = 0; c < lim && row < m; c++) {
    let p = row
    while (p < m && qIsZero(R[p][c])) p++
    if (p === m) continue
    if (p !== row) {
      const t = R[p]
      R[p] = R[row]
      R[row] = t
    }
    const piv = R[row][c]
    if (!qEq(piv, ONE)) for (let j = c; j < n; j++) R[row][j] = qDiv(R[row][j], piv)
    for (let r = 0; r < m; r++) {
      if (r === row || qIsZero(R[r][c])) continue
      const f = R[r][c]
      for (let j = c; j < n; j++) R[r][j] = qSub(R[r][j], qMul(f, R[row][j]))
    }
    pivots.push(c)
    row++
  }
  return { R, pivots, rank: pivots.length }
}

export function rank(M: readonly (readonly Q[])[]): number {
  return rref(M).rank
}

/** 逆矩阵；不可逆返回 null */
export function inverse(M: readonly (readonly Q[])[]): Q[][] | null {
  const n = assertSquare(M, '求逆')
  const I = identity(n)
  const aug = M.map((r, i) => [...r, ...I[i]])
  const { R, rank: r } = rref(aug, n)
  if (r < n) return null
  return R.map((row) => row.slice(n))
}

/**
 * 解矩阵方程 AX = B（A 为 m×n，B 为 m×p）。
 * 只在解唯一时返回 X（n×p）；无解或有无穷多解返回 null。
 */
export function solveLeft(A: readonly (readonly Q[])[], B: readonly (readonly Q[])[]): Q[][] | null {
  const [m, n] = shape(A)
  const [mb, p] = shape(B)
  if (m !== mb) throw new RangeError(`AX = B 维数不符：A 有 ${m} 行，B 有 ${mb} 行`)
  const aug = A.map((r, i) => [...r, ...B[i]])
  const { R, rank: r } = rref(aug, n)
  if (r < n) return null // 系数矩阵列不满秩：解不唯一（或无解）
  // 主元恰为前 n 列；剩下的行左边全为 0，右边也必须全为 0，否则无解
  for (let i = n; i < m; i++) if (R[i].some((x, j) => j >= n && !qIsZero(x))) return null
  return R.slice(0, n).map((row) => row.slice(n, n + p))
}

/**
 * 代数余子式的组合 Σ_j k_j·A_{row,j}，等于把第 row 行换成 coeffs 后的行列式。
 * row 从 0 开始（题目里的 A_{3j} 对应 row = 2）。
 */
export function cofactorRowCombination(D: readonly (readonly Q[])[], row: number, coeffs: readonly Q[]): Q {
  const n = assertSquare(D, '代数余子式组合')
  if (!Number.isInteger(row) || row < 0 || row >= n) throw new RangeError(`行号越界：${row}（从 0 开始，共 ${n} 行）`)
  if (coeffs.length !== n) throw new RangeError(`系数个数应为 ${n}，传入 ${coeffs.length}`)
  const M = copy(D)
  M[row] = coeffs.slice()
  return det(M)
}

/** 单个代数余子式 A_{ij}（从 0 开始） */
export function cofactor(D: readonly (readonly Q[])[], i: number, j: number): Q {
  const n = assertSquare(D, '代数余子式')
  const coeffs = Array.from({ length: n }, (_, k) => (k === j ? ONE : ZERO))
  return cofactorRowCombination(D, i, coeffs)
}

/**
 * 齐次方程 AX = 0 的基础解系（零空间的一组基）。
 * 每个自由变量依次取 1、其余自由变量取 0（教材写法）；只有零解时返回 []。
 */
export function nullspace(A: readonly (readonly Q[])[]): Q[][] {
  const [, n] = shape(A)
  const { R, pivots } = rref(A)
  const isPivot = new Set(pivots)
  const basis: Q[][] = []
  for (let f = 0; f < n; f++) {
    if (isPivot.has(f)) continue
    const v = Array.from({ length: n }, () => ZERO)
    v[f] = ONE
    pivots.forEach((pc, i) => {
      v[pc] = qNeg(R[i][f])
    })
    basis.push(v)
  }
  return basis
}

/** 把一个有理向量放大成互素整数向量（首个非零元为正），方便和手算答案对照 */
export function primitiveIntegerVector(v: readonly Q[]): Q[] {
  let L = 1n
  for (const x of v) L = lcm(L, x.d)
  let ints = v.map((x) => x.n * (L / x.d))
  let g = 0n
  for (const x of ints) g = gcd(g, x)
  if (g === 0n) return v.map(() => ZERO)
  ints = ints.map((x) => x / g)
  const first = ints.find((x) => x !== 0n)!
  if (first < 0n) ints = ints.map((x) => -x)
  return ints.map((x) => ({ n: x, d: 1n }))
}

/* ============================== 特征值 ============================== */

/**
 * 特征多项式 det(λE − M) 的系数，从最高次到常数项，首项为 1。
 * 例：[[2,1],[1,2]] → [1, −4, 3]，即 λ² − 4λ + 3。
 * 用 Faddeev–LeVerrier 递推，全程有理数精确计算。
 */
export function charPoly(M: readonly (readonly Q[])[]): Q[] {
  const n = assertSquare(M, '特征多项式')
  const c: Q[] = [ONE]
  let Mk = zeros(n, n)
  for (let k = 1; k <= n; k++) {
    // M_k = A·M_{k−1} + c_{k−1}·E
    const AM = matMul(M, Mk)
    for (let i = 0; i < n; i++) AM[i][i] = qAdd(AM[i][i], c[k - 1])
    Mk = AM
    // c_k = −tr(A·M_k) / k
    c.push(qNeg(qDiv(trace(matMul(M, Mk)), q(k))))
  }
  return c
}

/** 多项式求值（系数从最高次到常数项） */
export function polyEval(coeffs: readonly Q[], x: Q): Q {
  let v = ZERO
  for (const c of coeffs) v = qAdd(qMul(v, x), c)
  return v
}

/** 除以 (λ − r)，返回商（假定能整除） */
function synthDiv(coeffs: readonly Q[], r: Q): Q[] {
  const out: Q[] = []
  let acc = ZERO
  for (let i = 0; i < coeffs.length - 1; i++) {
    acc = qAdd(qMul(acc, r), coeffs[i])
    out.push(acc)
  }
  return out
}

/** |N| 的全部正因子（试除，N ≤ 10^14 足够课程里的矩阵用） */
function divisors(N: bigint): bigint[] {
  N = N < 0n ? -N : N
  if (N === 0n) return []
  if (N > 10n ** 14n) throw new RangeError('特征多项式常数项太大，无法用有理根定理枚举')
  const small: bigint[] = []
  const large: bigint[] = []
  for (let d = 1n; d * d <= N; d++) {
    if (N % d === 0n) {
      small.push(d)
      if (d * d !== N) large.push(N / d)
    }
  }
  return [...small, ...large.reverse()]
}

/**
 * 有理特征值（有理根定理），按代数重数重复列出，从小到大排序。
 * 例：[[−1,2,2],[2,2,4],[2,4,2]] → [−2, −2, 7]。无理或复特征值不会出现在结果里。
 */
export function rationalEigenvalues(M: readonly (readonly Q[])[]): Q[] {
  let poly = charPoly(M)
  const roots: Q[] = []
  // 先拿掉零根
  while (poly.length > 1 && qIsZero(poly[poly.length - 1])) {
    roots.push(ZERO)
    poly = poly.slice(0, -1)
  }
  if (poly.length > 1) {
    // 化成整系数
    let L = 1n
    for (const c of poly) L = lcm(L, c.d)
    const ints = poly.map((c) => c.n * (L / c.d))
    const a0 = ints[ints.length - 1]
    const an = ints[0]
    const cands = new Map<string, Q>()
    const ps = divisors(a0)
    const qsDiv = divisors(an)
    for (const p of ps) {
      for (const d of qsDiv) {
        for (const s of [1n, -1n]) {
          const r = frac(s * p, d)
          cands.set(qs(r), r)
        }
      }
    }
    const sorted = [...cands.values()].sort(qCmp)
    for (const r of sorted) {
      while (poly.length > 1 && qIsZero(polyEval(poly, r))) {
        roots.push(r)
        poly = synthDiv(poly, r)
      }
      if (poly.length <= 1) break
    }
  }
  return roots.sort(qCmp)
}

/* ============================== 输出 ============================== */

/** 矩阵 → LaTeX，例：\begin{pmatrix}1&-2\\0&\frac{1}{2}\end{pmatrix} */
export function toLatexMatrix(M: readonly (readonly Q[])[], env: 'pmatrix' | 'vmatrix' | 'bmatrix' = 'pmatrix'): string {
  shape(M)
  const body = M.map((r) => r.map(qToLatex).join('&')).join('\\\\')
  return `\\begin{${env}}${body}\\end{${env}}`
}

/** 矩阵 → 紧凑文本 "1,0;0,0;2,1"（和 parseMatrixInput 的输入格式互逆） */
export function toPlainMatrix(M: readonly (readonly Q[])[]): string {
  return M.map((r) => r.map(qs).join(',')).join(';')
}
