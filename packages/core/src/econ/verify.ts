import { normalizeCalculusNotation } from '../math/calculus-expression.ts'
import { q, qToNumber } from '../math/rational.ts'
import type { VerifyResult } from '../math/verify.ts'
import { roundedMatch } from '../steps/input.ts'
import { equivalentFormula } from './expression.ts'
import { econFields, econPrefix, type EconKey, type EconPart } from './answers.ts'

export interface EconPartResult {
  key: EconKey
  label: string
  normalized: string
  ok: boolean
  reason?: string
}
export interface EconGrade extends VerifyResult { parts: EconPartResult[] }

const byLabel = new Map<string, EconKey>(Object.entries(econFields).map(([key, [label]]) => [label, key as EconKey]))
const choices: Record<string, string[]> = {
  富有弹性: ['富有', '富于弹性', '富有价格弹性', '弹性大'],
  单位弹性: ['单位', '单一弹性', '单位价格弹性'],
  缺乏弹性: ['缺乏', '缺少弹性', '缺乏价格弹性', '弹性小'],
  必需品: ['必需商品', '生活必需品', '必需'], 奢侈品: ['奢侈商品', '奢侈'],
  低档品: ['劣等品', '低档商品', '低档物品', '劣质品', '低档'],
  替代品: ['替代', '替代商品', '互为替代品'], 互补品: ['互补', '互补商品', '互为互补品'],
  递减: ['递减的'], 不变: ['固定', '恒定'], 递增: ['递增的'],
}

function standard(value: string): EconPart[] {
  return value.slice(econPrefix.length).split('；').map(pair => {
    const [label, answer] = pair.split('=')
    const key = byLabel.get(label)
    if (!key || !answer) throw new Error('微观经济题缺少核对项')
    return { key, label, kind: econFields[key][1], value: answer }
  })
}

