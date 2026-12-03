import type { StepFact } from '../math/steps.ts'
import { qEq, tryParseRational } from '../math/rational.ts'
import { equivalentValue } from '../math/equivalent-value.ts'
import { oralNumber } from '../math/verify-oral.ts'
import { convertPhysicsUnit, readPhysicsQuantity } from '../math/physics-units.ts'
import { describesPlot } from '../plot/claims.ts'
import { type PlotData, type PlotRange, numberText } from '../plot/data.ts'

/** 相对于最终公开正文的 UTF-16 半开区间。公式区间包含定界符，依据只引用已公开的量名或序号。 */
export interface VerifiedSpan extends PlotRange { reason: string }
export type GradeSource = 'program' | 'tutor'
interface Results { facts?: StepFact[]; answerContent: string; family?: string; steps?: string[] }
export interface TurnEvidence {
  example?: Results
  /** 只在讲评已经作答的原题时提供，和例题使用不同的条件。 */
  check?: Results
  oral?: { calculation: string; answers: string[] }
  plot?: PlotData
  rewritten?: readonly PlotRange[]
  streaming?: boolean
}

const mathSpan = /(?<!\\)\$\$([\s\S]*?)(?<!\\)\$\$|(?<!\\)\$([^$\n]+?)(?<!\\)\$|(?<!\\)\\\[([\s\S]*?)(?<!\\)\\\]|(?<!\\)\\\(([^\n]*?)(?<!\\)\\\)/g
const formulaOf = (m: RegExpMatchArray) => (m[1] ?? m[2] ?? m[3] ?? m[4]).trim()
function fractions(s: string) {
  return s.replace(/\\(?:[dt]?frac)(?![a-zA-Z])\s*(\d|\{[^{}]*\})\s*(\d|\{[^{}]*\})/g,
    (_, a: string, b: string) => '\\frac' + (a.startsWith('{') ? a : '{' + a + '}') + (b.startsWith('{') ? b : '{' + b + '}'))
}
// 逐个 TeX 记号比较，保留矩阵换行、大小写、向量方向、数字和命令的边界。
function notation(s: string) {
  return fractions(s).replace(/\\(begin|end)\{bmatrix\}/g, '\\$1{pmatrix}').replace(/[−－]/g, '-').replace(/′/g, "'").replace(/\\(?:left|right|displaystyle|textstyle)(?![a-zA-Z])|(?<!\\)\\[,;!: ]/g, ' ')
    .replace(/\\[dt]frac(?![a-zA-Z])/g, '\\frac').replace(/([_^])\{([a-zA-Z0-9])\}/g, '$1$2')
    .match(/\\[a-zA-Z]+|\\[\s\S]|\d+(?:\.\d+)?|[^\s]/g)?.join(' ') ?? ''
}

// P(X=2) 的等号属于事件，不能据此把 2 当作判据。
function splitTop(s: string, separator: string): string[] {
  let level = 0, start = 0
  const parts: string[] = []
  for (let i = 0; i < s.length; i++) {
    if ('({['.includes(s[i])) level++
    else if (')}]'.includes(s[i])) level--
    else if (s[i] === separator && s[i - 1] !== '\\' && level === 0) { parts.push(s.slice(start, i).trim()); start = i + 1 }
    if (level < 0) return []
  }
  return level ? [] : [...parts, s.slice(start).trim()]
}

function sameValue(a: string, b: string) {
  // KaTeX 的无括号上下标只消费一个记号，不能把视觉上的 x¹ 后接 2 当作 x 的十二次方。
  if (/[_^]\s*(?:[+.-]|\d{2})/.test(a) || /[_^]\s*(?:[+.-]|\d{2})/.test(b)) return false
  if (notation(a) === notation(b)) return true
  // 显式间隔分开的数字不能在解析时被合并成一个数。
  if (/\d(?:\s|\\[,;!: ])+\d/.test(a) || /\d(?:\s|\\[,;!: ])+\d/.test(b)) return false
  const unitA = readPhysicsQuantity(a), unitB = readPhysicsQuantity(b)
  if (unitA?.unit && unitB?.unit) {
    if ((a + ' ' + b).match(/[\d.]+/g)?.some(n => n.replace('.', '').length > 12)) return false
    const value = convertPhysicsUnit(unitA.value, unitA.unit, unitB.unit)
    if (value !== undefined) return Math.abs(value - unitB.value) <= Math.abs(value) * 4 * Number.EPSILON
  }
  // 通用答题器还容忍近似值、字母别名等。课堂划线只接受精确算术或同一棵实数表达式树。
  const scalar = /^(?:[\d.\s{}()+^*/−×÷·-]|\\(?:[dt]?frac|times|cdot|div)\b(?![a-zA-Z]))+$/
  if (scalar.test(fractions(a)) && scalar.test(fractions(b))) {
    const left = tryParseRational(fractions(a)), right = tryParseRational(fractions(b))
    return !!left && !!right && qEq(left, right)
  }
  return equivalentValue(fractions(a), fractions(b))
}

