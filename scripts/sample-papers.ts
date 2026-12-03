/**
 * 示例课的三套示例卷：全部自编，不取任何学校的真题，不写学校、老师、卷号。
 * - 计算题里的矩阵方程、极大无关组、代数余子式三类用 core 的母题生成器出（固定 seed，答案由程序算）；
 * - 行列式、逆矩阵、方程组、特征值、二次型的计算题由下面的矩阵现算答案（math 内核）；
 * - 选择、填空题手写，答案写在 answer 里，能用程序核的在 sample-papers.test.ts 里核一遍。
 * 卷子渲染成 Markdown（像普通期末卷：选择 15、填空 15、计算 50、解答 20，共 100 分），由 sample-course.ts 上传后走真实分析流程。
 */
import { math } from '../packages/core/src/index.ts'

type Q = math.Q
type IntMat = number[][]

export interface SampleQuestion {
  /** Markdown + $LaTeX$，和普通试卷一样的写法 */
  stem: string
  /** 选择题选项（不带 A. 前缀） */
  options?: string[]
  /** 答案（Markdown + $LaTeX$）：选择题写字母，填空写结果，计算题写最后结果 */
  answer: string
}

export interface SampleSection {
  /** 例「一、单项选择题」 */
  title: string
  /** 例「（每小题 3 分，共 15 分）」 */
  note: string
  questions: SampleQuestion[]
}

export interface SamplePaper {
  /** 上传时的文件名 */
  fileName: string
  /** 卷头几行 */
  header: string[]
  sections: SampleSection[]
}

/* ============================== 工具 ============================== */

const Qm = (M: IntMat): Q[][] => math.toQMatrix(M)
const pm = (M: IntMat | Q[][], env: 'pmatrix' | 'vmatrix' = 'pmatrix'): string =>
  math.toLatexMatrix(typeof M[0][0] === 'number' ? Qm(M as IntMat) : (M as Q[][]), env)
const num = (x: Q): string => math.qToLatex(x)
/** 列向量 (a,b,c)^T */
const col = (v: readonly Q[]): string => `(${v.map(num).join(',')})^T`
/** 基础解系里的向量：自由变量取 1 的那组本来就是整数时原样用，否则化成互素的整数 */
const intVec = (v: Q[]): Q[] => (v.every(math.qIsInt) ? v : math.primitiveIntegerVector(v))
/** 标准形的一项：系数 1 不写 */
const sq = (c: Q, i: number): string => `${math.qEq(c, math.q(1)) ? '' : math.qEq(c, math.q(-1)) ? '-' : num(c)}y_${i + 1}^2`

/** 方程组 $\begin{cases}…\end{cases}$ */
function system(A: IntMat, b?: number[]): string {
  const rows = A.map((row, i) => {
    let s = ''
    row.forEach((c, j) => {
      if (c === 0) return
      const x = `x_${j + 1}`
      const abs = Math.abs(c)
      const coef = abs === 1 ? '' : String(abs)
      s += s === '' ? `${c < 0 ? '-' : ''}${coef}${x}` : `${c < 0 ? '-' : '+'}${coef}${x}`
    })
    return `${s}=${b ? b[i] : 0}`
  })
  return `\\begin{cases}${rows.join('\\\\')}\\end{cases}`
}

/** 二次型 f 的写法（对称矩阵 → 平方项 + 交叉项） */
function quadForm(A: IntMat): string {
  const n = A.length
  const terms: string[] = []
  for (let i = 0; i < n; i++) {
    const c = A[i][i]
    if (c !== 0) terms.push(`${c === 1 ? '' : c === -1 ? '-' : c}x_${i + 1}^2`)
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const c = 2 * A[i][j]
      if (c !== 0) terms.push(`${c === 1 ? '' : c === -1 ? '-' : c}x_${i + 1}x_${j + 1}`)
    }
  }
  return terms.join('+').replace(/\+-/g, '-')
}

/** 母题变式：题干照生成器的写法，答案用程序算的 */
function family(kind: 'matrix_equation' | 'max_independent_set' | 'cofactor_combination', seed: number): SampleQuestion {
  const f = math.variantFamily(kind)!
  const v = f.make(seed)
  const answer = v.answer.type === 'independent_set' ? (v.answer.value ?? '') : (v.params as { answerContent: string }).answerContent
  return { stem: v.stem, answer }
}