function splitInput(source: string): string[] {
  const parts: string[] = []
  let start = 0, depth = 0
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if ('([{'.includes(c)) depth++
    if (')]}'.includes(c)) depth = Math.max(0, depth - 1)
    if (c === ';' || c === '\n' || (!depth && (c === ',' || c === '、'))) {
      parts.push(source.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(source.slice(start).trim())
  while (parts.length > 1 && !parts.at(-1)) parts.pop()
  return parts
}

const labelOf = (s: string) => s.toLowerCase().replace(/[\s_{}]/g, '').replace(/\^\*$/, '*')
interface Entry { lhs: string; rhs: string; unknown?: true }

function acceptsLabel(part: EconPart, lhs: string, rhs: string): boolean {
  if (part.kind === 'demand' && new RegExp('^' + (part.key === 'demandX' ? 'x' : 'y') + '\\([imp0-9xy,]+\\)$').test(lhs)) return true
  const aliases: string[] = [part.label, ...econFields[part.key].slice(2)]
  if (!aliases.some(s => labelOf(s) === lhs)) return false
  // 同一题里 K=12 表示投入，K=2L 表示扩展线。AP 的函数和值也可照此区分。
  if (part.kind === 'line' && /^[kl]$/.test(lhs)) return /[kl]/i.test(rhs)
  if (part.kind === 'labor' && /^(ap|mp)$/.test(lhs)) return /l/i.test(rhs)
  if (part.kind === 'number' && /^(k|l|ap|mp)$/.test(lhs) && /[kl]/i.test(rhs)) return false
  return true
}

function numericMatches(part: EconPart, raw: string): boolean {
  const percent = raw.endsWith('%')
  const s = percent ? raw.slice(0, -1) : raw
  if (s.length > 180 || /\d[eE]/.test(s)) throw new Error('请填分数或小数')
  let got = qToNumber(q(s))
  let expected = qToNumber(q(part.value)) * (percent ? 100 : 1)
  if (part.kind === 'magnitude') got = Math.abs(got)
  if (Math.sign(got) !== Math.sign(expected)) return false
  expected = Math.abs(expected)
  return roundedMatch(Math.abs(got), expected)
}

function check(part: EconPart, entry: Entry): string | undefined {
  const { lhs, rhs } = entry
  if (entry.unknown) return '项目名与题干不一致'
  if (!rhs) return '还没填写'
  if (/[=≈:]/.test(rhs)) return '每项只填一个结果'
  try {
    if (part.kind === 'choice') {
      const choice = part.key === 'scale' ? rhs.replace(/^规模报酬/, '') :
        part.key === 'laborReturns' || part.key === 'capitalReturns' ? rhs.replace(/^边际报酬/, '') : rhs
      if (choice === part.value || choices[part.value]?.includes(choice)) return
      return '再检查分类'
    }
    if (part.kind === 'number' || part.kind === 'magnitude') {
      return numericMatches(part, rhs) ? undefined : '再检查数值和符号'
    }
    if (part.kind === 'line') {
      // 写反函数时把正确的 K(L) 代回，结果应恒等于 L。
      let actual = rhs, target = part.value
      if (lhs === 'l' || lhs === 'l(k)' || lhs === 'l/k') {
        actual = (lhs === 'l/k' ? '(' + rhs + ')*K' : rhs)
        if (/l/i.test(actual)) return '右边请只用 K'
        actual = actual.replace(/K/gi, '(' + part.value + ')')
        target = 'L'
      } else if (lhs === 'k/l') actual = '(' + rhs + ')*L'
      return equivalentFormula(target, actual, 'labor') ? undefined : '再检查两种要素的比例'
    }
    return equivalentFormula(part.value, rhs, part.kind) ? undefined : '再检查函数'
  } catch {
    return '请按题干的记号填写'
  }
}

/** 同一份标准答案可穿过既有文字答案通道，核对时仍返回每一问的结果。 */
export function verifyEconText(value: string, input: string): EconGrade | null {
  if (!value.startsWith(econPrefix)) return null
  const spec = standard(value)
  const raw = input.trim().startsWith(econPrefix) ? input.trim().slice(econPrefix.length) : input
  const source = normalizeCalculusNotation(raw).replace(/([;,、])[ \t]*\n\s*/g, '$1').replace(/\n(?:[ \t]*\n)+/g, '\n')
  let tokens = splitInput(source)
  if (tokens.length === 1 && spec.length > 1 && /^\(.*\)$/s.test(source)) tokens = splitInput(source.slice(1, -1))
  if (spec.some(p => p.key === 'low')) {
    const last = tokens.at(-1) ?? ''
    const bounds = /^(?:L\s*∈\s*)?\[\s*([^,]+),\s*([^\]]+)\]$/i.exec(last) ??
      /^(.+?)\s*(?:≤|<=)\s*L\s*(?:≤|<=)\s*(.+)$/i.exec(last)
    if (bounds) tokens.splice(-1, 1, bounds[1].trim(), bounds[2].trim())
  }
  const entries = new Map<EconKey, Entry>(), duplicates = new Set<EconKey>(), bare: Entry[] = []
  for (const token of tokens) {
    const match = /^([^=≈:]+)[=≈:]([\s\S]*)$/.exec(token)
    if (!match) { bare.push({ lhs: '', rhs: token }); continue }
    const lhs = labelOf(match[1]), rhs = match[2].trim()
    const part = spec.find(p => acceptsLabel(p, lhs, rhs))
    if (!part) { bare.push({ lhs, rhs, unknown: true }); continue }
    if (entries.has(part.key)) duplicates.add(part.key)
    entries.set(part.key, { lhs, rhs })
  }
  const parts = spec.map(p => {
    const entry = entries.get(p.key) ?? bare.shift() ?? { lhs: '', rhs: '' }
    const reason = duplicates.has(p.key) ? '这一项填了两次' : check(p, entry)
    return { key: p.key, label: p.label, normalized: entry.rhs, ok: !reason, ...(reason ? { reason } : {}) }
  })
  const missed = parts.filter(p => !p.ok)
  const details = missed.map(p => p.label + ' ' + p.reason).join('，')
  const incomplete = missed.length > 0 && missed.every(p => p.reason === '还没填写')
  const reason = bare.length ? '看不懂多出的项目，请按题目顺序用分号隔开。' :
    incomplete ? '没有填写' + missed.map(p => p.label).join('、') : details
  // 规范结果仍可再次提交，保留学生填写扩展线时选择的方向。
  return { ok: !reason, normalized: source, parts, ...(reason ? { reason } : {}), ...(incomplete ? { unreadable: true } : {}) }
}
