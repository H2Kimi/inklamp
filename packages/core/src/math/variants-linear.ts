import {
  cofactor, det, identity, inverse, matMul, matScale, matSub, nullspace, primitiveIntegerVector, rationalEigenvalues,
  rref, toIntMatrix, toLatexMatrix, toQMatrix, toRationalMatrix, transpose, zeros,
} from './matrix.ts'
import { type Q, ONE, ZERO, q, qAbs, qDiv, qEq, qIsZero, qMul, qNeg, qSub, qToLatex, qs } from './rational.ts'
import { type Rng, createRng } from './random.ts'
import { variantWithSteps } from './variants.ts'

const SMALL_NONZERO = [-2, -1, 1, 2] as const

function upperTriangular(rng: Rng, order: number, diagonals: readonly number[]): number[][] {
  return Array.from({ length: order }, (_, i) => Array.from({ length: order }, (_, j) =>
    j < i ? 0 : rng.pick(j === i ? diagonals : SMALL_NONZERO),
  ))
}

function shuffleColumns(rng: Rng, rows: number[][]): number[][] {
  const columns = rng.shuffle(rows[0].map((_, j) => j))
  return rows.map((row) => columns.map((j) => row[j]))
}

/** 用可逆的整数矩阵混合三行，保留秩和方程组的解集。 */
function mixRows(rng: Rng, rows: number[][]): number[][] {
  const signs = rows.map(() => rng.pick([-1, 1]))
  const transform = rng.shuffle([[1, 1, 0], [1, 0, 1], [1, -1, 1]])
    .map((row) => row.map((x, j) => x * signs[j]))
  return toIntMatrix(matMul(toQMatrix(transform), toQMatrix(rows)))
}

function vectorLatex(vector: readonly Q[]): string {
  return `(${vector.map(qToLatex).join(',')})^\\top`
}

/* ------------------------------ 初等行变换的过程 ------------------------------ */

const isUnit = (x: Q) => qEq(qAbs(x), ONE)

/** 「r_2-2r_1」「r_3+\frac{1}{2}r_1」：第 target 行加上 factor 倍的第 source 行 */
function addOp(target: number, factor: Q, source: number): string {
  const neg = factor.n < 0n
  const a = qAbs(factor)
  return `r_{${target + 1}}${neg ? '-' : '+'}${qEq(a, ONE) ? '' : qToLatex(a)}r_{${source + 1}}`
}

/**
 * 高斯-若尔当消元，一列一步记下来（换行、倍乘、倍加，和这一步之后的矩阵），给 0 基础的学生看过程。
 * 每一列：选一个非零的主元（优先 ±1，少出分数）换到上面，化成 1，再把这一列其他行消成 0。
 * cols：只对前几列找主元（增广矩阵 (A|E) 只消左边）。结果和 rref 一样。
 */
export function rowReductionSteps(M0: readonly (readonly Q[])[], cols = M0[0]?.length ?? 0): { ops: string[]; M: Q[][] }[] {
  const M = M0.map((r) => [...r])
  const steps: { ops: string[]; M: Q[][] }[] = []
  let row = 0
  for (let c = 0; c < cols && row < M.length; c++) {
    let p = -1
    for (let r = row; r < M.length; r++) {
      if (qIsZero(M[r][c])) continue
      if (p < 0 || (isUnit(M[r][c]) && !isUnit(M[p][c]))) p = r
    }
    if (p < 0) continue
    const ops: string[] = []
    if (p !== row) {
      ;[M[row], M[p]] = [M[p], M[row]]
      ops.push(`r_{${row + 1}}\\leftrightarrow r_{${p + 1}}`)
    }
    const pivot = M[row][c]
    if (!qEq(pivot, ONE)) {
      const k = qDiv(ONE, pivot)
      M[row] = M[row].map((x) => qMul(x, k))
      ops.push(qEq(k, q(-1)) ? `-r_{${row + 1}}` : `${qToLatex(k)}r_{${row + 1}}`)
    }
    for (let r = 0; r < M.length; r++) {
      if (r === row || qIsZero(M[r][c])) continue
      const k = M[r][c]
      M[r] = M[r].map((x, j) => qSub(x, qMul(k, M[row][j])))
      ops.push(addOp(r, qNeg(k), row))
    }
    if (ops.length) steps.push({ ops, M: M.map((r) => [...r]) })
    row++
  }
  return steps
}

