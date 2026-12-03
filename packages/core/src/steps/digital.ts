import { createRng } from '../math/random.ts'
import { clean, fields, scalarFields, singleValue } from './input.ts'
import { stepVariant } from './variant.ts'

const baseNames: Record<number, string> = { 2: '二', 8: '八', 10: '十', 16: '十六' }

export function variantRadixConversion(seed: number) {
  const rng = createRng(`radix_conversion:${seed}`)
  const [from, to] = rng.shuffle([2, 8, 10, 16])
  const value = rng.int(17, 1023), given = value.toString(from).toUpperCase()
  const solution = value.toString(to).toUpperCase()
  const expansion = [...given].map((c, i) => `${parseInt(c, from)}×${from}^${given.length - i - 1}`).join(' + ')
  const divisions = []
  for (let n = value; n; n = Math.floor(n / to)) divisions.push(`${n} ÷ ${to} 商 ${Math.floor(n / to)} 余 ${n % to}`)
  return stepVariant('radix_conversion', seed, { from, to, given }, {
    stem: `进制转换。把${baseNames[from]}进制整数 ${given} 写成${baseNames[to]}进制。`,
    rule: '进制数', solution, context: String(to),
    facts: [['十进制值', String(value)], ['从低位到高位的余数', [...solution].reverse().join('、')]],
    steps: [`按位权展开，${expansion} = ${value}。`, divisions.join('；') + '。', `从最后一次除法往回读余数，得到 ${solution}。`],
  })
}

export function checkRadix(standard: string, input: string, context: string): string | undefined {
  const base = Number(context)
  let s = clean(input).toUpperCase().replace(/\s/g, '')
  const annotated = /^\(([0-9A-F]+)\)_?(\d+)$/.exec(s)
  if (annotated && Number(annotated[2]) === base) s = annotated[1]
  const prefix: Record<number, string> = { 2: '0B', 8: '0O', 16: '0X' }
  const suffix: Record<number, string[]> = { 2: ['B'], 8: ['O', 'Q'], 10: ['D'], 16: ['H'] }
  if (prefix[base] && s.startsWith(prefix[base])) s = s.slice(2)
  if (suffix[base]?.includes(s.slice(-1))) s = s.slice(0, -1)
  s = s.replace(/^0+(?=.)/, '')
  if (s !== standard) return '按题目要求的进制填写各位数字。'
}

export function variantSignedEncoding(seed: number) {
  const rng = createRng(`signed_encoding:${seed}`)
  const width = rng.pick([6, 8, 12]), limit = 2 ** (width - 1)
  const value = rng.int(1, limit - 1) * rng.pick([-1, 1])
  const bits = (n: number) => n.toString(2).padStart(width, '0')
  const mag = Math.abs(value), negative = value < 0
  const signMag = bits(negative ? limit + mag : mag)
  const ones = bits(negative ? 2 * limit - 1 - mag : mag)
  const twos = bits(negative ? 2 * limit - mag : mag)
  return stepVariant('signed_encoding', seed, { width, value }, {
    stem: `用 ${width} 位表示十进制整数 ${value}，最高位是符号位。依次写原码、反码和补码，用分号隔开，保留前导零。`,
    rule: '机器码', solution: `原码=${signMag}；反码=${ones}；补码=${twos}`,
    facts: [['符号位', signMag[0]], ['绝对值的数值位', signMag.slice(1)]],
    steps: [`符号位写 ${signMag[0]}，绝对值补齐 ${width - 1} 位，合得原码 ${signMag}。`,
      negative ? `保留符号位，其余位取反得 ${ones}。反码加一得 ${twos}。` : `正数的三种机器码相同，都写 ${signMag}。`],
  })
}

export function checkSigned(standard: string, input: string): string | undefined {
  const names = ['原码', '反码', '补码'], want = fields(standard, names)!
  const got = scalarFields(input, names)
  if (!got) return '请填原码、反码、补码三项。'
  const i = got.findIndex((s, i) => s.replace(/\s/g, '') !== want[i])
  if (i >= 0) return `请检查${names[i]}的符号位和总位数。`
}

// 第 m 位对应按 ABC 看作二进制数的第 m 行。布尔运算同时作用于八行。
const variables: Record<string, number> = { A: 240, B: 204, C: 170, '0': 0, '1': 255 }