interface Claim { parts: string[]; reason: string }
function claimsOf(result: Results, label: string) {
  const claims: Claim[] = []
  const add = (parts: string[], reason: string) => {
    if (parts.length >= 2 && parts.every(Boolean)) claims.push({ parts, reason })
  }
  const statements = (tex: string) => splitTop(tex.replace(/,\s*\\q?quad\b/g, ','), ',')
  const addEquations = (tex: string, reason: string) => {
    const list = statements(tex).map(item => splitTop(item, '='))
    if (list.every(parts => parts.length >= 2)) for (const parts of list) add(parts, reason)
  }
  for (const [i, f] of (result.facts ?? []).entries()) {
    if (/错误|误换|误算|反例|公式|法则|外层函数的导数/.test(f.name)) continue
    const reason = label + '中间结果 ' + (i + 1)
    if ((result.family === 'total_probability' || result.family === 'bayes') && f.name === '次品的总概率' && f.value.startsWith('P(B)=')) {
      add(['P(\\text{抽到次品})', f.value.slice(5)], reason)
    }
    if (result.family === 'max_independent_set' && f.name.startsWith('A=(\\alpha_')) add(['A', f.value], reason)
    if (f.value.includes('=') && !f.text) addEquations(f.value, reason)
    else if (!f.text || readPhysicsQuantity(f.value)?.unit) add([f.name, f.value], reason)
  }
  // 按原组合的顺序、符号、权数逐个代入本题的代数余子式，保留具体算式作为左端。
  if (result.family === 'cofactor_combination') {
    const parenthesize = (n: string) => n.startsWith('-') ? '(' + n + ')' : n
    for (const c of [...claims]) {
      if (!/^(?:[+-]?\d*A_\{\d{2}\})+$/.test(c.parts[0])) continue
      const terms: string[] = []
      for (const [, sign, digits, id] of c.parts[0].matchAll(/([+-]?)(\d*)(A_\{\d{2}\})/g)) {
        const value = claims.find(x => x.parts[0] === id)?.parts[1]
        if (!value || !/^-?\d+$/.test(value)) break
        terms.push(parenthesize((sign === '-' ? '-' : '') + (digits || '1')) + '\\times' + parenthesize(value))
      }
      const expression = terms.join('+')
      if (terms.length === (c.parts[0].match(/A_/g) ?? []).length && sameValue(expression, c.parts[1])) add([expression, c.parts[1]], c.reason)
    }
  }
  for (const m of result.answerContent.matchAll(mathSpan)) addEquations(formulaOf(m), label + '标准答案')
  // 物理内核的标准写法为「中文量名 符号=数值 单位」，保留量名和符号两种写法。
  for (const line of result.answerContent.split('；')) {
    const field = /^(\S+) ([^\s=]+)=(.+)$/.exec(line.trim())
    if (field && readPhysicsQuantity(field[3])?.unit) {
      add([field[1], field[3]], label + '物理量'); add([field[2], field[3]], label + '物理量')
    } else if (!line.includes('$')) addEquations(line, label + '标准答案')
  }
  // 只补有具名结果作锚的程序连等式。矩阵核对步骤中的两个乘积也确实由 matMul 算出。
  for (const step of result.steps ?? []) for (const m of step.matchAll(mathSpan)) {
    const parts = splitTop(formulaOf(m), '=')
    if (parts.length < 2 || !parts.every(Boolean) || statements(formulaOf(m)).length !== 1) continue
    const last = parts.at(-1)!
    const anchored = claims.some(c => notation(c.parts[0]) === notation(parts[0]) && notation(c.parts.at(-1)!) === notation(last))
    const product = result.family === 'matrix_equation' && step.startsWith('验算：') && last.startsWith('\\begin{pmatrix}')
    if (anchored || product) {
      const reason = label + '程序验算步骤'
      add(parts, reason)
      // 只收录该步骤里写明的数值算式，不能因为另一道算式也得这个数就给它划线。
      for (const item of parts.slice(1, -1)) {
        if (/[+*/-]|\\(?:cdot|times)/.test(item) && tryParseRational(fractions(item)) && sameValue(item, last)) add([item, last], reason)
      }
    }
  }
  // 物理步骤里直接代入得到的带单位结果，例如「初动能为 2 J」。
  if (result.steps && result.answerContent.includes('=') && result.facts?.some(f => f.text && readPhysicsQuantity(f.value)?.unit)) {
    for (const step of result.steps) for (const sentence of step.split(/[。；]/)) {
      const m = /^([\p{Script=Han}]{2,12})为 ([-+\d.]+ \S+)$/u.exec(sentence.trim())
      if (m && convertPhysicsUnit(1, m[2].split(' ')[1], m[2].split(' ')[1]) !== undefined) add([m[1], m[2]], label + '程序代入步骤')
    }
  }
  return claims
}

