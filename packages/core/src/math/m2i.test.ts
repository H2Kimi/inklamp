import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AnswerSpec } from '../types.ts'
import {
  type Q, type VariantFamilyId, ZERO, det, exampleSteps, familiesIn, identity, matEq, matMul, rank, shape,
  toPlainMatrix, toQMatrix, transpose, q, qAdd, qDiv, qMul, qPow, qSub, qToNumber, qs, variantFamily, verifyAnswer,
  variantBayes, variantBinomialDistribution, variantClassicalProbability, variantConditionalProbability, variantDeterminant,
  variantDiscreteDistribution, variantEigenpairs, variantInverseMatrix, variantLinearSystem, variantMatrixRank, variantPoissonDistribution,
  variantTotalProbability, variantVectorDependence,
} from './index.ts'
import { createRng } from './random.ts'
import type { VariantWithSteps } from './variants.ts'

const rng = createRng('m2i-test-seeds')
const seeds = Array.from({ length: 200 }, () => rng.int(0, 2 ** 31 - 1))

function checkExample<V extends VariantWithSteps<{ family: VariantFamilyId; answerContent: string }>>(
  make: (seed: number) => V, seed: number,
): V {
  const v = make(seed)
  const { family, answerContent } = v.params
  assert.deepEqual(make(seed), v, `${family} seed ${seed} 的变式不能复现`)
  assert.ok(familiesIn(v.stem).includes(family), v.stem)
  const steps = exampleSteps(family, seed)
  assert.deepEqual(steps, { ...v.explanation, family, seed, stem: v.stem, answer: v.answer, answerContent })
  assert.ok(steps.facts.length >= 2 && steps.steps.length >= 2)
  const transported: AnswerSpec = JSON.parse(JSON.stringify(v.answer))
  const result = verifyAnswer(transported, answerContent)
  assert.ok(result.ok, `${family} seed ${seed}：${result.reason}`)
  assert.ok(verifyAnswer(transported, result.normalized).ok, '规范形式应当可以再次核对')
  return v
}

function vector(values: readonly (number | string | Q)[]): string {
  return `(${values.map((x) => qs(q(x))).join(',')})`
}

