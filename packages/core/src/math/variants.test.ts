import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Q, ZERO, q, qAdd, qMul, qs } from './rational.ts'
import { det, identity, matEq, matMul, matScale, matSub, rref, solveLeft, toPlainMatrix, toQMatrix, transpose } from './matrix.ts'
import { extractLatexMatrices } from './parse.ts'
import { verifyAnswer, verifyIndependentSet } from './verify.ts'
import { createRng } from './random.ts'
import { variantCofactorCombination, variantMatrixEquation, variantMaxIndependentSet } from './variants.ts'

const SEEDS = Array.from({ length: 200 }, (_, i) => i)
const isInt = (x: number): boolean => Number.isSafeInteger(x)
const maxAbs = (M: number[][]): number => Math.max(...M.flat().map(Math.abs))

test('createRng：同一 seed 同一串数，不同 seed 不同', () => {
  const a = createRng(42)
  const b = createRng(42)
  const xs = Array.from({ length: 20 }, () => a.next())
  assert.deepEqual(
    xs,
    Array.from({ length: 20 }, () => b.next()),
  )
  assert.ok(xs.every((x) => x >= 0 && x < 1))
  const c = createRng(43)
  assert.notDeepEqual(
    xs,
    Array.from({ length: 20 }, () => c.next()),
  )
  const r = createRng('int')
  for (let i = 0; i < 500; i++) {
    const v = r.int(-3, 3)
    assert.ok(Number.isInteger(v) && v >= -3 && v <= 3)
  }
  assert.throws(() => createRng(Number.NaN))
})

test('variantMatrixEquation：200 个 seed 约束全部成立', () => {
  const stems = new Set<string>()
  for (const seed of SEEDS) {
    const v = variantMatrixEquation(seed)
    assert.deepEqual(variantMatrixEquation(seed), v, `seed ${seed} 不可复现`)
    const { k, A, B, X } = v.params
    assert.ok([1, -1, 2, -2, 3, -3].includes(k), `seed ${seed} k=${k}`)
    // 题干格式与真题一致，且能从题干读回 A、B、k
    assert.match(v.stem, /^设\$A=\\begin\{pmatrix\}.+\\end\{pmatrix\}\$，\$B=\\begin\{pmatrix\}.+\\end\{pmatrix\}\$，且满足矩阵方程\$AX=B[+-]\d?X\$，求矩阵\$X\$．$/)
    const [QA, QB] = extractLatexMatrices(v.stem).map((x) => x.rows)
    assert.equal(toPlainMatrix(QA), toPlainMatrix(toQMatrix(A)))
    assert.equal(toPlainMatrix(QB), toPlainMatrix(toQMatrix(B)))
    const km = /AX=B([+-])(\d?)X/.exec(v.stem)!
    assert.equal((km[1] === '-' ? -1 : 1) * (km[2] ? Number(km[2]) : 1), k)
    // A − kE 的行列式为 ±1
    const coef = matSub(QA, matScale(identity(3), q(k)))
    const d = qs(det(coef))
    assert.ok(d === '1' || d === '-1', `seed ${seed} det(A−kE)=${d}`)
    assert.equal(v.params.detM, Number(d))
    assert.equal(toPlainMatrix(coef), toPlainMatrix(toQMatrix(v.params.M)))
    // X 是元素绝对值不超过 9 的整数矩阵，且是方程的唯一解
    assert.equal(X.length, 3)
    assert.ok(X.every((r) => r.length === 2 && r.every(isInt)))
    assert.ok(maxAbs(X) <= 9, `seed ${seed} X 超出范围`)
    const QX = solveLeft(coef, QB)!
    assert.equal(toPlainMatrix(QX), toPlainMatrix(toQMatrix(X)))
    assert.ok(matEq(matMul(QA, QX), matSub(QB, matScale(QX, q(-k))))) // AX = B + kX
    // 系数和右端不过大
    assert.ok(maxAbs(A) <= 9 && maxAbs(B) <= 20, `seed ${seed} 数字过大`)
    // 答案可被核算
    assert.equal(v.answer.type, 'matrix')
    assert.ok(verifyAnswer(v.answer, toPlainMatrix(QX)).ok)
    assert.ok(verifyAnswer(v.answer, v.params.answerContent).ok)
    stems.add(v.stem)
  }
  assert.ok(stems.size >= 195, `不同题目只有 ${stems.size} 道`)
})

