import { frac, qs } from '../math/rational.ts'

export type Check = (standard: string, input: string, context: string) => string | undefined

export function clean(text: string): string {
  return text.normalize('NFKC').replace(/−/g, '-').replace(/′|’/g, "'").trim()
}

/** 带项目名时按名对照；省写名字时按题干顺序。重复、漏填和未知项目都要指出。 */
export function fields(input: string, names: string[], separator = /[;\n]+/): string[] | undefined {
  const parts = clean(input).split(separator).map(s => s.trim()).filter(Boolean)
  if (parts.length !== names.length) return
  const values = new Map<string, string>()
  const unnamed: string[] = []
  for (const part of parts) {
    const label = /^([^=:]+?)\s*[=:]\s*([\s\S]+)$/.exec(part)
    if (!label) {
      unnamed.push(part)
      continue
    }
    const name = names.find(n => n.toUpperCase() === label[1].trim().toUpperCase())
    if (!name || values.has(name)) return
    values.set(name, label[2].trim())
  }
  return names.map(name => values.get(name) ?? unnamed.shift()!)
}

export function numbers(input: string): number[] | undefined {
  const s = clean(input).replace(/^\[(.*)\]$|^\((.*)\)$/s, (_, a, b) => a ?? b).trim()
  if (!/^\d+(?:[\s,、;→]+\d+)*$/.test(s)) return
  return s.split(/[\s,、;→]+/).map(Number)
}

export function sameList<T>(a: T[] | undefined, b: T[]): boolean {
  return !!a && a.length === b.length && a.every((x, i) => x === b[i])
}

export function ratio(n: number, d: number): string {
  return qs(frac(BigInt(n), BigInt(d)))
}

/** 只读完整的十进制数或分数，单位、百分号由题型处理。 */
export function numeric(s: string): number {
  const m = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*\/\s*(\d+))?$/.exec(clean(s))
  if (!m || m[2] === '0') return NaN
  const value = Number(m[1]) / Number(m[2] ?? 1)
  return Number.isFinite(value) ? value : NaN
}

/** 接受精确值或按题面指定位数舍入的值；只给最后一位浮点运算留余量。 */
export function roundedMatch(got: number, want: number, digits = 2): boolean {
  if (!Number.isFinite(got) || !Number.isFinite(want)) return false
  const epsilon = Number.EPSILON * Math.max(1, Math.abs(want)) * 4
  if (Math.abs(got - want) <= epsilon) return true
  for (let places = digits; places <= 14; places++) {
    const scale = 10 ** places
    const rounded = Math.round((want + epsilon) * scale) / scale
    if (Math.abs(got - rounded) <= epsilon) return true
  }
  return false
}

export function singleValue(s: string, label: string): string {
  const value = clean(s), match = /^([^=:;\n]+?)\s*[=:]\s*([\s\S]*)$/.exec(value)
  if (!match) return value
  return match[1].trim().toUpperCase() === label.toUpperCase() ? match[2].trim() : ''
}

/** 各项本身是单个数或地址时，也容许只用空格分隔。 */
export function scalarFields(s: string, names: string[]): string[] | undefined {
  return fields(s, names, /[;,\n、]+/) ?? fields(clean(s).replace(/\s*([=:/.])\s*/g, '$1'), names, /\s+/)
}

export function checkSequence(standard: string, input: string): string | undefined {
  return sameList(numbers(input), numbers(standard)!) ? undefined : '按题目顺序逐个检查，留意本趟结束的位置。'
}

export function checkCount(standard: string, input: string): string | undefined {
  return numeric(singleValue(input, '比较次数').replace(/\s*次$/, '')) === Number(standard) ? undefined : '每访问一个中间位置计一次。'
}

