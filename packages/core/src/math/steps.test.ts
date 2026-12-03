import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Q, ZERO, q, qs } from './rational.ts'
import { identity, matEq, matMul, toPlainMatrix, toQMatrix } from './matrix.ts'
import { extractLatexMatrices } from './parse.ts'
import { verifyAnswer } from './verify.ts'
import { variantCofactorCombination, variantMatrixEquation, variantMaxIndependentSet } from './variants.ts'
import { cofactorCore, exampleSteps, exampleStepsText, independentSetCore, matrixEquationCore } from './steps.ts'
import { FIXTURE_SKIP, findStem, loadGoldPapers } from './test-fixtures.ts'

const SEEDS = Array.from({ length: 60 }, (_, i) => i * 7 + 1)

test('exampleSteps 矩阵方程：中间结果和变式题的答案一致，逆矩阵确实是逆', () => {
  for (const seed of SEEDS) {
    const v = variantMatrixEquation(seed)
    const ex = exampleSteps('matrix_equation', seed)
    assert.deepEqual(exampleSteps('matrix_equation', seed), ex, '同一 seed 结果相同')
    assert.equal(ex.stem, v.stem)
    assert.deepEqual(ex.answer, v.answer)
    const c = matrixEquationCore(v.params.A, v.params.B, v.params.k)
    assert.equal(toPlainMatrix(c.X!), toPlainMatrix(toQMatrix(v.params.X)))
    assert.equal(qs(c.detM), String(v.params.detM))
    assert.ok(matEq(matMul(c.M, c.inv!), identity(3)))
    // 文字里的 X 能被核算为对
    assert.ok(verifyAnswer(v.answer, ex.answerContent).ok, `seed ${seed}`)
    const names = ex.facts.map((f) => f.name)
    assert.ok(names.some((n) => /\^\{-1\}/.test(n)), '有逆矩阵')
    assert.ok(names.some((n) => /^\|A/.test(n)), '有行列式')
    assert.ok(ex.steps.length >= 4)
  }
})

test('exampleSteps 极大无关组：主元列、秩、表示系数和变式题一致', () => {
  for (const seed of SEEDS) {
    const v = variantMaxIndependentSet(seed)
    const ex = exampleSteps('max_independent_set', seed)
    const c = independentSetCore(v.params.vectors)
    assert.deepEqual(c.basis, v.params.basis)
    assert.equal(c.rank, v.params.rank)
    for (const rel of v.params.relations) {
      const got = c.relations.find((r) => r.index === rel.index)!
      assert.deepEqual(got.terms.map((t) => [t.index, qs(t.coeff)]), rel.terms.map((t) => [t.index, String(t.coeff)]))
    }
    assert.deepEqual(ex.answer, v.answer)
    // 「极大无关组为 …，且 …」这句话本身能被核算为对
    assert.ok(verifyAnswer(v.answer, ex.answerContent).ok, `seed ${seed}：${ex.answerContent}`)
    assert.ok(ex.facts.some((f) => f.name === '行最简形'))
    assert.ok(ex.facts.some((f) => f.name === '主元列' && f.text))
  }
})

test('exampleSteps 代数余子式：各 A_ij、换行后的行列式、误换列的值和变式题一致', () => {
  for (const seed of SEEDS) {
    const v = variantCofactorCombination(seed)
    const ex = exampleSteps('cofactor_combination', seed)
    const c = cofactorCore(v.params.D, v.params.rowNo - 1, v.params.coeffs)
    assert.equal(qs(c.value), String(v.params.answer))
    assert.equal(qs(c.detD), String(v.params.detD))
    assert.equal(qs(c.wrongColumnValue), String(v.params.wrongColumnAnswer))
    assert.equal(toPlainMatrix(c.replaced), toPlainMatrix(toQMatrix(v.params.replaced)))
    assert.equal(c.cofactors.length, 4)
    assert.deepEqual(ex.answer, v.answer)
    assert.ok(verifyAnswer(v.answer, String(v.params.answer)).ok)
  }
})

test('exampleStepsText：题目、中间结果、分步、答案都在，纯文字的结果不包 $', () => {
  const t = exampleStepsText(exampleSteps('max_independent_set', 3))
  assert.match(t, /^题目：求向量组/)
  assert.match(t, /关键中间结果：\n- A=/)
  assert.match(t, /- 主元列：第 1 列/)
  assert.doesNotMatch(t, /\$第 1 列/)
  assert.match(t, /\n答案：极大无关组为/)
})

/* ============================== 真题已知答案（ARCH.md），题干只从本地 fixtures 读 ============================== */

const gold = loadGoldPapers()
const skip = gold ? false : FIXTURE_SKIP