/** 计算行列式 */
function determinant(M: IntMat): SampleQuestion {
  return { stem: `计算行列式$D=${pm(M, 'vmatrix')}$．`, answer: `$D=${num(math.det(Qm(M)))}$` }
}

/** 求逆矩阵（行列式不为 0） */
function inverseQ(M: IntMat): SampleQuestion {
  const inv = math.inverse(Qm(M))
  if (!inv) throw new Error('示例卷：逆矩阵题的矩阵不可逆')
  return { stem: `设$A=${pm(M)}$，求$A^{-1}$．`, answer: `$A^{-1}=${pm(inv)}$` }
}

/** 齐次方程组的基础解系 */
function homogeneous(A: IntMat): SampleQuestion {
  const basis = math.nullspace(Qm(A)).map(intVec)
  const names = basis.map((_, i) => `\\xi_${i + 1}`)
  const general = names.map((x, i) => `k_${i + 1}${x}`).join('+')
  return {
    stem: `求齐次线性方程组$${system(A)}$的基础解系与通解．`,
    answer: `基础解系 ${basis.map((v, i) => `$${names[i]}=${col(v)}$`).join('，')}；通解 $x=${general}$（$k_i$ 为任意常数）`,
  }
}

/** 非齐次方程组的通解（有无穷多解） */
function nonHomogeneous(A: IntMat, b: number[]): SampleQuestion {
  const aug = Qm(A.map((r, i) => [...r, b[i]]))
  const { R, pivots } = math.rref(aug)
  const n = A[0].length
  if (pivots.includes(n)) throw new Error('示例卷：非齐次方程组无解')
  const particular: Q[] = Array.from({ length: n }, () => math.q(0))
  pivots.forEach((p, i) => (particular[p] = R[i][n]))
  const basis = math.nullspace(Qm(A)).map(intVec)
  return {
    stem: `求线性方程组$${system(A, b)}$的通解．`,
    answer: `$x=${col(particular)}+${basis.map((v, i) => `k_${i + 1}${col(v)}`).join('+')}$（$k_i$ 为任意常数）`,
  }
}

/** 特征值、特征向量与相似对角化 */
function eigen(M: IntMat): SampleQuestion {
  const vals = math.rationalEigenvalues(Qm(M))
  const distinct = [...new Map(vals.map((v) => [num(v), v])).values()]
  const parts = distinct.map((lam) => {
    const vecs = math.nullspace(math.matSub(math.matScale(math.identity(M.length), lam), Qm(M))).map(intVec)
    return `$\\lambda=${num(lam)}$：${vecs.map((v) => `$${col(v)}$`).join('，')}`
  })
  const total = distinct.reduce((n, lam) => n + math.nullspace(math.matSub(math.matScale(math.identity(M.length), lam), Qm(M))).length, 0)
  return {
    stem: `设$A=${pm(M)}$，求$A$的特征值和特征向量；$A$能否相似对角化？若能，求可逆矩阵$P$，使$P^{-1}AP$为对角矩阵．`,
    answer: `特征值 ${vals.map(num).join('，')}；特征向量（各取一组）${parts.join('；')}；${total === M.length ? '能相似对角化，P 由上面的特征向量按列排成' : '不能相似对角化'}`,
  }
}

/** 正交变换化二次型为标准形（对称矩阵、特征值互不相同） */
function quadratic(M: IntMat): SampleQuestion {
  const vals = math.rationalEigenvalues(Qm(M))
  return {
    stem: `已知二次型$f(x_1,x_2,x_3)=${quadForm(M)}$，求一个正交变换$x=Qy$，把$f$化为标准形．`,
    answer: `$f$ 的矩阵特征值为 ${vals.map(num).join('，')}；标准形 $f=${vals.map(sq).join('+').replace(/\+-/g, '-')}$（$Q$ 的列是对应的单位特征向量）`,
  }
}

const choice = (stem: string, options: string[], answer: string): SampleQuestion => ({ stem, options, answer })
const blank = (stem: string, answer: string): SampleQuestion => ({ stem, answer })

/* ============================== 三套示例卷 ============================== */

/** 母题用的 seed（答案由程序算；改了 seed 要重新生成示例课） */
export const FAMILY_SEEDS = {
  paper1: { cofactor: 202, matrixEquation: 202, independentSet: 303 },
  paper2: { cofactor: 101, matrixEquation: 303 },
  paper3: { matrixEquation: 505, independentSet: 404 },
} as const