function equationReason(tex: string, claims: Claim[]): string | undefined {
  const expressions = splitTop(tex.replace(/[.,，。]\s*$/, '').replace(/,\s*\\q?quad\b/g, ','), ',')
  if (expressions.length > 1) {
    const reasons: (string | undefined)[] = expressions.map(item => equationReason(item, claims))
    return reasons.every(Boolean) ? [...new Set(reasons)].join('、') : undefined
  }
  const parts = splitTop(expressions[0] ?? '', '=')
  if (parts.length < 2 || !parts.every(Boolean)) return
  for (const claim of claims) {
    if (notation(parts[0]) !== notation(claim.parts[0])) continue
    const value = claim.parts.at(-1)!
    if (parts.length === 2 && /\\(?:ne|neq)\s*0$/.test(parts[1])) {
      const n = tryParseRational(fractions(value))
      if (n && n.n !== 0n && sameValue(parts[1].replace(/\\(?:ne|neq)\s*0$/, ''), value)) return claim.reason
    }
    // 连等式的每个中间环节也必须成立，例如 X=错矩阵=正确矩阵不能整段划线。
    const matches = (p: string) => {
      if (claim.parts.slice(1).some(c => notation(c) === notation(p)) || sameValue(p, value)) return true
      if (parts.length >= 3 && sameValue(parts.at(-1)!, value) && claim.reason.endsWith('程序验算步骤') && claims.some(c => c.reason === claim.reason &&
        notation(c.parts[0]) === notation(p) && sameValue(c.parts.at(-1)!, value))) return true
      if (parts[0] === 'D' && notation(p) === 'p - q') {
        const product = (name: string) => claims.find(c => c.parts[0] === name && /^-?\d+$/.test(c.parts[1]))?.parts[1]
        const main = product('p'), other = product('q')
        return main !== undefined && other !== undefined && sameValue('(' + main + ')-(' + other + ')', value)
      }
      return false
    }
    if (parts.slice(1).every(matches)) return claim.reason
  }
}

function plotReason(tex: string, context: string, plot?: PlotData) {
  if (!plot || !describesPlot(context) || /[?？]|不是|不在|并非|假如|如果/.test(context)) return
  const coord = /^\(\s*([^,，()]+)[,，]\s*([^,，()]+)\s*\)$/.exec(tex.replace(/\\(?:left|right)\b/g, ''))
  const pointReading = /^(?:图中|图上|这张图)?(?:标出的?点|的?点|坐标)(?:的坐标)?(?:是|为|在|：|:)?\s*$/u
  const beforePoint = context.slice(0, context.indexOf(tex)).replace(/[\s$＊*]+$/g, '')
  if (coord && pointReading.test(beforePoint) && plot.points.some(({ p }) => sameValue(coord[1], numberText(p[0])) && sameValue(coord[2], numberText(p[1])))) return '图上已计算的点坐标'
  const tangent = plot.lines.filter(l => l.kind === 'tangent')
  const slope = /^(?:切线)?斜率\s*(?:是|为|等于|=)\s*(.+)$/.exec(tex)
  if (slope && !/另|其他|若|当|x\s*=/.test(context) && tangent.length === 1 && tangent[0].slope != null && sameValue(slope[1], numberText(tangent[0].slope))) return '图上切线的斜率'
}

