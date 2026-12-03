import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Q, q, qAdd, qMul, qPow, qs, ZERO } from './rational.ts'
import {
  charPoly,
  cofactor,
  cofactorRowCombination,
  det,
  identity,
  inverse,
  matEq,
  matMul,
  matScale,
  matSub,
  nullspace,
  polyEval,
  primitiveIntegerVector,
  rank,
  rationalEigenvalues,
  rref,
  solveLeft,
  toLatexMatrix,
  toPlainMatrix,
  toQMatrix,
  toRationalMatrix,
  transpose,
  zeros,
} from './matrix.ts'
import { extractLatexMatrices } from './parse.ts'
import { createRng } from './random.ts'
import { FIXTURE_SKIP, findStem, loadGoldPapers } from './test-fixtures.ts'

const M = (rows: (number | string)[][]): Q[][] => toQMatrix(rows)
const plain = (A: Q[][]): string => toPlainMatrix(A)
const vec = (v: Q[]): string => v.map(qs).join(',')

function randomIntMatrix(seed: number, m: number, n: number, lo = -5, hi = 5): Q[][] {
  const rng = createRng(`matrix-test:${seed}`)
  return Array.from({ length: m }, () => Array.from({ length: n }, () => q(rng.int(lo, hi))))
}

/** 用余子式展开（按定义）独立算行列式，和高斯消元互相验证 */
function detByExpansion(A: Q[][]): Q {
  const n = A.length
  if (n === 1) return A[0][0]
  let s = ZERO
  for (let j = 0; j < n; j++) {
    const minor = A.slice(1).map((r) => r.filter((_, k) => k !== j))
    s = qAdd(s, qMul(qMul(q(j % 2 === 0 ? 1 : -1), A[0][j]), detByExpansion(minor)))
  }
  return s
}

test('det：小例子与按定义展开一致', () => {
  assert.equal(qs(det(M([[1, 2], [3, 4]]))), '-2')
  assert.equal(qs(det(M([[0, 1], [1, 0]]))), '-1')
  assert.equal(qs(det(M([[2, 0, 0], [0, 3, 0], [0, 0, '1/6']]))), '1')
  assert.equal(qs(det(M([[1, 2], [2, 4]]))), '0')
  assert.equal(qs(det([])), '1')
  assert.throws(() => det(M([[1, 2, 3], [4, 5, 6]])))
  for (let s = 0; s < 30; s++) {
    const A = randomIntMatrix(s, 4, 4, -9, 9)
    assert.equal(qs(det(A)), qs(detByExpansion(A)))
  }
})

test('det(AB) = det(A)det(B)，逆矩阵乘回单位阵', () => {
  for (let s = 0; s < 30; s++) {
    const A = randomIntMatrix(s, 3, 3)
    const B = randomIntMatrix(s + 1000, 3, 3)
    assert.equal(qs(det(matMul(A, B))), qs(qMul(det(A), det(B))))
    const inv = inverse(A)
    if (qs(det(A)) === '0') assert.equal(inv, null)
    else {
      assert.ok(inv)
      assert.ok(matEq(matMul(A, inv), identity(3)))
      assert.ok(matEq(matMul(inv, A), identity(3)))
    }
  }
  assert.equal(plain(inverse(M([[2, 1], [1, 1]]))!), '1,-1;-1,2')
  assert.equal(plain(inverse(M([[2, 0], [0, 4]]))!), '1/2,0;0,1/4')
  assert.equal(inverse(M([[1, 2], [2, 4]])), null)
})

test('rref：主元、秩、幂等', () => {
  const r = rref(M([[1, 2, 1], [2, 4, 0], [3, 6, 1]]))
  assert.deepEqual(r.pivots, [0, 2])
  assert.equal(r.rank, 2)
  assert.equal(plain(r.R), '1,2,0;0,0,1;0,0,0')
  assert.equal(rank(zeros(2, 3)), 0)
  for (let s = 0; s < 20; s++) {
    const A = randomIntMatrix(s, 3, 5, -3, 3)
    const { R } = rref(A)
    assert.ok(matEq(rref(R).R, R))
    assert.equal(rank(A), rank(transpose(A)))
  }
})