test('新增十三个母题的固定 seed 快照', () => {
  assert.equal(new Set(seeds).size, 200)
  const snapshots: [VariantFamilyId, string, string][] = [
    ['determinant',
      String.raw`计算三阶行列式 $D=\begin{vmatrix}2&0&0\\2&-2&1\\2&0&1\end{vmatrix}$．`,
      '$D=-4$'],
    ['inverse_matrix',
      String.raw`设三阶矩阵 $A=\begin{pmatrix}3&1&2\\1&1&2\\-1&1&1\end{pmatrix}$，求逆矩阵 $A^{-1}$．`,
      String.raw`$A^{-1}=\begin{pmatrix}\frac{1}{2}&-\frac{1}{2}&0\\\frac{3}{2}&-\frac{5}{2}&2\\-1&2&-1\end{pmatrix}$`],
    ['matrix_rank',
      String.raw`设 $A=\begin{pmatrix}0&1&-1&1\\3&-1&-1&-2\\2&0&-1&0\end{pmatrix}$，求矩阵 $A$ 的秩．`,
      String.raw`$\operatorname{rank}(A)=3$`],
    ['linear_system',
      String.raw`设 $A=\begin{pmatrix}0&1&-2\\2&1&-1\\-2&1&-3\end{pmatrix}$，$b=\begin{pmatrix}-1\\2\\-2\end{pmatrix}$。判断线性方程组 $Ax=b$ 的解的情况；若有解，求其通解．`,
      '线性方程组：无解。'],
    ['eigenpairs',
      String.raw`设 $A=\begin{pmatrix}1&1&-1\\1&1&1\\-3&-3&-1\end{pmatrix}$。求矩阵 $A$ 的全部特征值，并分别求出每个特征值对应的一个特征向量．`,
      String.raw`特征值与特征向量：$\lambda=-1$：$(1,-1,1)^\top$；$\lambda=0$：$(1,-1,0)^\top$；$\lambda=2$：$(1,0,-1)^\top$。`],
    ['vector_dependence',
      String.raw`设 $\alpha_{1}=(-4,-2,1)^\top$，$\alpha_{2}=(-1,0,1)^\top$，$\alpha_{3}=(1,1,1)^\top$。判断向量组 $\alpha_1,\alpha_2,\alpha_3$ 是否线性相关．`,
      '线性无关'],
    ['classical_probability',
      '袋中装有 $6$ 个红球和 $4$ 个蓝球，各球除颜色外无区别。从中不放回地任取 $4$ 个球。应用古典概型，求恰好取到 $1$ 个红球的概率．',
      String.raw`概率：$P(A)=\frac{4}{35}$`],
    ['conditional_probability',
      String.raw`某班共有 $29$ 名学生，参加甲活动的有 $13$ 人，参加乙活动的有 $16$ 人，同时参加两项活动的有 $7$ 人。随机抽取一人，记 $A$、$B$ 分别为该生参加甲、乙活动。求条件概率 $P(A\mid B)$．`,
      String.raw`概率：$P(A\mid B)=\frac{7}{16}$`],
    ['total_probability',
      String.raw`某厂两条生产线生产同一种零件。第一、第二条生产线的产量分别占总产量的 $\frac{3}{4}$、$\frac{1}{4}$，次品率分别为 $6\%$、$5\%$。从全部零件中随机抽取一件，记 $A_i$ 为零件由第 $i$ 条生产线生产，$B$ 为该零件是次品。试用全概率公式求抽到次品的概率 $P(B)$．`,
      String.raw`概率：$P(B)=\frac{23}{400}$`],
    ['bayes',
      String.raw`某厂两条生产线生产同一种零件。第一、第二条生产线的产量分别占总产量的 $\frac{3}{4}$、$\frac{1}{4}$，次品率分别为 $1\%$、$5\%$。从全部零件中随机抽取一件，记 $A_i$ 为零件由第 $i$ 条生产线生产，$B$ 为该零件是次品。已知抽到次品，试用贝叶斯公式求 $P(A_{2}\mid B)$．`,
      String.raw`概率：$P(A_{2}\mid B)=\frac{5}{8}$`],
    ['discrete_distribution',
      '设离散型随机变量 $X$ 只取 $-1,0,4$，取各值的概率依次成 $2:5:4$ 之比。求 $X$ 的分布列、数学期望 $E(X)$ 和方差 $D(X)$．',
      String.raw`分布列：$P(X=-1)=\frac{2}{11}$，$P(X=0)=\frac{5}{11}$，$P(X=4)=\frac{4}{11}$；$E(X)=\frac{14}{11}$；$D(X)=\frac{530}{121}$。`],
    ['binomial_distribution',
      String.raw`设随机变量 $X$ 服从二项分布 $B\left(5,\frac{1}{3}\right)$，求 $P(X=3)$．`,
      String.raw`概率：$P(X=3)=\frac{40}{243}$`],
    ['poisson_distribution',
      String.raw`设随机变量 $X$ 服从参数为 $\lambda=1$ 的泊松分布，求 $P(X=1)$（结果保留 $e$）．`,
      '泊松概率：$P(X=1)=e^{-1}$'],
  ]
  for (const [family, stem, answer] of snapshots) {
    const v = variantFamily(family)!.make(7)
    assert.equal(v.stem, stem, family)
    assert.equal(v.params.answerContent, answer, family)
  }
  assert.equal(variantMatrixRank(4).params.answerContent, '$a=6$')
  assert.equal(variantLinearSystem(0).params.answerContent, String.raw`线性方程组：唯一解 $x=(\frac{3}{2},-\frac{1}{2},-3)^\top$。`)
  assert.equal(variantLinearSystem(4).params.answerContent,
    String.raw`线性方程组：无穷多解，$x=(0,1,0,0)^\top+t_{1}(-2,-2,1,0)^\top+t_{2}(-3,-2,0,1)^\top$，$t_{1},t_{2}\in\mathbb{R}$。`)
})

