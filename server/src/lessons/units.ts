import { oralNumber } from '@exam/core/math/verify-oral.ts'
import { close } from '@exam/core/math/verify-calculus.ts'

/** 单位按完整记号比较，复合单位优先于结尾相同的单个单位。 */
const units = /N\/C|N[·⋅]s|m\/s(?:²|\^2)?|rad\/s|kg|cm|mm|km|Pa|Hz|m|J|N|V|A|W|s|K|%|米\/秒|焦耳|牛顿|米|秒|个|行|列|种|次|年|天|元/u
export const unitSuffix = new RegExp('\\s*(' + units.source + ')\\s*$','u')
const target = new RegExp('(?:单位(?:为|是|用)?|(?:是|为|等于)?多少)\\s*[:：]?\\s*(' + units.source + ')(?![a-zA-Z/·⋅²^])','gu')
const unitName = (s: string) => s.replaceAll('⋅', '·')

function requiredUnit(stem: string) {
  const names = new Set(Array.from(stem.matchAll(target), m => unitName(m[1])))
  return names.size === 1 ? [...names][0] : undefined
}

export function magnitude(answer: string, stem: string) {
  const text = answer.trim().replace(/^\$([\s\S]*)\$$/u, '$1')
  const exact = oralNumber(text)
  if (exact !== undefined) return exact
  const unit = unitSuffix.exec(text)
  if (!unit) return
  const name = unitName(unit[1]), expected = requiredUnit(stem)
  if (expected && expected !== name) return
  if (!/^(?:%|个|行|列|种|次|年|天|元)$/.test(name) && !unitName(stem).includes(name)) return
  const n = oralNumber(text.slice(0, unit.index))
  return n !== undefined && name === '%' ? n / 100 : n
}

/** 学生附上题目明确指定的单位时也按数值验分。其它单位不能冒充题目所问的量。 */
export function matchesQuantity(stem: string, keys: string[], input: string) {
  const unit = unitSuffix.exec(input.trim())
  if (!unit || unit[1] === '%' || !/^\s*[$+−.(\d-]/u.test(input)) return
  const expected = requiredUnit(stem)
  if (!expected) return
  const value = magnitude(input, stem)
  if (expected !== unitName(unit[1]) || value === undefined) return false
  return keys.some(key => {
    const n = magnitude(key, stem)
    return n !== undefined && close(n, value)
  })
}