test('solveLeft：唯一解 / 无解 / 无穷多解', () => {
  const A = M([[2, 1], [1, 1]])
  const B = M([[3, 1], [2, 0]])
  const X = solveLeft(A, B)!
  assert.ok(matEq(matMul(A, X), B))
  // 超定但相容
  const A2 = M([[1, 0], [0, 1], [1, 1]])
  assert.equal(plain(solveLeft(A2, M([[1], [2], [3]]))!), '1;2')
  assert.equal(solveLeft(A2, M([[1], [2], [4]])), null)
  // 奇异
  assert.equal(solveLeft(M([[1, 2], [2, 4]]), M([[1], [2]])), null)
  assert.throws(() => solveLeft(A, M([[1]])))
})

test('cofactorRowCombination：等于逐个代数余子式之和', () => {
  for (let s = 0; s < 20; s++) {
    const D = randomIntMatrix(s, 4, 4, -9, 9)
    const rng = createRng(`coef:${s}`)
    const row = rng.int(0, 3)
    const ks = Array.from({ length: 4 }, () => q(rng.int(-5, 5)))
    let sum = ZERO
    for (let j = 0; j < 4; j++) {
      const minor = D.filter((_, i) => i !== row).map((r) => r.filter((_, c) => c !== j))
      const Aij = qMul(q((row + j) % 2 === 0 ? 1 : -1), detByExpansion(minor))
      assert.equal(qs(cofactor(D, row, j)), qs(Aij))
      sum = qAdd(sum, qMul(ks[j], Aij))
    }
    assert.equal(qs(cofactorRowCombination(D, row, ks)), qs(sum))
  }
  assert.throws(() => cofactorRowCombination(identity(3), 3, [q(1), q(1), q(1)]))
  assert.throws(() => cofactorRowCombination(identity(3), 0, [q(1)]))
})

test('nullspace：基础解系满足 AX=0，个数 = n − 秩', () => {
  const A = M([[1, 1, 1, 1], [1, 2, 3, 4]])
  const N = nullspace(A)
  assert.equal(N.length, 2)
  assert.deepEqual(N.map(vec), ['1,-2,1,0', '2,-3,0,1'])
  for (let s = 0; s < 20; s++) {
    const B = randomIntMatrix(s, 2 + (s % 3), 5, -3, 3)
    const ns = nullspace(B)
    assert.equal(ns.length, 5 - rank(B))
    for (const v of ns) assert.ok(matEq(matMul(B, v.map((x) => [x])), zeros(B.length, 1)))
  }
  assert.deepEqual(nullspace(identity(3)), [])
  assert.equal(vec(primitiveIntegerVector([q('-1/2'), q('1/3'), q(0)])), '3,-2,0')
})

test('charPoly：系数从高次到常数项，满足 Cayley–Hamilton', () => {
  assert.deepEqual(charPoly(M([[2, 1], [1, 2]])).map(qs), ['1', '-4', '3'])
  for (let s = 0; s < 10; s++) {
    const A = randomIntMatrix(s, 3, 3)
    const c = charPoly(A)
    assert.equal(qs(c[3]), qs(qMul(q(-1), det(A)))) // 常数项 = (−1)^n det A
    // p(A) = 0
    let P = zeros(3, 3)
    let Ak = identity(3)
    for (let k = c.length - 1; k >= 0; k--) {
      P = matSub(P, matScale(Ak, qMul(q(-1), c[k])))
      Ak = matMul(Ak, A)
    }
    assert.ok(matEq(P, zeros(3, 3)))
  }
  assert.equal(qs(polyEval([q(1), q(-4), q(3)], q(3))), '0')
})

test('rationalEigenvalues：按重数列出、从小到大', () => {
  // 2025–26 卷四.1：a = −1 时的二次型矩阵，特征值 −2, −2, 7
  assert.deepEqual(rationalEigenvalues(M([[-1, 2, 2], [2, 2, 4], [2, 4, 2]])).map(qs), ['-2', '-2', '7'])
  // 2024–25 卷四.1：a = 3 时的二次型矩阵，特征值 1, 2, 5
  assert.deepEqual(rationalEigenvalues(M([[2, 0, 0], [0, 3, 2], [0, 2, 3]])).map(qs), ['1', '2', '5'])
  // 2023–24 卷三.6：特征值 −4, 5, 5
  assert.deepEqual(rationalEigenvalues(M([[1, -2, -4], [-2, 4, -2], [-4, -2, 1]])).map(qs), ['-4', '5', '5'])
  // 零特征值、有理非整数特征值、无理特征值
  assert.deepEqual(rationalEigenvalues(M([[0, 0], [0, 3]])).map(qs), ['0', '3'])
  assert.deepEqual(rationalEigenvalues(M([['1/2', 0], [0, '-1/3']])).map(qs), ['-1/3', '1/2'])
  assert.deepEqual(rationalEigenvalues(M([[0, 2], [1, 0]])).map(qs), []) // ±√2
  assert.deepEqual(rationalEigenvalues(M([[1, 1, 0], [0, 1, 0], [0, 0, 2]])).map(qs), ['1', '1', '2'])
})