test('行列式计算：200 个 seed 覆盖三阶、四阶，沿稀疏行展开且判错符号', () => {
  const orders = new Set<number>()
  for (const seed of seeds) {
    const { params: { A }, answer } = checkExample(variantDeterminant, seed)
    const order = A.length
    orders.add(order)
    const i = A.findIndex((r) => r.filter((x) => x !== 0).length === 1)
    assert.ok(i >= 0)
    const j = A[i].findIndex((x) => x !== 0)
    const minor = A.filter((_, r) => r !== i).map((row) => row.filter((_, c) => c !== j))
    const value = (-1) ** (i + j) * A[i][j] * qToNumber(det(toQMatrix(minor)))
    assert.ok(value !== 0 && Math.abs(value) <= 81)
    assert.ok(verifyAnswer(answer, `${value}.0`).ok)
    assert.ok(!verifyAnswer(answer, String(-value)).ok)
  }
  assert.deepEqual(orders, new Set([3, 4]))
})

test('逆矩阵：200 个 seed 的三阶小整数矩阵均可逆，逐元核对等价小数', () => {
  for (const seed of seeds) {
    const { params: { A }, answer } = checkExample(variantInverseMatrix, seed)
    const M = toQMatrix(A)
    assert.deepEqual(shape(M), [3, 3])
    assert.ok(A.flat().every((x) => Number.isInteger(x) && Math.abs(x) <= 6))
    assert.ok(answer.type === 'matrix')
    const inv = toQMatrix(answer.rows)
    assert.ok(matEq(matMul(M, inv), identity(3)))
    assert.ok(matEq(matMul(inv, M), identity(3)))
    const decimals = inv.map((r) => r.map(qToNumber).join(',')).join(';')
    assert.ok(verifyAnswer(answer, decimals).ok)
    assert.ok(!verifyAnswer(answer, toPlainMatrix(M)).ok || matEq(M, inv))
    const wrong = matEq(inv, transpose(inv)) ? inv.map((r) => r.map((x) => qMul(q(-1), x))) : transpose(inv)
    assert.ok(!verifyAnswer(answer, toPlainMatrix(wrong)).ok)
  }
})

test('矩阵的秩：200 个 seed 覆盖秩二与秩三、含参数时只有一个值使秩下降', () => {
  const kinds = new Set<string>()
  for (const seed of seeds) {
    const { params, answer } = checkExample(variantMatrixRank, seed)
    const M = toQMatrix(params.A)
    assert.ok(answer.type === 'scalar')
    if (params.parameter) {
      kinds.add('parameter')
      const { row, col } = params.parameter
      const value = q(answer.value)
      assert.match(params.answerContent, /^\$a=/)
      M[row][col] = value
      assert.equal(rank(M), 2)
      M[row][col] = qAdd(value, q(1))
      assert.equal(rank(M), 3)
      assert.ok(!verifyAnswer(answer, qs(M[row][col])).ok)
    } else {
      const r = rank(M)
      kinds.add(String(r))
      assert.deepEqual(shape(M), [3, 4])
      assert.ok(verifyAnswer(answer, `r(A)=${r}`).ok)
      assert.ok(!verifyAnswer(answer, String(r - 1)).ok)
    }
  }
  assert.deepEqual(kinds, new Set(['2', '3', 'parameter']))
})

