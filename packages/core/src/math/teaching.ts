/** 课堂拆步只读母题已经算出的量。每一步仍用练习页的核对器。 */
import type { AnswerSpec } from '../types.ts'
import { scalarFields } from '../steps/input.ts'
import { type VariantFamilyId } from './families.ts'
import { cofactorCore, exampleSteps } from './steps.ts'
import { variantDerivative } from './variants-calculus.ts'
import { parseMatrixInput } from './parse.ts'
import { variantCofactorCombination } from './variants.ts'
import { q, qMul, qs } from './rational.ts'
import { calculusAnswer } from './verify-calculus.ts'
import { verifyAnswer } from './verify.ts'

export interface TeachingStep {
  stem: string
  answer: AnswerSpec
}

const numberStep = (stem: string, value: string | number): TeachingStep => ({ stem, answer: { type: 'scalar', value: String(value) } })
const rhs = (value: string) => value.split('=').at(-1)!.trim()

/** 同一母题和 seed 得到同一组小题；空数组交给课堂的固定答案小题。 */
export function splitVariant(family: VariantFamilyId, seed: number): TeachingStep[] {
  if (family === 'cofactor_combination') {
    const { D, rowNo, coeffs } = variantCofactorCombination(seed).params
    const col = coeffs.findIndex((v, j) => j > 0 && v !== 0) + 1 || 1
    const sign = (rowNo + col) % 2 ? -1 : 1
    const c = cofactorCore(D, rowNo - 1, coeffs).cofactors[col - 1]
    const index = `${rowNo}${col}`
    return [
      numberStep(`只看位置。$A_{${index}}$ 前的符号因子 $(-1)^{i+j}$ 是多少？填 1 或 −1。`, sign),
      numberStep(`划掉第 ${rowNo} 行、第 ${col} 列，剩下的小行列式 $M_{${index}}$ 的值是多少？`, qs(qMul(c, q(sign)))),
      numberStep(`把符号和余子式合起来，$A_{${index}}$ 等于多少？`, qs(c)),
    ]
  }
  const ex = exampleSteps(family, seed)
  if (family === 'matrix_equation') {
    const [, matrix, determinant] = ex.facts
    return [
      { stem: `先移项。写出 $X$ 左边的系数矩阵 $${matrix.name}$。`, answer: { type: 'matrix', rows: parseRows(matrix.value) } },
      numberStep(`再判断能否求逆。系数矩阵的行列式 $${determinant.name}$ 等于多少？`, determinant.value),
    ]
  }
  if (family === 'max_independent_set') return [
    { stem: '把题里的向量按列排好，只写矩阵的行最简形。', answer: { type: 'matrix', rows: parseRows(ex.facts[1].value) } },
    numberStep('数一数主元，这个向量组的秩是多少？', ex.facts[2].value),
  ]
  if (['classical_probability', 'conditional_probability', 'total_probability', 'bayes', 'binomial_distribution', 'poisson_distribution'].includes(family)) {
    return ex.facts.slice(0, family === 'bayes' ? 3 : 2).map(f => numberStep(`先单独算「${f.name}」。结果是多少？`, rhs(f.value)))
  }
  if (family === 'definite_integral') {
    const primitive = ex.facts.find(f => f.name === '一个原函数')!.value
    const ends = ex.facts.find(f => f.name === '原函数的端点值')!.value
    return ends.split(',\\quad ').map(eq => ({
      stem: `取原函数 $${primitive}$。只求 $${eq.split('=')[0]}$ 的值。`,
      answer: calculusAnswer({ kind: 'definite_integral', formula: rhs(eq) }).answer,
    }))
  }
  if (family === 'derivative') {
    const p = variantDerivative(seed).params
    const methods: Record<string, string> = { polynomial: 'A', power: 'A', product: 'B', quotient: 'C', chain_trig: 'D', chain_log: 'D', chain_arctan: 'D', second: 'A' }
    const method = methods[p.template]
    const steps: TeachingStep[] = [{
      stem: '看最外层的运算。先用哪条法则？A 逐项求导，B 乘积法则，C 商法则，D 链式法则。填字母。',
      answer: { type: 'choice', keys: [method] },
    }]
    const inner = ex.facts.find(f => /内层函数及其导数|分别求导|三角项的内层/.test(f.name))
    if (inner) {
      const parts = inner.value.split(',\\quad ')
      const definition = ex.facts.find(f => f.name === '两个函数')?.value.split(',\\quad ')[0] ?? parts[0]
      const slope = parts.find(part => part.startsWith("u'="))!
      steps.push({ stem: `只看 $${definition}$。求 $u'$。`, answer: calculusAnswer({ kind: 'derivative', formula: rhs(slope) }).answer })
    } else {
      const exponent = /x\s*\^\s*\(?\s*([\d.]+(?:\s*\/\s*2)?)/.exec(p.expression)?.[1]?.replace(/\s/g, '')
      if (exponent) steps.push(numberStep(`只看第一项 $x^{${exponent}}$。求导时要把哪个指数乘到前面？`, exponent))
    }
    return steps
  }
  return []
}

const parseRows = (value: string) => parseMatrixInput(value).map(row => row.map(qs))

export interface CheckedPart { label: string; correct: boolean }

const separateFields: Record<string, string[]> = {
  子网地址: ['网络地址', '广播地址', '可用主机数'],
  机器码: ['原码', '反码', '补码'],
  调度均值: ['平均周转时间', '平均带权周转时间'],
  缺页统计: ['缺页次数', '缺页率'],
}

/** 独立字段逐问核对，沿用原题的单位、精度、等价写法。相互制约的答案仍由整题核对器判断。 */
export function checkVariantParts(spec: AnswerSpec, input: string): CheckedPart[] | undefined {
  if (spec.type !== 'text') return
  const tagged = /^步骤题·([^：\n]+)：([^\n]+)/.exec(spec.value)
  if (tagged && Object.hasOwn(separateFields, tagged[1])) {
    const labels = separateFields[tagged[1]]
    const standard = scalarFields(tagged[2], labels)!
    const got = scalarFields(input, labels) ?? partialFields(input, labels)
    return labels.map((label, i) => ({
      label, correct: !!got[i] && verifyAnswer(spec, standard.map((v, j) => j === i ? got[i] : v).join('；')).ok,
    }))
  }
  const physics = /^(物理量(?:（[23]位有效数字）)?：)(.+)/.exec(spec.value)
  if (physics) {
    const standards = physics[2].split('；')
    if (standards.length < 2) return
    const labels = standards.map(s => s.split(' ')[0])
    const supplied = input.split(/[;；,，、\n]/).map(s => s.trim())
    return standards.map((v, i) => {
      const item = { type: 'text' as const, value: physics[1] + v }
      const correct = supplied.some((s, j) => (j === i || /[=:：]/.test(s)) && verifyAnswer(item, s).ok)
      return { label: labels[i], correct }
    })
  }
}

function partialFields(input: string, labels: string[]): string[] {
  const values = input.normalize('NFKC').split(/[;,、\n]/)
  return labels.map((label, i) => {
    const named = values.map(v => v.split(/[=:]/)).filter(parts => parts.length === 2 && parts[0].trim() === label)
    return named.length === 1 ? named[0][1].trim() : values[i] && !/[=:]/.test(values[i]) ? values[i].trim() : ''
  })
}

/** 已经在做单步仍累计错三次，先认一个更基础的量，再回到卡住的那一步。 */
export function prerequisiteStep(family: VariantFamilyId, seed: number): TeachingStep | null {
  if (family === 'cofactor_combination') {
    const { rowNo } = variantCofactorCombination(seed).params
    return numberStep(`只认下标。$A_{${rowNo}2}$ 对应的是第几行？`, rowNo)
  }
  if (family === 'matrix_equation') return numberStep('单位矩阵的主对角元素是多少？', 1)
  if (family === 'max_independent_set') return numberStep('数主元前先看行：全零的一行有几个主元？', 0)
  if (['bayes', 'conditional_probability', 'total_probability', 'binomial_distribution', 'classical_probability', 'poisson_distribution'].includes(family))
    return numberStep('先看概率的范围：必然事件的概率等于多少？', 1)
  if (family === 'derivative') return numberStep('先单独求导：常数项的导数是多少？', 0)
  if (family === 'definite_integral') return { stem: '用原函数算定积分，先代上限还是下限再减另一项？填「上限」或「下限」。', answer: { type: 'text', value: '上限' } }
  return null
}