function truthMask(expression: string): number | undefined {
  const s = clean(expression).toUpperCase().replace(/^F\s*=\s*/, '')
    .replace(/\bAND\b|&&/g, '*').replace(/\bOR\b|\|\|/g, '+').replace(/\bNOT\b/g, '!')
    .replace(/([ABC])\u0305/g, "$1'").replace(/\s/g, '')
    .replace(/[¬~非]/g, '!').replace(/[·⋅∧&与]/g, '*').replace(/[∨|或]/g, '+')
  if (!s.length || s.length > 256 || /[^ABC01!'+*()]/.test(s)) return
  let pos = 0
  function factor(): number {
    if (s[pos] === '!') { pos++; return ~factor() & 255 }
    let value: number
    if (s[pos] === '(') {
      pos++
      value = sum()
      if (s[pos++] !== ')') throw new Error('括号未配对')
    } else {
      const literal = s[pos++]
      if (!Object.hasOwn(variables, literal)) throw new Error('缺少变量')
      value = variables[literal]
    }
    while (s[pos] === "'") { value ^= 255; pos++ }
    return value
  }
  function product(): number {
    let value = factor()
    while (pos < s.length && (s[pos] === '*' || /[ABC01!(]/.test(s[pos]))) {
      if (s[pos] === '*') pos++
      value &= factor()
    }
    return value
  }
  function sum(): number {
    let value = product()
    while (s[pos] === '+') { pos++; value |= product() }
    return value
  }
  try {
    const value = sum()
    if (pos === s.length) return value
  } catch { return }
}

function minterms(mask: number): number[] {
  return Array.from({ length: 8 }, (_, i) => i).filter(i => (mask & (1 << i)) !== 0)
}

export function variantTruthTable(seed: number) {
  const rng = createRng(`truth_table:${seed}`)
  const [a, b, c] = rng.shuffle(['A', 'B', 'C']).map(v => rng.chance(0.5) ? v + "'" : v)
  const notA = a.endsWith("'") ? a[0] : a + "'"
  const formula = rng.pick([`(${a}+${b})${c}`, `${a}${b}+${c}`, `(${a}+${b})(${c}+${notA})`, `${c}(${a}${b})'`])
  const mask = truthMask(formula)!
  const rows = Array.from({ length: 8 }, (_, i) => (mask >> i) & 1)
  return stepVariant('truth_table', seed, { formula }, {
    stem: `填写逻辑真值表。F=${formula}，撇号表示取反，相邻表示与，加号表示或。按 ABC 从 000 到 111 的顺序写出 F 列的八个值。`,
    rule: '真值列', solution: rows.join(''),
    facts: [['输出为 1 的行号（从 0 起）', minterms(mask).join('、')]],
    steps: ['把 ABC 依次取为 000、001、010、011、100、101、110、111。每行先算括号和取反，再算与、或。',
      rows.map((v, i) => `${i.toString(2).padStart(3, '0')} 得 ${v}`).join('；') + '。'],
  })
}

export function checkTruth(standard: string, input: string): string | undefined {
  if (singleValue(input, 'F').replace(/[\s,、;]/g, '') !== standard) return '对照从 000 到 111 的八行检查输出。'
}

/** 枚举三个变量的全部积项，然后按「项数、文字总数」为每组已覆盖的最小项找最优解。 */
function minimalSop(mask: number): string[] {
  const terms: { bits: number; text: string; literals: number }[] = []
  for (const a of ['', 'A', "A'"]) for (const b of ['', 'B', "B'"]) for (const c of ['', 'C', "C'"]) {
    const text = a + b + c
    if (!text) continue
    const bits = truthMask(text)!
    if ((bits & mask) === bits) terms.push({ bits, text, literals: [a, b, c].filter(Boolean).length })
  }
  const best = new Map<number, { cost: number; terms: string[] }>([[0, { cost: 0, terms: [] }]])
  for (let covered = 0; covered < mask; covered++) {
    const prev = best.get(covered)
    if (!prev) continue
    for (const term of terms) {
      const next = covered | term.bits, cost = prev.cost + 32 + term.literals
      if (cost < (best.get(next)?.cost ?? Infinity)) best.set(next, { cost, terms: [...prev.terms, term.text] })
    }
  }
  return best.get(mask)!.terms
}

export function variantLogicSimplification(seed: number) {
  const rng = createRng(`logic_simplification:${seed}`)
  const ones = rng.shuffle([0, 1, 2, 3, 4, 5, 6, 7]).slice(0, rng.int(3, 6)).sort((a, b) => a - b)
  const mask = ones.reduce((n, i) => n | (1 << i), 0), terms = minimalSop(mask), solution = terms.join('+')
  const groups = terms.map(t => `${t} 覆盖 ${minterms(truthMask(t)!).join('、')}`)
  return stepVariant('logic_simplification', seed, { ones }, {
    stem: `用卡诺图化简逻辑式。以 ABC 为三位二进制行号，F 在 ${ones.join('、')} 行取 1，其余行取 0。写最简与或式；可用 A' 或 !A 表示非。`,
    rule: '逻辑等价', solution, context: String(mask),
    facts: [['取 1 的最小项', ones.join('、')], ['一组最简覆盖', groups.join('；')]],
    steps: ['把取 1 的格子按相邻的 1、2 或 4 格圈组，允许重叠和跨边界。组内变化的变量消去。',
      groups.join('；') + '。', `每个圈组写一个积项，合并得到 F=${solution}。`],
  })
}

export function checkLogic(_standard: string, input: string, context: string): string | undefined {
  const mask = truthMask(input)
  if (mask === undefined) return '用 A、B、C、括号、撇号、与和或写逻辑式。'
  const mismatch = mask ^ Number(context)
  if (mismatch) return `当 ABC=${minterms(mismatch)[0].toString(2).padStart(3, '0')} 时，输出和题设不同。`
}
