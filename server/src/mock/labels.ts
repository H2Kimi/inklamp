/**
 * 模拟卷给学生看的几句话：输入框的例子和规则、卷子名、来源说明。
 */
import type { AnswerSpec, mock } from '@exam/core'

/** 答案是一段文字的母题（M2-I）怎么填：给例子和规则；multi 为真时给多行输入框 */
const FAMILY_HINTS: Record<string, { placeholder: string; rule: string; multi?: true }> = {
  linear_system: { placeholder: '例：无穷多解，x = (1, 0, 2)^T + k(-1, 1, 0)^T', rule: '先写解的情况（唯一解、无穷多解、无解），有解再写通解；向量用括号，任意常数写 k 或 k1、k2', multi: true },
  eigenpairs: { placeholder: '例：λ=1: (1, 1, 1); λ=2: (1, 0, -1)', rule: '每个特征值写一组，冒号后写它对应的一个特征向量，组之间用分号隔开', multi: true },
  discrete_distribution: { placeholder: '例：P(X=-1)=1/2, P(X=0)=1/4, P(X=2)=1/4; E(X)=0; D(X)=3/2', rule: '先写每个取值的概率，再写 E(X) 和 D(X)（写 EX、DX 也行）', multi: true },
  vector_dependence: { placeholder: '线性相关 或 线性无关', rule: '' },
  classical_probability: { placeholder: '例：3/8', rule: '填概率，分数或小数都行' },
  conditional_probability: { placeholder: '例：P(A|B)=3/8', rule: '填概率，分数或小数都行' },
  total_probability: { placeholder: '例：0.035', rule: '填概率，分数或小数都行' },
  bayes: { placeholder: '例：5/8', rule: '填概率，分数或小数都行' },
  binomial_distribution: { placeholder: '例：40/243', rule: '填概率，分数或小数都行' },
  poisson_distribution: { placeholder: '例：2e^{-2}', rule: '保留 e，写成 2e^{-2} 或 2/e^2 都行' },
}

/** 母题的输入提示；没有专门提示的返回 null */
export function familyInputHint(family: string | undefined): { placeholder: string; rule: string; multi?: true } | null {
  return family ? FAMILY_HINTS[family] ?? null : null
}

/** 集合（事件）运算式的填空怎么填 */
export const SET_HINT = { placeholder: '例：A^c B^c ∪ C', rule: '补集写 A^c 或 Ā，交写 AB 或 A∩B，并写 ∪' }

/** 程序核对的题怎么填（和练习页的写法一致） */
export function inputHintFor(type: AnswerSpec['type']): { placeholder: string; rule: string } {
  switch (type) {
    case 'scalar':
      return { placeholder: '例：-282', rule: '填一个数，分数写 3/2' }
    case 'independent_set':
      return { placeholder: '例：a1, a2; a3 = -a1 + 2a2, a4 = a1 - a2', rule: '先写极大无关组，分号后写其余向量的表示，α 可以写成 a' }
    case 'vector_set':
      return { placeholder: '例：(1, 0, 2), (0, 1, -1)', rule: '每个向量用括号括起来' }
    case 'matrix':
      return { placeholder: '例：1, 2; 3, 4', rule: '每行用分号隔开，分数写 3/2' }
    default:
      return { placeholder: '', rule: '' }
  }
}

export const LENGTH_NAME: Record<mock.MockLength, string> = { full: '整套', half: '半套', quick: '快速小测' }

/** 「模拟卷 · 整套」 */
export const mockTitle = (length: mock.MockLength) => `模拟卷 · ${LENGTH_NAME[length]}`