test('toLatexMatrix / toRationalMatrix', () => {
  const A = M([[1, -2], ['1/2', '-3/4']])
  assert.equal(toLatexMatrix(A), '\\begin{pmatrix}1&-2\\\\\\frac{1}{2}&-\\frac{3}{4}\\end{pmatrix}')
  assert.equal(toLatexMatrix(A, 'vmatrix').startsWith('\\begin{vmatrix}'), true)
  assert.deepEqual(toRationalMatrix(A), [['1', '-2'], ['1/2', '-3/4']])
  assert.equal(qs(qPow(q(2), 3)), '8')
})

/* ============================== 真题已知答案（ARCH.md） ============================== */

const gold = loadGoldPapers()
const skip = gold ? false : FIXTURE_SKIP

/** 解析 "4A_{31}-A_{32}+2A_{33}" → 行号（从 0 开始）与系数 */
function parseCofactorExpr(stem: string): { row: number; coeffs: Q[] } {
  const expr = /求\$([^$]*)\$/.exec(stem)![1]
  const coeffs = [ZERO, ZERO, ZERO, ZERO]
  let row = -1
  for (const m of expr.matchAll(/([+-]?)(\d*)A_\{(\d)(\d)\}/g)) {
    const c = q((m[1] === '-' ? -1 : 1) * (m[2] ? Number(m[2]) : 1))
    row = Number(m[3]) - 1
    coeffs[Number(m[4]) - 1] = c
  }
  return { row, coeffs }
}

test('2024–25 卷：D = −282，组合 = 33，误换第 3 列得 123', { skip }, () => {
  const stem = findStem(gold!, '2024-2025-1B', /代数余子式/)
  const D = extractLatexMatrices(stem)[0].rows
  assert.equal(qs(det(D)), '-282')
  const { row, coeffs } = parseCofactorExpr(stem)
  assert.equal(row, 2)
  assert.deepEqual(coeffs.map(qs), ['4', '-1', '2', '0'])
  assert.equal(qs(cofactorRowCombination(D, row, coeffs)), '33')
  // 常见错误：把第 3 列换成 (4,−1,2,0)
  assert.equal(qs(cofactorRowCombination(transpose(D), row, coeffs)), '123')
})

test('三套卷矩阵方程的 X', { skip }, () => {
  const expected: Record<string, string> = {
    '2023-2024-1A': '1,7;0,11;1,-8',
    '2024-2025-1B': '23,13;40,23;13,8',
    '2025-2026-1B': '0,-1;1,8;0,-3',
  }
  for (const [id, want] of Object.entries(expected)) {
    const stem = findStem(gold!, id, /矩阵方程/)
    const [A, B] = extractLatexMatrices(stem).map((x) => x.rows)
    const km = /AX=B([+-])(\d*)X/.exec(stem)!
    const k = q((km[1] === '-' ? -1 : 1) * (km[2] ? Number(km[2]) : 1))
    const coef = matSub(A, matScale(identity(3), k))
    const d = qs(det(coef))
    assert.ok(d === '1' || d === '-1', `${id} 的 A−kE 行列式应为 ±1，实际 ${d}`)
    const X = solveLeft(coef, B)
    assert.ok(X, id)
    assert.equal(plain(X), want, id)
    // 回代原方程 AX = B + kX
    assert.ok(matEq(matMul(A, X), matSub(B, matScale(X, qMul(q(-1), k)))))
  }
})

test('2024–25 卷极大无关组：α1,α2,α4；α3=−α1−α2，α5=α1+α2+α4', { skip }, () => {
  const stem = findStem(gold!, '2024-2025-1B', /极大无关组/)
  const vs = extractLatexMatrices(stem).map((x) => x.rows.map((r) => r[0]))
  assert.equal(vs.length, 5)
  const { R, pivots, rank: r } = rref(transpose(vs))
  assert.deepEqual(pivots, [0, 1, 3])
  assert.equal(r, 3)
  assert.deepEqual(R.map((row) => row[2]).map(qs), ['-1', '-1', '0']) // α3 = −α1 − α2
  assert.deepEqual(R.map((row) => row[4]).map(qs), ['1', '1', '1']) // α5 = α1 + α2 + α4
})