test('variantMaxIndependentSet：200 个 seed 约束全部成立', () => {
  const stems = new Set<string>()
  const shapes = new Set<string>()
  for (const seed of SEEDS) {
    const v = variantMaxIndependentSet(seed)
    assert.deepEqual(variantMaxIndependentSet(seed), v, `seed ${seed} 不可复现`)
    const { dim, count, rank, vectors, basis, relations } = v.params
    shapes.add(`${dim}/${count}/${rank}`)
    assert.ok(dim === 3 || dim === 4)
    assert.ok(count === 4 || count === 5)
    assert.ok(rank >= 2 && rank < count && rank <= dim)
    assert.equal(vectors.length, count)
    assert.ok(vectors.every((x) => x.length === dim && x.every(isInt) && x.some((y) => y !== 0)))
    assert.ok(maxAbs(vectors) <= 9)
    // 题干格式与真题一致，能读回向量
    assert.match(v.stem, /^求向量组\$\\alpha_1=\\begin\{pmatrix\}.+的一个极大无关组，并用极大无关组表示其余向量．$/)
    const parsed = extractLatexMatrices(v.stem).map((x) => x.rows.map((r) => r[0]))
    assert.equal(parsed.length, count)
    assert.deepEqual(
      parsed.map((x) => x.map(qs).join(',')),
      vectors.map((x) => x.join(',')),
    )
    // 行最简形：主元列 = 极大无关组，系数是小整数
    const red = rref(transpose(parsed))
    assert.deepEqual(
      red.pivots.map((p) => p + 1),
      basis,
    )
    assert.equal(red.rank, rank)
    assert.ok(
      red.R.flat().every((x) => x.d === 1n && x.n >= -2n && x.n <= 2n),
      `seed ${seed} 行最简形系数不是小整数`,
    )
    assert.deepEqual(red.R.map((r) => r.map((x) => Number(x.n))), v.params.rref)
    // 表示式成立，且每个都至少用到两个向量
    for (const rel of relations) {
      assert.ok(rel.terms.length >= 2)
      const sum: number[] = Array.from({ length: dim }, (_, d) => rel.terms.reduce((acc: number, t) => acc + t.coeff * vectors[t.index - 1][d], 0))
      assert.deepEqual(sum, vectors[rel.index - 1])
    }
    // 没有两个向量成比例
    for (let a = 0; a < count; a++)
      for (let b = a + 1; b < count; b++) assert.equal(rref(transpose([parsed[a], parsed[b]])).rank, 2, `seed ${seed} α${a + 1}∥α${b + 1}`)
    // 答案可被核算
    assert.equal(v.answer.type, 'independent_set')
    assert.ok(verifyAnswer(v.answer, v.answer.type === 'independent_set' ? v.answer.value ?? '' : '').ok)
    assert.ok(verifyAnswer(v.answer, v.params.answerContent).ok, v.params.answerContent)
    assert.ok(verifyIndependentSet(parsed, v.params.answerContent).ok)
    stems.add(v.stem)
  }
  assert.ok(stems.size >= 195, `不同题目只有 ${stems.size} 道`)
  assert.ok(shapes.has('3/5/3') && shapes.has('4/4/2'), '应覆盖真题的两种形状')
})

/** 按定义（余子式）独立计算 Σ k_j A_{row,j} */
function cofactorSumByMinors(D: Q[][], row: number, ks: Q[]): Q {
  let s = ZERO
  for (let j = 0; j < D.length; j++) {
    const minor = D.filter((_, i) => i !== row).map((r) => r.filter((_, c) => c !== j))
    s = qAdd(s, qMul(qMul(ks[j], q((row + j) % 2 === 0 ? 1 : -1)), det(minor)))
  }
  return s
}

test('variantCofactorCombination：200 个 seed 约束全部成立', () => {
  const stems = new Set<string>()
  for (const seed of SEEDS) {
    const v = variantCofactorCombination(seed)
    assert.deepEqual(variantCofactorCombination(seed), v, `seed ${seed} 不可复现`)
    const { D, rowNo, coeffs, answer } = v.params
    assert.equal(D.length, 4)
    assert.ok(D.every((r) => r.length === 4 && r.every(isInt)))
    assert.ok(maxAbs(D) <= 9)
    assert.ok(rowNo >= 1 && rowNo <= 4)
    assert.equal(coeffs.length, 4)
    assert.ok(coeffs.some((c) => c !== 0) && coeffs.every((c) => isInt(c) && Math.abs(c) <= 9))
    // 题干格式与真题一致，能读回 D、行号和系数
    assert.match(v.stem, /^设\$D=\\begin\{vmatrix\}.+\\end\{vmatrix\}\$，\$D\$中元素\$a_\{ij\}\$的代数余子式为\$A_\{ij\}\$，求\$[^$]+\$．$/)
    const QD = extractLatexMatrices(v.stem)[0].rows
    assert.equal(toPlainMatrix(QD), toPlainMatrix(toQMatrix(D)))
    const expr = /求\$([^$]*)\$/.exec(v.stem)![1]
    const ks = [0, 0, 0, 0]
    for (const m of expr.matchAll(/([+-]?)(\d*)A_\{(\d)(\d)\}/g)) {
      assert.equal(Number(m[3]), rowNo)
      ks[Number(m[4]) - 1] = (m[1] === '-' ? -1 : 1) * (m[2] ? Number(m[2]) : 1)
    }
    assert.deepEqual(ks, coeffs)
    // 答案由代码算，并与按定义展开的结果一致
    const byMinors = cofactorSumByMinors(QD, rowNo - 1, coeffs.map((c) => q(c)))
    assert.equal(qs(byMinors), String(answer))
    assert.ok(answer !== 0 && Math.abs(answer) <= 600, `seed ${seed} 答案 ${answer}`)
    assert.notEqual(v.params.wrongColumnAnswer, answer)
    assert.equal(qs(cofactorSumByMinors(transpose(QD), rowNo - 1, coeffs.map((c) => q(c)))), String(v.params.wrongColumnAnswer))
    assert.equal(v.params.detD, Number(det(QD).n))
    assert.deepEqual(v.answer, { type: 'scalar', value: String(answer) })
    assert.ok(verifyAnswer(v.answer, String(answer)).ok)
    stems.add(v.stem)
  }
  assert.ok(stems.size >= 195, `不同题目只有 ${stems.size} 道`)
})

test('变式：特殊 seed 也能出题且可复现', () => {
  for (const seed of [-1, 2 ** 40, 0.5, 123456789]) {
    assert.deepEqual(variantMatrixEquation(seed), variantMatrixEquation(seed))
    assert.deepEqual(variantMaxIndependentSet(seed), variantMaxIndependentSet(seed))
    assert.deepEqual(variantCofactorCombination(seed), variantCofactorCombination(seed))
  }
  assert.notEqual(variantMatrixEquation(1).stem, variantMatrixEquation(2).stem)
})