/** 把消元过程写成分步：「第 1 列：作 $r_2-2r_1$、$r_3+r_1$，得 $…$」；步数太多时中间几步合成一句 */
function reductionText(steps: { ops: string[]; M: Q[][] }[], latex: (M: Q[][]) => string, maxShown = 5): string[] {
  const line = (s: { ops: string[]; M: Q[][] }, i: number) => `第 ${i + 1} 步：作 ${s.ops.map((o) => `$${o}$`).join('、')}，得 $${latex(s.M)}$。`
  if (steps.length <= maxShown) return steps.map(line)
  const head = steps.slice(0, maxShown - 1).map(line)
  const last = steps[steps.length - 1]
  return [...head, `同样把后面几列依次化成只有一个 $1$ 的列，最后得 $${latex(last.M)}$。`]
}

export function variantDeterminant(seed: number) {
  const rng = createRng(`determinant:${seed}`)
  const order = rng.pick([3, 4])
  const A = shuffleColumns(rng, rng.shuffle(upperTriangular(rng, order, [-3, -2, -1, 1, 2, 3])))
  const i = A.findIndex((row) => row.filter((x) => x !== 0).length === 1)
  const j = A[i].findIndex((x) => x !== 0)
  const Q = toQMatrix(A)
  const minor = Q.filter((_, r) => r !== i).map((row) => row.filter((_, c) => c !== j))
  const minorValue = qToLatex(det(minor))
  const value = det(Q)
  const expansion = `(-1)^{${i + 1}+${j + 1}}${A[i][j] < 0 ? `(${A[i][j]})` : A[i][j]}\\cdot(${minorValue})`
  return variantWithSteps('determinant', seed, { A }, {
    stem: `计算${order === 3 ? '三' : '四'}阶行列式 $D=${toLatexMatrix(Q, 'vmatrix')}$．`,
    answer: { type: 'scalar', value: qs(value) },
    answerContent: `$D=${qToLatex(value)}$`,
    facts: [
      { name: '展开位置', value: `第 ${i + 1} 行只有第 ${j + 1} 列的元素非零。`, text: true },
      { name: '非零元素的余子式', value: `${toLatexMatrix(minor, 'vmatrix')}=${minorValue}` },
      { name: '展开结果', value: `D=${expansion}=${qToLatex(value)}` },
    ],
    steps: [
      `沿第 ${i + 1} 行展开，仅保留第 ${j + 1} 列对应的项。`,
      `划去该行、该列，得到余子式 $${toLatexMatrix(minor, 'vmatrix')}=${minorValue}$。`,
      `乘上符号 $(-1)^{${i + 1}+${j + 1}}$ 和该位置的元素，得 $D=${expansion}=${qToLatex(value)}$。`,
    ],
  })
}

export function variantInverseMatrix(seed: number) {
  const rng = createRng(`inverse_matrix:${seed}`)
  const A = shuffleColumns(rng, mixRows(rng, upperTriangular(rng, 3, SMALL_NONZERO)))
  const Q = toQMatrix(A)
  const determinant = qToLatex(det(Q))
  const inv = inverse(Q)
  if (!inv) throw new Error('内部错误：所生成的矩阵不可逆')
  const E = identity(3)
  const augment = (left: Q[][], right: Q[][]): string => toLatexMatrix(left.map((r, i) => [...r, ...right[i]]), 'bmatrix')
  const result = toLatexMatrix(inv)
  return variantWithSteps('inverse_matrix', seed, { A }, {
    stem: `设三阶矩阵 $A=${toLatexMatrix(Q)}$，求逆矩阵 $A^{-1}$．`,
    answer: { type: 'matrix', rows: toRationalMatrix(inv) },
    answerContent: `$A^{-1}=${result}$`,
    facts: [
      { name: '行列式', value: `|A|=${determinant}` },
      { name: '增广矩阵', value: augment(Q, E) },
      { name: '行最简形', value: augment(E, inv) },
      { name: '逆矩阵', value: result },
    ],
    steps: [
      `$|A|=${determinant}\\ne 0$，故 $A$ 可逆。`,
      `写出增广矩阵 $(A\\mid E)=${augment(Q, E)}$，只用初等行变换把左边三列化成单位矩阵（每一步对整行做，右边三列跟着变）。`,
      ...reductionText(rowReductionSteps(Q.map((r, i) => [...r, ...E[i]]), 3), (M) => toLatexMatrix(M, 'bmatrix')),
      `左边成了 $E$，右侧三列就是 $A^{-1}=${result}$。`,
    ],
  })
}