/** 计算题、解答题用的矩阵（测试里用它们核答案） */
export const MATRICES = {
  det1: [[1, 2, 0, 1], [2, 1, 1, 0], [0, 1, 3, 2], [1, 0, 2, 1]],
  det2: [[2, 1, 0, 3], [1, 0, 1, 2], [0, 3, 1, 1], [1, 2, 2, 0]],
  det3: [[4, 1, 1, 1], [1, 4, 1, 1], [1, 1, 4, 1], [1, 1, 1, 4]],
  homogeneous1: [[1, 1, -1, 2], [2, 3, 1, 1], [1, 2, 2, -1]],
  nonHomogeneous3: { A: [[1, -1, 2, 1], [2, -1, 1, 2], [1, 0, -1, 1]], b: [1, 3, 2] },
  inverse2: [[1, 2, 0], [0, 1, 1], [1, 2, 1]],
  inverse3: [[2, 1, 0], [1, 1, 1], [0, 1, 3]],
  eigen2: [[2, 0, 0], [1, 2, -1], [1, 0, 1]],
  quadratic1: [[2, 0, -1], [0, 2, 1], [-1, 1, 3]],
  quadratic3: [[3, -1, 0], [-1, 4, 1], [0, 1, 3]],
} satisfies Record<string, IntMat | { A: IntMat; b: number[] }>

const header = (term: string) => [
  '线性代数（示例）期末考试试卷',
  `${term}　考试形式：闭卷　考试时间：120 分钟　满分：100 分`,
]

const CHOICE = { title: '一、单项选择题', note: '（每小题 3 分，共 15 分）' }
const BLANK = { title: '二、填空题', note: '（每小题 3 分，共 15 分）' }
const CALC = { title: '三、计算题', note: '（每小题 10 分，共 50 分）' }
const SOLVE = { title: '四、解答题', note: '（本题 20 分）' }