test('线性方程组：200 个 seed 覆盖三种解的情况，回代并比较仿射解集', () => {
  const statuses = new Set<string>()
  for (const seed of seeds) {
    const { params: { A, b, status, particular, basis }, answer } = checkExample(variantLinearSystem, seed)
    const M = toQMatrix(A)
    const B = toQMatrix(b.map((x) => [x]))
    const n = A[0].length
    const r = rank(M)
    const augmentedRank = rank(M.map((row, i) => [...row, B[i][0]]))
    statuses.add(status)
    if (status === 'none') {
      assert.ok(augmentedRank > r)
      assert.ok(verifyAnswer(answer, String.raw`\varnothing`).ok)
      assert.ok(!verifyAnswer(answer, 'x=(0,0,0)').ok)
      continue
    }
    assert.ok(particular)
    const point = particular.map(q)
    assert.ok(matEq(matMul(M, point.map((x) => [x])), B))
    assert.equal(augmentedRank, r)
    assert.ok(!verifyAnswer(answer, '无解').ok)
    if (status === 'unique') {
      assert.equal(r, n)
      const components = point.map((x, i) => `x_{${i + 1}}=${qToNumber(x)}`).reverse().join('，')
      assert.ok(verifyAnswer(answer, components).ok)
      const wrong = point.map((x, i) => i === 0 ? qAdd(x, q(1)) : x)
      assert.ok(!verifyAnswer(answer, vector(wrong)).ok)
      continue
    }
    const directions = toQMatrix(basis)
    assert.equal(directions.length, n - r)
    assert.equal(rank(directions), directions.length)
    assert.ok(matMul(M, transpose(directions)).flat().every((x) => x.n === 0n))
    const [u, v] = directions
    const shifted = point.map((x, i) => qAdd(x, u[i]))
    const mixed = v.map((x, i) => qSub(x, qMul(q(2), u[i])))
    const labeled = `基础解系为 ${vector(v)}，${vector(mixed)}；特解为 ${vector(shifted)}`
    assert.ok(verifyAnswer(answer, labeled).ok, labeled)
    const parametrized = `X=${vector(v)}s+${vector(shifted)}-t${vector(mixed)}，s,t∈ℝ`
    assert.ok(verifyAnswer(answer, parametrized).ok, parametrized)
    assert.ok(!verifyAnswer(answer, `${vector(point)}+t${vector(u)}+t${vector(v)}`).ok)
    assert.ok(!verifyAnswer(answer, `特解：(0,0,0,0)；基础解系：${vector(u)},${vector(v)}`).ok)
  }
  assert.deepEqual(statuses, new Set(['unique', 'infinite', 'none']))
})

test('特征值与特征向量：200 个 seed 回代 Ax=λx，接受配对换序及非零倍数', () => {
  let fractional = false
  for (const seed of seeds) {
    const { params: { A, pairs }, answer } = checkExample(variantEigenpairs, seed)
    const M = toQMatrix(A)
    assert.equal(pairs.length, 3)
    assert.equal(new Set(pairs.map(({ value }) => value)).size, 3)
    for (const { value, vector: v } of pairs) {
      const col = v.map((x) => [q(x)])
      assert.ok(col.some(([x]) => x.n !== 0n))
      assert.ok(matEq(matMul(M, col), col.map(([x]) => [qMul(q(value), x)])))
      if (q(value).d > 1n) fractional = true
    }
    const scaled = pairs.map(({ value, vector: v }) =>
      `λ=${qToNumber(q(value))}，v=${vector(v.map((x) => qMul(q('-1/2'), q(x))))}^T`,
    ).reverse().join('；')
    assert.ok(verifyAnswer(answer, scaled).ok, scaled)
    const swapped = pairs.map(({ value }, i) => `${value}:${vector(pairs[(i + 1) % pairs.length].vector)}`).join(';')
    assert.ok(!verifyAnswer(answer, swapped).ok)
    const zero = pairs.map(({ value, vector: v }, i) => `${value}:${vector(i === 0 ? [0, 0, 0] : v)}`).join(';')
    assert.ok(!verifyAnswer(answer, zero).ok)
  }
  assert.ok(fractional)
})

test('向量组线性相关性：200 个 seed 覆盖相关与无关，相关题也无平行向量对', () => {
  const outcomes = new Set<boolean>()
  for (const seed of seeds) {
    const { params: { vectors, dependent }, answer } = checkExample(variantVectorDependence, seed)
    outcomes.add(dependent)
    const rows = toQMatrix(vectors)
    assert.equal(rank(rows), dependent ? 2 : 3)
    for (const [i, v] of rows.entries()) for (const w of rows.slice(i + 1)) assert.equal(rank([v, w]), 2)
    assert.ok(verifyAnswer(answer, dependent ? '相关' : '该向量组线性独立').ok)
    assert.ok(!verifyAnswer(answer, dependent ? '无关' : '线性相关').ok)
  }
  assert.equal(outcomes.size, 2)
})

const smallFactorial = (n: number): number => Array.from({ length: n }, (_, i) => i + 1).reduce((a, b) => a * b, 1)
const combinations = (n: number, k: number): number => smallFactorial(n) / (smallFactorial(k) * smallFactorial(n - k))
const rounded = (x: Q): string => qToNumber(x).toFixed(4)