function parameterRank(seed: number, rng: Rng) {
  const rowOrder = rng.shuffle([0, 1, 2])
  const colOrder = rng.shuffle([0, 1, 2])
  const base = [[1, 1, rng.pick(SMALL_NONZERO)], [1, 0, rng.pick(SMALL_NONZERO)], [1, -1, 0]]
  const A = rowOrder.map((i) => colOrder.map((j) => base[i][j]))
  const i = rowOrder.indexOf(2)
  const j = colOrder.indexOf(2)
  const rows = A.map((row, r) => row.map((x, c) => r === i && c === j ? 'a' : String(x)).join('&'))
  const latex = `\\begin{pmatrix}${rows.join('\\\\')}\\end{pmatrix}`
  const Q = toQMatrix(A)
  const coefficient = cofactor(Q, i, j)
  const constant = det(Q)
  const value = qDiv(qNeg(constant), coefficient)
  const leading = coefficient.n === 1n ? 'a' : coefficient.n === -1n ? '-a' : `${qToLatex(coefficient)}a`
  const determinant = `${leading}${constant.n > 0n ? '+' : ''}${qIsZero(constant) ? '' : qToLatex(constant)}`
  const minor = Q.filter((_, r) => r !== i).map((row) => row.filter((_, c) => c !== j))
  return variantWithSteps('matrix_rank', seed, { A, parameter: { row: i, col: j } }, {
    stem: `设 $A=${latex}$，求实数 $a$ 的值，使矩阵 $A$ 的秩为 $2$．`,
    answer: { type: 'scalar', value: qs(value) },
    answerContent: `$a=${qToLatex(value)}$`,
    facts: [
      { name: '与参数无关的二阶子式', value: `${toLatexMatrix(minor, 'vmatrix')}=${qToLatex(det(minor))}` },
      { name: '行列式', value: `|A|=${determinant}` },
      { name: '参数值', value: `a=${qToLatex(value)}` },
    ],
    steps: [
      `划去含 $a$ 的第 ${i + 1} 行和第 ${j + 1} 列所得的二阶子式非零，故秩至少为 $2$。`,
      `沿含 $a$ 的一行展开得 $|A|=${determinant}$。秩为 $2$ 当且仅当 $|A|=0$。`,
      `解得 $a=${qToLatex(value)}$。`,
    ],
  })
}

export function variantMatrixRank(seed: number) {
  const rng = createRng(`matrix_rank:${seed}`)
  if (rng.chance(0.3)) return parameterRank(seed, rng)
  const full = rng.chance(0.5)
  const A = shuffleColumns(rng, mixRows(rng, [
    [1, 0, rng.pick(SMALL_NONZERO), rng.pick(SMALL_NONZERO)],
    [0, 1, rng.pick(SMALL_NONZERO), rng.pick(SMALL_NONZERO)],
    full ? [0, 0, 1, rng.pick(SMALL_NONZERO)] : [0, 0, 0, 0],
  ]))
  const Q = toQMatrix(A)
  const red = rref(Q)
  const reduced = toLatexMatrix(red.R)
  const columns = red.pivots.map((j) => j + 1).join('、')
  return variantWithSteps('matrix_rank', seed, { A, parameter: null }, {
    stem: `设 $A=${toLatexMatrix(Q)}$，求矩阵 $A$ 的秩．`,
    answer: { type: 'scalar', value: String(red.rank) },
    answerContent: `$\\operatorname{rank}(A)=${red.rank}$`,
    facts: [
      { name: '行最简形', value: reduced },
      { name: '主元列', value: `第 ${columns} 列`, text: true },
      { name: '矩阵的秩', value: String(red.rank) },
    ],
    steps: [
      `用初等行变换把 $A$ 化成行最简形（行变换不改变秩）。`,
      ...reductionText(rowReductionSteps(Q), (M) => toLatexMatrix(M)),
      `主元位于第 ${columns} 列，非零行有 $${red.rank}$ 行，故 $\\operatorname{rank}(A)=${red.rank}$。`,
    ],
  })
}