function parseCofactorExpr(stem: string): { row: number; coeffs: Q[] } {
  const expr = /求\$([^$]*)\$/.exec(stem)![1]
  const coeffs = [ZERO, ZERO, ZERO, ZERO]
  let row = -1
  for (const m of expr.matchAll(/([+-]?)(\d*)A_\{(\d)(\d)\}/g)) {
    row = Number(m[3]) - 1
    coeffs[Number(m[4]) - 1] = q((m[1] === '-' ? -1 : 1) * (m[2] ? Number(m[2]) : 1))
  }
  return { row, coeffs }
}

test('真题：2024–25 卷 D = −282，组合 = 33，误换第 3 列得 123', { skip }, () => {
  const stem = findStem(gold!, '2024-2025-1B', /代数余子式/)
  const D = extractLatexMatrices(stem)[0].rows
  const { row, coeffs } = parseCofactorExpr(stem)
  const c = cofactorCore(D, row, coeffs)
  assert.equal(qs(c.detD), '-282')
  assert.equal(qs(c.value), '33')
  assert.equal(qs(c.wrongColumnValue), '123')
})

test('真题：三套卷矩阵方程的 X', { skip }, () => {
  const expected: Record<string, string> = {
    '2023-2024-1A': '1,7;0,11;1,-8',
    '2024-2025-1B': '23,13;40,23;13,8',
    '2025-2026-1B': '0,-1;1,8;0,-3',
  }
  for (const [id, want] of Object.entries(expected)) {
    const stem = findStem(gold!, id, /矩阵方程/)
    const [A, B] = extractLatexMatrices(stem).map((x) => x.rows)
    const km = /AX=B([+-])(\d*)X/.exec(stem)!
    const k = (km[1] === '-' ? -1 : 1) * (km[2] ? Number(km[2]) : 1)
    const c = matrixEquationCore(A, B, k)
    assert.ok(qs(c.detM) === '1' || qs(c.detM) === '-1', id)
    assert.equal(toPlainMatrix(c.X!), want, id)
    assert.ok(matEq(matMul(c.M, c.inv!), identity(3)), id)
  }
})

test('真题：2024–25 卷极大无关组 α1,α2,α4；α3=−α1−α2，α5=α1+α2+α4', { skip }, () => {
  const stem = findStem(gold!, '2024-2025-1B', /极大无关组/)
  const vs = extractLatexMatrices(stem).map((x) => x.rows.map((r) => r[0]))
  const c = independentSetCore(vs)
  assert.deepEqual(c.basis, [1, 2, 4])
  assert.equal(c.rank, 3)
  const rel = (i: number) => c.relations.find((r) => r.index === i)!.terms.map((t) => [t.index, qs(t.coeff)])
  assert.deepEqual(rel(3), [[1, '-1'], [2, '-1']])
  assert.deepEqual(rel(5), [[1, '1'], [2, '1'], [4, '1']])
})

test('stemSteps：从题干读出矩阵算答案（换数题题干和真题同一种写法）；读不出的返回 null', async () => {
  const { stemSteps } = await import('./steps.ts')
  for (const seed of SEEDS.slice(0, 20)) {
    for (const v of [variantMatrixEquation(seed), variantCofactorCombination(seed), variantMaxIndependentSet(seed)]) {
      const r = stemSteps(v.stem)
      assert.ok(r, `seed ${seed} ${v.params.family} 读不出`)
      assert.equal(r!.family, v.params.family)
      if (v.answer.type === 'independent_set') assert.ok(verifyAnswer(v.answer, r!.answerContent).ok)
      else assert.deepEqual(r!.answer, v.answer)
    }
  }
  assert.equal(stemSteps('求矩阵 A 的特征值'), null)
  assert.equal(stemSteps('解矩阵方程 AX = B + X，其中 A 为三阶方阵。'), null, '没有矩阵')
  assert.equal(stemSteps('设$D=\\begin{vmatrix}1&2\\\\3&4\\end{vmatrix}$，求代数余子式$A_{11}+A_{22}$'), null, '不是同一行')
})

test('真题：stemSteps 读出三套卷的已知答案', { skip }, async () => {
  const { stemSteps } = await import('./steps.ts')
  const X = (id: string) => (stemSteps(findStem(gold!, id, /矩阵方程/))!.answer as { rows: string[][] }).rows.map((r) => r.join(',')).join(';')
  assert.equal(X('2023-2024-1A'), '1,7;0,11;1,-8')
  assert.equal(X('2024-2025-1B'), '23,13;40,23;13,8')
  assert.equal(X('2025-2026-1B'), '0,-1;1,8;0,-3')
  assert.deepEqual(stemSteps(findStem(gold!, '2024-2025-1B', /代数余子式/))!.answer, { type: 'scalar', value: '33' })
  const set = stemSteps(findStem(gold!, '2024-2025-1B', /极大无关组/))!
  assert.match(set.answerContent, /\\alpha_1,\\alpha_2,\\alpha_4/)
})