function checkProbability(answer: AnswerSpec, expected: Q, wrong: Q): void {
  assert.ok(expected.n > 0n && expected.n < expected.d && expected.d <= 1000n)
  assert.ok(verifyAnswer(answer, qs(expected)).ok, qs(expected))
  assert.ok(verifyAnswer(answer, rounded(expected)).ok, rounded(expected))
  assert.ok(!verifyAnswer(answer, qs(wrong)).ok, qs(wrong))
}

test('古典概型：200 个 seed 重新计数，判错仅计一种有利情形', () => {
  for (const seed of seeds) {
    const { params: { red, blue, draws, selectedRed }, answer } = checkExample(variantClassicalProbability, seed)
    const total = q(combinations(red + blue, draws))
    const favorable = q(combinations(red, selectedRed) * combinations(blue, draws - selectedRed))
    assert.ok(favorable.n > 1n && favorable.n < total.n)
    checkProbability(answer, qDiv(favorable, total), qDiv(q(1), total))
  }
})

test('条件概率：200 个 seed 的交集和边缘频数相容，判错反向条件概率', () => {
  for (const seed of seeds) {
    const { params: { total, a, b, both }, answer } = checkExample(variantConditionalProbability, seed)
    assert.ok(0 < both && both < a && a < b && a + b - both < total)
    const p = qDiv(q(both), q(b))
    checkProbability(answer, p, qDiv(q(both), q(a)))
    assert.ok(!verifyAnswer(answer, `P(B|A)=${qs(p)}`).ok)
  }
})

for (const [name, make] of [['全概率公式', variantTotalProbability], ['贝叶斯公式', variantBayes]] as const) {
  test(`${name}：200 个 seed 核对产量加权，判错漏乘、漏除的结果`, () => {
    for (const seed of seeds) {
      const { params: { shares, defectRates, target }, answer } = checkExample((s) => make(s), seed)
      const [first, second] = shares.map(q)
      assert.equal(qs(qAdd(first, second)), '1')
      assert.notEqual(defectRates[0], defectRates[1])
      // 次品率是常见的几个百分点（不出 1/2、1/5 这种不合常理的）
      assert.ok(defectRates.every((r) => qToNumber(q(r)) > 0 && qToNumber(q(r)) <= 0.08), String(defectRates))
      const joints = shares.map((p, i) => qMul(q(p), q(defectRates[i])))
      assert.ok(joints.every((p) => p.n > 0n))
      const total = qAdd(joints[0], joints[1])
      if (target === null) {
        checkProbability(answer, total, joints[0])
      } else {
        const posterior = qDiv(joints[target], total)
        checkProbability(answer, posterior, joints[target])
        assert.ok(verifyAnswer(answer, `P(A_${target + 1}|B)=${qs(posterior)}`).ok)
        assert.ok(!verifyAnswer(answer, `P(B|A_${target + 1})=${qs(posterior)}`).ok)
      }
    }
  })
}

test('离散型随机变量：200 个 seed 检查分布列归一化与矩，判错错配概率和方差', () => {
  for (const seed of seeds) {
    const { params: { values, weights }, answer } = checkExample(variantDiscreteDistribution, seed)
    assert.equal(new Set(values).size, 3)
    const total = weights.reduce((a, b) => a + b)
    const probabilities = weights.map((w) => qDiv(q(w), q(total)))
    assert.ok(probabilities.every((p) => p.n > 0n))
    assert.equal(qs(probabilities.reduce(qAdd)), '1')
    const mean = probabilities.reduce((sum, p, i) => qAdd(sum, qMul(p, q(values[i]))), ZERO)
    const variance = probabilities.reduce((sum, p, i) => qAdd(sum, qMul(p, qPow(qSub(q(values[i]), mean), 2))), ZERO)
    assert.ok(variance.n > 0n)
    const moments = `期望=${rounded(mean)}；Var(X)=${rounded(variance)}`
    const rows = values.map((x, i) => `(${x},${qs(probabilities[i])})`).reverse().join(',')
    assert.ok(verifyAnswer(answer, `${rows}；${moments}`).ok)
    const table = `${values.join(',')}；${probabilities.map(rounded).join(',')}`
    assert.ok(verifyAnswer(answer, `${table}；${moments}`).ok)
    assert.ok(verifyAnswer(answer, `${probabilities.map(qs).join(',')}；${moments}`).ok)
    const swapped = probabilities.map((p, i) => `${values[(i + 1) % values.length]}:${qs(p)}`).join(',')
    assert.ok(!verifyAnswer(answer, `${swapped}；${moments}`).ok)
    assert.ok(!verifyAnswer(answer, `${table}；E(X)=${qs(mean)}；D(X)=0`).ok)
  }
})

