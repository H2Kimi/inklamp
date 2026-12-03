/**
 * 程序核对 AI 出的计算题（纯函数）：模型在 check 里写出题目里的矩阵和要算的量，代码自己算一遍，
 * 和模型给的答案对不上、或者题干里找不到这些矩阵，这道题就不收。
 * 核对过的题按程序算的答案判分（AnswerSpec），界面标「程序核对过」。
 *
 * 能算的量：det 行列式、rank 秩、inverse 逆矩阵、product 乘积 AB、solve 矩阵方程 AX = B（唯一解）、
 * nullspace 齐次方程组 Ax = 0 的基础解系、nullity 基础解系里有几个向量（n − 秩）、eigenvalues 全部特征值（都要是有理数）。
 */
import type { Q } from '../math/rational.ts'
import { qs, qToLatex } from '../math/rational.ts'
import { det, inverse, matEq, matMul, nullspace, rank, rationalEigenvalues, shape, solveLeft, toLatexMatrix, toQMatrix, toRationalMatrix } from '../math/matrix.ts'
import { extractLatexMatrices } from '../math/parse.ts'
import { verifyAnswer } from '../math/verify.ts'
import type { AnswerSpec } from '../types.ts'
import { matchBlank } from './grade.ts'

export const CHECK_KINDS = ['det', 'rank', 'inverse', 'product', 'solve', 'nullspace', 'nullity', 'eigenvalues'] as const
export type CheckKind = (typeof CHECK_KINDS)[number]

export interface CheckSpec {
  kind: CheckKind
  A: (string | number)[][]
  B?: (string | number)[][]
}

export interface CheckResult {
  /** 程序判分用的答案（eigenvalues 没有，用 blank 比对） */
  spec?: AnswerSpec
  /** 几个值的列表（特征值），填空比对用 */
  blank?: string
  /** 给人看的答案（Markdown + $LaTeX$） */
  content: string
}

const MAX_N = 6

function matrixOf(raw: unknown): Q[][] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_N) return null
  try {
    const M = toQMatrix(raw.map((r) => {
      if (!Array.isArray(r) || r.length === 0 || r.length > MAX_N) throw new Error('行不对')
      return r.map((x) => (typeof x === 'number' ? String(x) : String(x)))
    }))
    shape(M)
    return M
  } catch {
    return null
  }
}

/** 按 check 算答案；check 写得不对（矩阵不合法、不可逆、解不唯一、特征值不全是有理数）返回 null */
export function runCheck(spec: CheckSpec): CheckResult | null {
  const A = matrixOf(spec.A)
  if (!A) return null
  const [m, n] = shape(A)
  try {
    switch (spec.kind) {
      case 'det': {
        if (m !== n) return null
        const d = det(A)
        return { spec: { type: 'scalar', value: qs(d) }, content: `$${qToLatex(d)}$` }
      }
      case 'rank': {
        const r = rank(A)
        return { spec: { type: 'scalar', value: String(r) }, content: `$${r}$` }
      }
      case 'inverse': {
        if (m !== n) return null
        const inv = inverse(A)
        if (!inv) return null
        return { spec: { type: 'matrix', rows: toRationalMatrix(inv) }, content: `$${toLatexMatrix(inv)}$` }
      }
      case 'product': {
        const B = matrixOf(spec.B)
        if (!B || shape(B)[0] !== n) return null
        const P = matMul(A, B)
        return { spec: { type: 'matrix', rows: toRationalMatrix(P) }, content: `$${toLatexMatrix(P)}$` }
      }
      case 'solve': {
        const B = matrixOf(spec.B)
        if (!B || shape(B)[0] !== m) return null
        const X = solveLeft(A, B)
        if (!X) return null
        return { spec: { type: 'matrix', rows: toRationalMatrix(X) }, content: `$X=${toLatexMatrix(X)}$` }
      }
      case 'nullity': {
        const k = n - rank(A)
        return { spec: { type: 'scalar', value: String(k) }, content: `$${k}$` }
      }
      case 'nullspace': {
        const N = nullspace(A)
        if (N.length === 0) return null
        return {
          spec: { type: 'vector_set', vectors: toRationalMatrix(N) },
          content: N.map((v) => `$${toLatexMatrix(v.map((x) => [x]))}$`).join('，'),
        }
      }
      case 'eigenvalues': {
        if (m !== n) return null
        const ev = rationalEigenvalues(A)
        if (ev.length !== n) return null
        return { blank: ev.map(qs).join(', '), content: `$${ev.map(qToLatex).join(',\\ ')}$` }
      }
    }
  } catch {
    return null
  }
  return null
}

/** 模型给的答案和程序算的对不对得上 */
export function claimMatches(r: CheckResult, claimed: string): boolean {
  if (!claimed.trim()) return false
  if (r.spec) {
    try {
      return verifyAnswer(r.spec, claimed).ok
    } catch {
      return false
    }
  }
  return r.blank ? matchBlank([r.blank], claimed).ok : false
}

/** check 里的矩阵在题干里都写着（防止模型 check 写一套、题干写另一套） */
export function stemHasMatrices(stem: string, spec: CheckSpec): boolean {
  let inStem: Q[][][]
  try {
    inStem = extractLatexMatrices(stem).map((m) => m.rows)
  } catch {
    return false
  }
  const need = [matrixOf(spec.A), spec.kind === 'product' || spec.kind === 'solve' ? matrixOf(spec.B) : undefined].filter((x) => x !== undefined)
  return need.every((M) => !!M && inStem.some((S) => {
    try {
      return matEq(S, M)
    } catch {
      return false
    }
  }))
}

export function isCheckSpec(x: unknown): x is CheckSpec {
  if (!x || typeof x !== 'object') return false
  const o = x as Record<string, unknown>
  return typeof o.kind === 'string' && (CHECK_KINDS as readonly string[]).includes(o.kind) && Array.isArray(o.A)
}