/** 只看本轮给定的程序结果。按区间排序、去重，以改写时留下的整句依据优先。 */
export function verifiedSpans(text: string, evidence: TurnEvidence): VerifiedSpan[] {
  if (evidence.streaming) return []
  const spans: VerifiedSpan[] = (evidence.rewritten ?? []).filter(r => Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.start < r.end && r.end <= text.length)
    .map(r => ({ ...r, reason: '按本轮图数据改写' }))
  if (!evidence.plot && !evidence.example && !evidence.check && !evidence.oral && !spans.length) return []
  const groups: Claim[][] = []
  if (evidence.example) groups.push(claimsOf(evidence.example, '例题'))
  if (evidence.check) groups.push(claimsOf(evidence.check, '原题'))
  if (evidence.oral) {
    const { calculation, answers } = evidence.oral
    const n = oralNumber(calculation)
    groups.push(answers.filter(a => n !== undefined && oralNumber(a) === n &&
      !(calculation + ' ' + a).match(/[\d.]+/g)?.some(v => v.replace('.', '').length > 12)).map(a => ({ parts: [calculation, a], reason: '原口答题的代入算式' })))
  }
  const claims = groups.flat()
  const reasonFor = (tex: string) => groups.map(g => equationReason(tex, g)).find(Boolean)
  const add = (start: number, end: number, reason?: string) => { if (reason) spans.push({ start, end, reason }) }
  // 围栏内既有取样点又可能有形似公式的标签。只扫描围栏及行内代码以外的正文。
  const code = /^`{3,}[^\n]*(?:\n[\s\S]*?(?:^`{3,}[^\n]*$|(?![\s\S])))|`[^`\n]*`/gm
  function prose(s: string, base: number) {
    for (const m of s.matchAll(mathSpan)) {
      const tex = formulaOf(m)
      const before = s.slice(0, m.index).split(/[。；！？\n]/).at(-1) ?? ''
      const after = s.slice(m.index + m[0].length).split(/[。；！？\n]/, 1)[0]
      if (/另设|另取|另一(?:道|个|组)|反例|误以为|错误示范/.test(before) || /^\s*[=＝≠<>≤≥]/.test(after)) continue
      // 单位落在定界符外时，当前公式片段没有包含完整的物理量。
      if (/^\s*(?:[%％]|[a-zA-Zμ°]+(?:[²³/·^]|\b))/.test(after)) continue
      add(base + m.index, base + m.index + m[0].length, reasonFor(tex) ?? plotReason(tex, before + m[0] + after, evidence.plot))
    }
    // 数量结论必须占完整分句。单位留在右端一起核对，拒绝截取相同的数字前缀。
    for (const m of s.matchAll(/(?:^|[。；，：！？\n])([^。；，：！？\n]+)/g)) {
      const clause = m[1].trim().replace(/^\d{1,2}[.)、]\s+/, '')
      if (!clause || clause.length > 240) continue
      const start = base + m.index + m[0].length - m[1].length + m[1].indexOf(clause)
      const plain = clause.replace(/^\$([^$]+)\$$/, '$1')
      const stated = /^([^$=]+?)\s*(?:等于|为|是|=)\s*(.+)$/.exec(plain)
      const reason = stated && reasonFor(stated[1].trim() + '=' + stated[2].replace(/^\$([^$]+)\$$/, '$1'))
      const at = /^(?:在\s*x\s*=\s*([-+]?\d+(?:\.\d+)?)\s*处的?)?(?:切线)?斜率(?:为|是|等于|=)\s*(.+)$/.exec(plain)
      let derivative: string | undefined
      if (at && (at[1] || s.trim().replace(/[。.]$/, '') === clause)) {
        const slopes = claims.filter(c => /^f['′]\([-+]?\d+(?:\.\d+)?\)$/.test(c.parts[0]) &&
          (!at[1] || sameValue(c.parts[0].slice(3, -1), at[1])))
        if (slopes.length && slopes.every(c => sameValue(c.parts.at(-1)!, at[2]))) derivative = slopes[0].reason
      }
      add(start, start + clause.length, reason || derivative || plotReason(plain, clause, evidence.plot))
    }
  }
  let pos = 0
  for (const m of text.matchAll(code)) { prose(text.slice(pos, m.index), pos); pos = m.index + m[0].length }
  prose(text.slice(pos), pos)
  const sorted = spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const kept: VerifiedSpan[] = []
  for (const span of sorted) if (!kept.length || span.start >= kept.at(-1)!.end) kept.push(span)
  return kept
}