test('二项分布：200 个 seed 核对不退化的参数，判错漏写组合数', () => {
  for (const seed of seeds) {
    const { params: { n, k, p }, answer } = checkExample(variantBinomialDistribution, seed)
    const success = q(p)
    const failure = qSub(q(1), success)
    assert.ok(success.n > 0n && failure.n > 0n && 0 < k && k < n)
    const oneOrder = qMul(qPow(success, k), qPow(failure, n - k))
    checkProbability(answer, qMul(q(combinations(n, k)), oneOrder), oneOrder)
  }
})

test('泊松分布：200 个 seed 精确核对 e 的指数与系数，接受分式、负指数及阶乘', () => {
  const shapes = new Set<string>()
  for (const seed of seeds) {
    const { params: { lambda, k }, answer } = checkExample(variantPoissonDistribution, seed)
    shapes.add(`${lambda},${k}`)
    assert.ok(lambda > 0 && k >= 0)
    const coefficient = qDiv(q(lambda ** k), q(smallFactorial(k)))
    const raw = String.raw`\frac{e^{-${lambda}}${lambda}^${k}}{${k}!}`
    assert.ok(verifyAnswer(answer, raw).ok, raw)
    assert.ok(verifyAnswer(answer, `(${qs(coefficient)})/e^${lambda}`).ok)
    assert.ok(verifyAnswer(answer, `(${qs(coefficient)})*exp(-${lambda})`).ok)
    assert.ok(!verifyAnswer(answer, `(${qs(coefficient)})*e^${lambda}`).ok)
    assert.ok(!verifyAnswer(answer, `(${qs(qAdd(coefficient, q(1)))})*e^-${lambda}`).ok)
  }
  assert.equal(shapes.size, 25)
})

test('母题识别反例：「要求秩序」「追求秩序」、统计里的「线性相关」不认成线代母题；「求下列矩阵的秩」照认', () => {
  for (const text of [
    '现代社会要求秩序与自由的平衡，试论述。', '人们追求秩序感，这体现了哪种需要？', '社会秩序的维护要求秩序与公平并重。',
    '线性相关分析', '线性相关', '线性相关性', '两个变量的线性相关系数', '求秩',
  ]) assert.deepEqual(familiesIn(text), [], text)
  for (const text of ['求下列矩阵的秩。', '设 A 为 3 阶矩阵，求 A 的秩。', '计算矩阵 $A$ 的秩。']) assert.deepEqual(familiesIn(text), ['matrix_rank'], text)
  for (const text of ['向量组的线性相关性', '线性无关', '线性相关与线性无关']) assert.deepEqual(familiesIn(text), ['vector_dependence'], text)
})

test('看步骤：逆矩阵、方程组、秩、相关性逐列写出行变换和每步之后的矩阵，最后一步就是行最简形', async () => {
  const { rowReductionSteps } = await import('./variants-linear.ts')
  const { rref } = await import('./matrix.ts')
  for (const seed of seeds.slice(0, 60)) {
    const inv = exampleSteps('inverse_matrix', seed)
    const shown = inv.steps.filter((s) => /^第 \d+ 步：作 \$/.test(s))
    assert.ok(shown.length >= 2, `逆矩阵 seed ${seed} 只有 ${shown.length} 步行变换`)
    assert.match(inv.steps.at(-1)!, /右侧三列就是/)
    for (const family of ['linear_system', 'matrix_rank', 'vector_dependence'] as const) {
      const ex = exampleSteps(family, seed)
      if (family === 'matrix_rank' && /实数 \$a\$/.test(ex.stem)) continue
      assert.ok(ex.steps.some((s) => /^第 1 步：作 \$/.test(s)), `${family} seed ${seed} 没有写行变换`)
    }
    const { params: { A } } = variantInverseMatrix(seed)
    const M = toQMatrix(A)
    const steps = rowReductionSteps(M)
    assert.ok(matEq(steps.at(-1)!.M, rref(M).R), '消元结果和行最简形一致')
  }
})