export function variantLinearSystem(seed: number) {
  const rng = createRng(`linear_system:${seed}`)
  const target = rng.pick(['unique', 'infinite', 'none'] as const)
  const n = target === 'infinite' ? 4 : 3
  const coefficientRows = [
    [rng.int(1, 2), 0, ...Array.from({ length: n - 2 }, () => rng.pick(SMALL_NONZERO))],
    [0, rng.int(1, 2), ...Array.from({ length: n - 2 }, () => rng.pick(SMALL_NONZERO))],
    [0, 0, target === 'unique' ? rng.int(1, 2) : 0, ...Array<number>(n - 3).fill(0)],
  ]
  const aug = mixRows(rng, shuffleColumns(rng, coefficientRows).map((r, i) =>
    [...r, i === 2 && target === 'infinite' ? 0 : rng.pick(SMALL_NONZERO)],
  ))
  const A = aug.map((r) => r.slice(0, n))
  const b = aug.map((r) => r[n])
  const QA = toQMatrix(A)
  const reduced = rref(toQMatrix(aug))
  const rankB = reduced.rank
  const inconsistent = reduced.pivots.includes(n)
  const rankA = rankB - Number(inconsistent)
  const status = inconsistent ? 'none' : rankA === n ? 'unique' : 'infinite'
  const particular = inconsistent ? null : Array.from({ length: n }, () => ZERO)
  const basis = status === 'infinite' ? nullspace(QA) : []
  if (status !== target) throw new Error('内部错误：所生成的方程组与预设解的情况不符')

  const facts = [
    { name: '增广矩阵的行最简形', value: toLatexMatrix(reduced.R, 'bmatrix') },
    { name: '系数矩阵与增广矩阵的秩', value: `\\operatorname{rank}(A)=${rankA},\\quad \\operatorname{rank}(A\\mid b)=${rankB}` },
  ]
  const steps = [
    `写出增广矩阵 $(A\\mid b)=${toLatexMatrix(toQMatrix(aug), 'bmatrix')}$（末列为常数列），用初等行变换化成行最简形。`,
    ...reductionText(rowReductionSteps(toQMatrix(aug)), (M) => toLatexMatrix(M, 'bmatrix')),
  ]
  let answerContent = '线性方程组：无解。'
  if (particular) {
    reduced.pivots.forEach((j, i) => { particular[j] = reduced.R[i][n] })
    const point = vectorLatex(particular)
    facts.push({ name: status === 'unique' ? '唯一解' : '一个特解', value: point })
    if (status === 'unique') {
      steps.push(`两个秩均为 $${n}$，等于未知量个数，故有唯一解 $x=${point}$。`)
      answerContent = `线性方程组：唯一解 $x=${point}$。`
    } else {
      const directions = basis.map(vectorLatex)
      const parameters = basis.map((_, i) => `t_{${i + 1}}`)
      const general = `x=${point}${directions.map((v, i) => `+${parameters[i]}${v}`).join('')}`
      facts.push({ name: '基础解系', value: directions.join(',\\quad ') })
      steps.push(
        `两个秩均为 $${rankA}$，小于未知量个数，故有无穷多解。自由变量取零得一个特解 $${point}$。`,
        `将常数列改为零，依次令一个自由变量为 $1$、其余为 $0$，得基础解系 $${directions.join(',\\quad ')}$。`,
        `通解为 $${general}$，其中 $${parameters.join(',')}\\in\\mathbb{R}$。`,
      )
      answerContent = `线性方程组：无穷多解，$${general}$，$${parameters.join(',')}\\in\\mathbb{R}$。`
    }
  } else {
    steps.push(`行最简形中有一行对应 $0=1$，且 $${facts[1].value}$，故方程组无解。`)
  }

  return variantWithSteps('linear_system', seed, { A, b, status, particular: particular?.map(qs) ?? null, basis: toRationalMatrix(basis) }, {
    stem: `设 $A=${toLatexMatrix(QA)}$，$b=${toLatexMatrix(toQMatrix(b.map((x) => [x])))}$。判断线性方程组 $Ax=b$ 的解的情况；若有解，求其通解．`,
    answer: { type: 'text', value: answerContent },
    answerContent,
    facts,
    steps,
  })
}

