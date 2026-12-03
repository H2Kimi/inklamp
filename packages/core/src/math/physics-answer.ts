import type { VerifyResult } from './verify.ts'
import { convertPhysicsUnit, readPhysicsQuantity } from './physics-units.ts'
import { variantWithSteps } from './variants.ts'

type Quantity = readonly [name: string, symbol: string, value: number, unit: string]
type SignificantDigits = 2 | 3
interface PhysicsProblem {
  stem: string
  quantities: Quantity[]
  facts: [name: string, value: string][]
  steps: string[]
  significantDigits?: SignificantDigits
}

/** 消去浮点尾数；题干和课堂中间结果使用可直接抄写的十进制数。 */
export function fmt(value: number, digits = 6): string {
  return String(Number(value.toPrecision(digits)))
}

const roundedFormats = {
  2: new Intl.NumberFormat('en', { minimumSignificantDigits: 2, maximumSignificantDigits: 2, useGrouping: false }),
  3: new Intl.NumberFormat('en', { minimumSignificantDigits: 3, maximumSignificantDigits: 3, useGrouping: false }),
}

function rounded(value: number, digits: SignificantDigits): string {
  // 先消去单位换算带来的二进制尾差，再按十进制四舍五入，例如 4.15 取两位得到 4.2。
  return roundedFormats[digits].format(Number(value.toPrecision(15)))
}

function line([name, symbol, value, unit]: Quantity, digits?: SignificantDigits, displayDigits = 15): string {
  return `${name} ${symbol}=${digits ? rounded(value, digits) : fmt(value, displayDigits)} ${unit}`
}

export function physicsVariant<F extends string, P extends object>(family: F, seed: number, params: P, problem: PhysicsProblem) {
  const { quantities, significantDigits } = problem
  const fields = quantities.map(([name, symbol, , unit]) => `${name} ${symbol}（${unit}）`)
  const precision = significantDigits ? `结果取 ${significantDigits} 位有效数字。` : ''
  const order = fields.length > 1 ? '各项按顺序用分号隔开，记得写单位。' : '记得写单位。'
  const value = quantities.map((q) => line(q, significantDigits)).join('；')
  const answerContent = quantities.map((q) => line(q, significantDigits, 6)).join('；')
  return variantWithSteps(family, seed, params, {
    stem: `${problem.stem}求${fields.join('、')}。${precision}${order}`,
    answer: { type: 'text', value: `物理量${significantDigits ? `（${significantDigits}位有效数字）` : ''}：${value}` },
    answerContent,
    facts: problem.facts.map(([name, result]) => ({ name, value: result, text: true })),
    steps: problem.steps,
  })
}

const title = /^物理量(?:[（(]([23])位有效数字[）)])?[:：]/
const splitItems = (text: string): string[] => text.trim().replace(/\$/g, '').replace(/\\[,;]/g, ' ')
  .replace(/[。.]\s*$/, '').split(/[;；,，、\n]+/).map((s) => s.trim()).filter(Boolean)
const labelKey = (name: string): string => name.normalize('NFKC').replace(/_\{(\w+)\}|_(\w)/g, '$1$2').replace(/\s+/g, '').replace(/ϕ/g, 'φ')

const standardField = /^([^\s=]+) ([^\s=]+)=(\S+) (\S+)$/

function readStandard(match: RegExpExecArray) {
  const [, name, symbol, number, unit] = match
  const value = Number(number)
  if (!Number.isFinite(value) || convertPhysicsUnit(value, unit, unit) === undefined) throw new Error('物理量标准答案的数值或单位不对')
  return { name, symbol, value, unit }
}

function close(actual: number, expected: number, digits?: SignificantDigits): boolean {
  if (!Number.isFinite(actual)) return false
  if (actual === expected) return true
  if (digits) return rounded(actual, digits) === rounded(expected, digits)
  // 只给浮点舍入留几个末位，不给微法、微秒等小量加固定的绝对容差。
  return Math.abs(actual - expected) <= Math.abs(expected) * (0.01 + 32 * Number.EPSILON)
}

/** 先识别物理母题自己的可读标题，普通文字和数学母题继续走各自的判法。 */
export function verifyPhysicsText(standard: string, input: string): VerifyResult | null {
  const marker = title.exec(standard)
  if (!marker) return null
  const digits = marker[1] === '2' ? 2 : marker[1] === '3' ? 3 : undefined
  const fields = splitItems(standard.slice(marker[0].length)).map((s) => standardField.exec(s))
  if (!fields.length || !fields.every((m) => m !== null)) return null
  const expected = fields.map(readStandard)
  const normalized = input.trim()
  const parts = splitItems(normalized.replace(title, '').replace(/^答[：:]\s*/, ''))
  if (parts.length !== expected.length) {
    return { ok: false, normalized, reason: `请填写${expected.map((q) => q.name).join('、')}，共 ${expected.length} 项` }
  }

  const result = new Map<string, string>()
  let missingUnit = false
  for (const [i, part] of parts.entries()) {
    const labelled = /^([^=:：＝]+?)\s*[=:：＝]\s*(.+)$/.exec(part)
    const key = labelled && labelKey(labelled[1])
    const field = key ? expected.find(({ name, symbol }) => [name, symbol, name + symbol].some((s) => labelKey(s) === key)) : expected[i]
    if (!field || result.has(field.symbol)) return { ok: false, normalized, reason: '物理量名称有重复或写错，请按题干顺序填写' }
    const quantity = readPhysicsQuantity(labelled?.[2] ?? part)
    if (!quantity) return { ok: false, normalized, reason: `请把${field.name}写成数值和单位`, unreadable: true }
    const actual = convertPhysicsUnit(quantity.value, quantity.unit || field.unit, field.unit)
    if (actual === undefined) return { ok: false, normalized, reason: `${field.name}的单位不对，应为 ${field.unit} 或可换算的单位` }
    if (!close(actual, field.value, digits)) {
      const signError = field.value !== 0 && close(-actual, field.value, digits)
      return { ok: false, normalized, reason: signError ? `${field.name}的符号反了` : `${field.name}的数值不对，请检查计算和单位换算` }
    }
    missingUnit ||= !quantity.unit
    result.set(field.symbol, `${field.symbol}=${fmt(actual, 15)} ${field.unit}`)
  }
  return { ok: true, normalized: expected.map((q) => result.get(q.symbol)).join('；'), ...(missingUnit ? { reason: '记得写单位' } : {}) }
}