export const SAMPLE_PAPERS: SamplePaper[] = [
  {
    fileName: '示例卷-2022-2023.md',
    header: header('2022—2023 学年第一学期'),
    sections: [
      {
        ...CHOICE,
        questions: [
          choice('设$A$为 3 阶方阵，且$|A|=3$，则$|2A|=$（ ）', ['$6$', '$18$', '$24$', '$54$'], 'C'),
          choice('设$A$为$4\\times 5$矩阵，且$R(A)=3$，则齐次线性方程组$Ax=0$的基础解系中所含向量的个数为（ ）', ['$1$', '$2$', '$3$', '$5$'], 'B'),
          choice('向量组$\\alpha_1,\\alpha_2,\\alpha_3$线性无关的充分必要条件是（ ）', [
            '$\\alpha_1,\\alpha_2,\\alpha_3$都不是零向量',
            '$\\alpha_1,\\alpha_2,\\alpha_3$中任意两个向量的对应分量不成比例',
            '$\\alpha_1,\\alpha_2,\\alpha_3$中任意一个向量都不能由其余两个向量线性表示',
            '$\\alpha_1,\\alpha_2,\\alpha_3$中有一部分向量线性无关',
          ], 'C'),
          choice('设$\\lambda=2$是方阵$A$的一个特征值，则$A^2+E$必有特征值（ ）', ['$3$', '$4$', '$5$', '$9$'], 'C'),
          choice('二次型$f(x_1,x_2,x_3)=2x_1^2+x_2^2+x_3^2+2tx_1x_2$正定，则$t$的取值范围是（ ）', [
            '$t>0$', '$-\\sqrt{2}<t<\\sqrt{2}$', '$-1<t<1$', '$t<2$',
          ], 'B'),
        ],
      },
      {
        ...BLANK,
        questions: [
          blank('行列式$\\begin{vmatrix}2&1\\\\-3&4\\end{vmatrix}=$____．', '$11$'),
          blank('设$A$为 3 阶方阵，$|A|=2$，$A^*$为$A$的伴随矩阵，则$|A^*|=$____．', '$4$'),
          blank('设$A=\\begin{pmatrix}2&5\\\\1&3\\end{pmatrix}$，则$A^{-1}=$____．', '$\\begin{pmatrix}3&-5\\\\-1&2\\end{pmatrix}$'),
          blank('设向量$\\alpha=(1,-2,2)^T$，则$\\alpha$的长度$\\|\\alpha\\|=$____．', '$3$'),
          blank('设 3 阶矩阵$A$的特征值为$1,2,3$，则$|A|=$____．', '$6$'),
        ],
      },
      {
        ...CALC,
        questions: [
          determinant(MATRICES.det1),
          family('cofactor_combination', FAMILY_SEEDS.paper1.cofactor),
          family('matrix_equation', FAMILY_SEEDS.paper1.matrixEquation),
          family('max_independent_set', FAMILY_SEEDS.paper1.independentSet),
          homogeneous(MATRICES.homogeneous1),
        ],
      },
      { ...SOLVE, questions: [quadratic(MATRICES.quadratic1)] },
    ],
  },
  {
    fileName: '示例卷-2023-2024.md',
    header: header('2023—2024 学年第一学期'),
    sections: [
      {
        ...CHOICE,
        questions: [
          choice('设$A,B$均为$n$阶方阵，则下列结论正确的是（ ）', [
            '$(A+B)^2=A^2+2AB+B^2$', '$|A+B|=|A|+|B|$', '$|AB|=|BA|$', '$AB=BA$',
          ], 'C'),
          choice('设$A$为 3 阶矩阵，交换$A$的第 1 行与第 2 行得到矩阵$B$，若$|A|=5$，则$|B|=$（ ）', ['$5$', '$-5$', '$10$', '$0$'], 'B'),
          choice('设$A$为$m\\times n$矩阵，则非齐次线性方程组$Ax=b$有无穷多解的充分必要条件是（ ）', [
            '$R(A)=m$', '$R(A)<n$', '$R(A)=R(A,b)<n$', '$R(A)=R(A,b)=n$',
          ], 'C'),
          choice('设 3 阶矩阵$A$的特征值为$1,-1,2$，则下列矩阵中可逆的是（ ）', ['$A-E$', '$A+E$', '$A-2E$', '$A+2E$'], 'D'),
          choice('若向量组$\\alpha_1=(1,0,1)^T$，$\\alpha_2=(0,1,1)^T$，$\\alpha_3=(1,1,t)^T$线性相关，则$t=$（ ）', ['$0$', '$1$', '$2$', '$3$'], 'C'),
        ],
      },
      {
        ...BLANK,
        questions: [
          blank('设$A=\\begin{pmatrix}1&2\\\\0&1\\end{pmatrix}$，则$A^3=$____．', '$\\begin{pmatrix}1&6\\\\0&1\\end{pmatrix}$'),
          blank('设$A$为 3 阶方阵，$|A|=-2$，则$|3A^{-1}|=$____．', '$-\\dfrac{27}{2}$'),
          blank('矩阵$\\begin{pmatrix}1&2&3\\\\2&4&6\\\\1&0&1\\end{pmatrix}$的秩为____．', '$2$'),
          blank('齐次线性方程组$x_1+x_2+x_3=0$的基础解系中含____个向量．', '$2$'),
          blank('设 2 阶矩阵$A$的特征值为$2$和$3$，则$|A^2-A|=$____．', '$12$'),
        ],
      },
      {
        ...CALC,
        questions: [
          determinant(MATRICES.det2),
          family('cofactor_combination', FAMILY_SEEDS.paper2.cofactor),
          family('matrix_equation', FAMILY_SEEDS.paper2.matrixEquation),
          inverseQ(MATRICES.inverse2),
          {
            stem: '设线性方程组$\\begin{cases}x_1+x_2+x_3=1\\\\x_1+2x_2+3x_3=2\\\\2x_1+3x_2+ax_3=b\\end{cases}$，问$a,b$取何值时，方程组无解、有唯一解、有无穷多解？在有无穷多解时求出通解．',
            answer: '$a\\ne4$ 时有唯一解；$a=4,\\ b\\ne3$ 时无解；$a=4,\\ b=3$ 时有无穷多解，通解 $x=(0,1,0)^T+k(1,-2,1)^T$（$k$ 为任意常数）',
          },
        ],
      },
      { ...SOLVE, questions: [eigen(MATRICES.eigen2)] },
    ],
  },
  {
    fileName: '示例卷-2024-2025.md',
    header: header('2024—2025 学年第一学期'),
    sections: [
      {
        ...CHOICE,
        questions: [
          choice('设$A$为 3 阶方阵，且$|A|=2$，则$|-A|=$（ ）', ['$2$', '$-2$', '$6$', '$-6$'], 'B'),
          choice('设$A$为$n$阶可逆矩阵，则下列结论不正确的是（ ）', [
            '$(A^{-1})^{-1}=A$', '$(A^T)^{-1}=(A^{-1})^T$', '$|A^{-1}|=\\dfrac{1}{|A|}$', '$(2A)^{-1}=2A^{-1}$',
          ], 'D'),
          choice('设向量组$\\alpha_1,\\alpha_2,\\alpha_3$线性无关，则下列向量组线性相关的是（ ）', [
            '$\\alpha_1+\\alpha_2,\\ \\alpha_2+\\alpha_3,\\ \\alpha_3+\\alpha_1$',
            '$\\alpha_1-\\alpha_2,\\ \\alpha_2-\\alpha_3,\\ \\alpha_3-\\alpha_1$',
            '$\\alpha_1,\\ \\alpha_1+\\alpha_2,\\ \\alpha_1+\\alpha_2+\\alpha_3$',
            '$\\alpha_1+2\\alpha_2,\\ \\alpha_2,\\ \\alpha_3$',
          ], 'B'),
          choice('设$n$阶矩阵$A$与$B$相似，则下列结论错误的是（ ）', [
            '$|A|=|B|$', '$A$与$B$有相同的特征值', '$R(A)=R(B)$', '$A$与$B$有相同的特征向量',
          ], 'D'),
          choice('设矩阵$\\begin{pmatrix}1&2&-1\\\\2&4&a\\end{pmatrix}$的秩为$1$，则$a=$（ ）', ['$-2$', '$-1$', '$1$', '$2$'], 'A'),
        ],
      },
      {
        ...BLANK,
        questions: [
          blank('行列式$\\begin{vmatrix}1&0&2\\\\0&3&0\\\\4&0&5\\end{vmatrix}=$____．', '$-9$'),
          blank('设$A=\\begin{pmatrix}3&1\\\\5&2\\end{pmatrix}$，则$A^{-1}=$____．', '$\\begin{pmatrix}2&-1\\\\-5&3\\end{pmatrix}$'),
          blank('二次型$f(x_1,x_2,x_3)=x_1^2-2x_1x_2+3x_2^2+4x_2x_3$的矩阵为____．', '$\\begin{pmatrix}1&-1&0\\\\-1&3&2\\\\0&2&0\\end{pmatrix}$'),
          blank('设$A$为 4 阶方阵，且$R(A)=2$，$A^*$为$A$的伴随矩阵，则$R(A^*)=$____．', '$0$'),
          blank('设 3 阶矩阵$A$的特征值为$1,2,-1$，则$|A^2+E|=$____．', '$20$'),
        ],
      },
      {
        ...CALC,
        questions: [
          determinant(MATRICES.det3),
          family('matrix_equation', FAMILY_SEEDS.paper3.matrixEquation),
          family('max_independent_set', FAMILY_SEEDS.paper3.independentSet),
          nonHomogeneous(MATRICES.nonHomogeneous3.A, MATRICES.nonHomogeneous3.b),
          inverseQ(MATRICES.inverse3),
        ],
      },
      { ...SOLVE, questions: [quadratic(MATRICES.quadratic3)] },
    ],
  },
]

/** 一套卷子的 Markdown（和普通期末卷一样：卷头、大题标题带分值说明、题号、选项另起一行） */
export function paperMarkdown(p: SamplePaper): string {
  const out: string[] = [`# ${p.header[0]}`, '', ...p.header.slice(1), '']
  for (const s of p.sections) {
    out.push(`## ${s.title}${s.note}`, '')
    s.questions.forEach((q, i) => {
      out.push(`${i + 1}. ${q.stem}`, '')
      if (q.options) out.push(q.options.map((o, j) => `${'ABCD'[j]}. ${o}`).join('　　'), '')
    })
  }
  return out.join('\n')
}

/** 一套卷的总分（按大题说明算） */
export function paperTotal(p: SamplePaper): number {
  return p.sections.reduce((n, s) => {
    const per = /每小题\s*(\d+)\s*分/.exec(s.note)
    const all = /本题\s*(\d+)\s*分/.exec(s.note)
    return n + (per ? Number(per[1]) * s.questions.length : all ? Number(all[1]) : 0)
  }, 0)
}