export function variantEigenpairs(seed: number) {
  const rng = createRng(`eigenpairs:${seed}`)
  const rows = rng.pick([
    [[1, 1, 1], [1, 1, 0], [1, 0, 1]],
    [[1, 1, 0], [1, 0, 1], [1, -1, 1]],
  ])
  const S = toQMatrix(rng.shuffle(rows).map((row) => {
    const sign = rng.pick([-1, 1])
    return row.map((x) => sign * x)
  }))
  const values = rng.shuffle([-2, -1, 0, 1, 2, 3]).slice(0, 3)
  const D = zeros(3, 3)
  const scale = rng.chance(0.25) ? q('1/2') : ONE
  values.forEach((x, i) => { D[i][i] = q(x) })
  const A = matScale(matMul(matMul(S, D), inverse(S)!), scale)
  const pairs = rationalEigenvalues(A).map((value) => {
    const reduced = matSub(A, matScale(identity(3), value))
    const vector = primitiveIntegerVector(nullspace(reduced)[0])
    return { value, vector, R: rref(reduced).R }
  })
  const factors = pairs.map(({ value }) => qIsZero(value) ? '\\lambda'
    : `(\\lambda${value.n < 0n ? '+' + qToLatex(qNeg(value)) : '-' + qToLatex(value)})`).join('')
  const polynomial = `|\\lambda E-A|=${factors}`
  const answerContent = `特征值与特征向量：${pairs.map(({ value, vector }) => `$\\lambda=${qToLatex(value)}$：$${vectorLatex(vector)}$`).join('；')}。`
  return variantWithSteps('eigenpairs', seed, {
    A: toRationalMatrix(A), pairs: pairs.map(({ value, vector }) => ({ value: qs(value), vector: vector.map(qs) })),
  }, {
    stem: `设 $A=${toLatexMatrix(A)}$。求矩阵 $A$ 的全部特征值，并分别求出每个特征值对应的一个特征向量．`,
    answer: { type: 'text', value: answerContent },
    answerContent,
    facts: [
      { name: '特征多项式', value: polynomial },
      ...pairs.map(({ value, R }) => ({ name: `$\\lambda=${qToLatex(value)}$ 对应的行最简形`, value: toLatexMatrix(R) })),
    ],
    steps: [
      `计算并分解特征多项式 $${polynomial}$。令其为零，得特征值 $${pairs.map(({ value }) => qToLatex(value)).join(',')}$。`,
      ...pairs.map(({ value, vector, R }) => `取 $\\lambda=${qToLatex(value)}$，将 $A-\\lambda E$ 化为行最简形 $${toLatexMatrix(R)}$，解 $(A-\\lambda E)x=0$ 可取非零向量 $${vectorLatex(vector)}$。`),
    ],
  })
}

export function variantVectorDependence(seed: number) {
  const rng = createRng(`vector_dependence:${seed}`)
  const dependent = rng.chance(0.5)
  const A = toQMatrix(shuffleColumns(rng, mixRows(rng, [
    [1, 0, rng.pick(SMALL_NONZERO)],
    [0, 1, rng.pick(SMALL_NONZERO)],
    [0, 0, dependent ? 0 : 1],
  ])))
  const vectors = transpose(A)
  const { R, rank } = rref(A)
  const reduced = toLatexMatrix(R)
  const result = rank === vectors.length ? '线性无关' : '线性相关'
  const facts = [
    { name: '列向量组成的矩阵', value: toLatexMatrix(A) },
    { name: '行最简形', value: reduced },
    { name: '秩', value: String(rank) },
  ]
  if (dependent) facts.push({ name: '齐次方程的一个非零解', value: vectorLatex(primitiveIntegerVector(nullspace(A)[0])) })
  return variantWithSteps('vector_dependence', seed, { vectors: toIntMatrix(vectors), dependent }, {
    stem: `设 ${vectors.map((v, i) => `$\\alpha_{${i + 1}}=${vectorLatex(v)}$`).join('，')}。判断向量组 $\\alpha_1,\\alpha_2,\\alpha_3$ 是否线性相关．`,
    answer: { type: 'text', value: result },
    answerContent: result,
    facts,
    steps: [
      `将各向量按列排成矩阵 $A=${toLatexMatrix(A)}$，用初等行变换化成行最简形。`,
      ...reductionText(rowReductionSteps(A), (M) => toLatexMatrix(M)),
      `矩阵的秩为 $${rank}$，${rank === vectors.length ? '等于' : '小于'}向量个数 $${vectors.length}$，故该向量组${result}。`,
    ],
  })
}
