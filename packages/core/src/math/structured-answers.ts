import { rank, toPlainMatrix } from './matrix.ts'
import { parseMatrixInput, readVector } from './parse.ts'
import {
  type Q, ONE, ZERO, normalizeMathChars, parseExponential, parseRational, q, qAbs, qAdd, qCmp, qDiv, qEq, qIsZero, qMul, qSub, qs,
} from './rational.ts'
import type { VerifyResult } from './verify.ts'

const HALF_LAST_DECIMAL = q('1/20000')

function clean(input: string): string {
  return normalizeMathChars(input).replace(/\\approx(?![A-Za-z])/g, '≈')
    .trim().replace(/^(?:答案|答)\s*:\s*/, '').replace(/[。.]+$/, '').trim()
}

function trimSeparators(text: string): string {
  return text.replace(/^[\s,、;。]+|[\s,、;。]+$/g, '')
}

function outcome(normalized: string, reason?: string): VerifyResult {
  return reason ? { ok: false, normalized, reason } : { ok: true, normalized }
}

/** 读不懂写法（不是数值不对）：判分时交给学生自评，不直接记 0 分 */
function unreadable(normalized: string, reason: string): VerifyResult {
  return { ok: false, normalized, reason, unreadable: true }
}

function decimalMatches(expected: Q, got: Q): boolean {
  return qCmp(qAbs(qSub(expected, got)), HALF_LAST_DECIMAL) <= 0
}

function probability(input: string): Q {
  const text = input.trim().replace(/\\%/g, '%')
  const value = text.endsWith('%') ? qDiv(parseRational(text.slice(0, -1)), q(100)) : parseRational(text)
  if (qCmp(value, ZERO) < 0 || qCmp(value, ONE) > 0) throw new Error('概率须在 0 与 1 之间')
  return value
}

function probabilityExpression(input: string): { event: string; expression: string } {
  const text = clean(input).replace(/^(?:泊松概率|概率)\s*:\s*/, '')
  const named = /^(?:\\Pr|P)\s*\(([^)]*)\)\s*[=:≈]\s*(.+)$/i.exec(text)
  if (!named) return { event: '', expression: text.replace(/^(?:p\s*[=:≈]|≈)\s*/i, '') }
  const event = named[1].replace(/\\(?:middle|mid|vert)\b|∣/g, (m) => m === '\\middle' ? '' : '|')
    .replace(/_?\{(\d+)\}/g, '$1').replace(/[\s_]/g, '').toUpperCase()
  return { event, expression: named[2] }
}

function verifyProbability(expected: string, input: string, poisson: boolean): VerifyResult {
  const want = probabilityExpression(expected)
  const got = probabilityExpression(input)
  if (got.event && got.event !== want.event) return outcome(input.trim(), '所写概率的事件与题意不符')
  if (poisson) {
    const a = parseExponential(want.expression)
    const b = parseExponential(got.expression)
    const normalized = `${qs(b.coefficient)}*e^{${b.exponent}}`
    if (a.exponent !== b.exponent) return outcome(normalized, '请给出 e 的正确幂次并保留 e')
    return outcome(normalized, qEq(a.coefficient, b.coefficient) ? undefined : 'e 的幂前的系数不对')
  }
  const a = probability(want.expression)
  const b = probability(got.expression)
  return outcome(qs(b), decimalMatches(a, b) ? undefined : '概率数值不对')
}

const VECTOR_ASSIGNMENT = /^(?:[vxX]|\\(?:xi|alpha|eta)|[ξαη])(?:_?\{?\d+\}?)?\s*=\s*/

function vectorText(v: Q[]): string {
  return `(${v.map(qs).join(',')})`
}

function singleVector(text: string): Q[] {
  const { vector, rest } = readVector(text.trim().replace(VECTOR_ASSIGNMENT, ''))
  if (rest.trim()) throw new Error('向量后有无法识别的内容')
  return vector
}

function vectorSequence(input: string): Q[][] {
  let text = trimSeparators(input).replace(/^(?:\\)?\{\s*([\s\S]+?)\s*(?:\\)?\}$/, '$1')
  const vectors: Q[][] = []
  while (text) {
    const { vector, rest } = readVector(text.replace(VECTOR_ASSIGNMENT, ''))
    vectors.push(vector)
    text = trimSeparators(rest)
  }
  if (!vectors.length) throw new Error('缺少基础解系')
  return vectors
}

type Solution = { kind: 'none' } | { kind: 'unique' | 'infinite'; particular: Q[]; basis: Q[][] }

const STATUS = /^(有?唯一解|有?(?:无穷|无限)多(?:个)?解|多解|无解|不相容|不存在解|空集|∅|\\emptyset|\\varnothing)(?=$|[\s:;,。]|为|是)/
const PARTS = /(?:特解|基础解系)\s*(?:为|是|[:=])?\s*/g

function componentVector(text: string): Q[] {
  const values = new Map<number, Q>()
  for (const part of text.split(/[,、;\n]+/)) {
    const match = /^\s*[xX]_?\{?(\d+)\}?\s*=\s*(.+)$/.exec(part)
    if (!match) throw new Error('请逐项给出分量，或用括号写出解向量')
    const index = Number(match[1])
    if (values.has(index)) throw new Error('解向量的分量重复')
    values.set(index, parseRational(match[2]))
  }
  return Array.from({ length: values.size }, (_, i) => {
    const entry = values.get(i + 1)
    if (!entry) throw new Error('解向量的分量下标不全')
    return entry
  })
}

// 标量参数可以写在向量两侧。相同参数的系数向量合并，避免把它们当作不同自由变量。
function vectorCombination(input: string): { particular: Q[]; basis: Q[][] } {
  const parameter = /^(?:([0-9./]+)\s*\*?\s*)?([a-zA-Z](?:_?\{?\d+\}?)?)(?![a-zA-Z\d_{])\s*\*?\s*/
  const terms = new Map<string, Q[]>()
  let text = input
  while (text) {
    const negative = text.startsWith('-')
    const signed = negative || text.startsWith('+')
    if (!signed && terms.size) throw new Error('向量各项之间须有加号或减号')
    if (signed) text = text.slice(1).trimStart()
    const before = parameter.exec(text)
    const { vector, rest } = readVector(text.slice(before?.[0].length ?? 0))
    const after = before ? null : parameter.exec(rest.replace(/^\*\s*/, ''))
    const name = (before?.[2] ?? after?.[2] ?? '').replace(/[_{}]/g, '')
    const previous = terms.get(name)
    if (terms.size && vector.length !== terms.values().next().value!.length) throw new Error('向量维数不一致')
    const factor = qMul(q(negative ? -1 : 1), q(before?.[1] ?? after?.[1] ?? 1))
    terms.set(name, vector.map((entry, i) => qAdd(previous?.[i] ?? ZERO, qMul(factor, entry))))
    text = after ? rest.replace(/^\*\s*/, '').slice(after[0].length) : rest
  }
  const basis = [...terms].filter(([name]) => name).map(([, vector]) => vector)
  const particular = terms.get('') ?? basis[0]?.map(() => ZERO)
  if (!particular) throw new Error('缺少解向量')
  return { particular, basis }
}

function readSolution(input: string): Solution {
  let text = clean(input).replace(/^(?:该)?(?:线性)?方程组\s*[:：]?\s*/, '')
  const status = STATUS.exec(text)
  let kind: Solution['kind'] | undefined
  if (status) {
    kind = status[1].includes('唯一') ? 'unique' : status[1].includes('多') ? 'infinite' : 'none'
    text = trimSeparators(text.slice(status[0].length).replace(/^\s*(?:为|是|:)\s*/, ''))
    if (kind === 'none') {
      if (text) throw new Error('无解时无需求解向量')
      return { kind }
    }
  }
  let particular: Q[]
  let basis: Q[][]
  text = text.replace(/^通解\s*(?:为|是|:)?\s*/, '')
    // 「（k 为任意常数）」「，k1,k2 为任意常数」这类说明去掉
    .replace(/(?:[,;]|[（(])\s*(?:其中\s*)?[a-zA-Z](?:_?\{?\d+\}?)?(?:\s*[,、]\s*[a-zA-Z](?:_?\{?\d+\}?)?)*\s*(?:为|是|均为|都是)\s*任意(?:实)?(?:常)?数\s*[)）]?\s*$/, '').trimEnd()
  const parts = [...text.matchAll(PARTS)]
  if (parts.length > 0) {
    if (parts[0].index !== 0 || parts.length !== 2 || parts[0][0].slice(0, 2) === parts[1][0].slice(0, 2)) {
      throw new Error('请分别写出一个特解与一组基础解系')
    }
    const first = trimSeparators(text.slice(parts[0][0].length, parts[1].index))
    const second = trimSeparators(text.slice(parts[1].index + parts[1][0].length))
    const [point, directions] = parts[0][0].startsWith('特解') ? [first, second] : [second, first]
    particular = singleVector(point)
    basis = vectorSequence(directions)
  } else if (/^[xX]_?\{?\d+\}?\s*=/.test(text)) {
    particular = componentVector(text)
    basis = []
  } else {
    text = text.replace(VECTOR_ASSIGNMENT, '')
      .replace(/[,、;]\s*[a-zA-Z\d_{},、\s]+\s*(?:∈|\\in)\s*(?:\\mathbb\s*\{?R\}?|ℝ|R)\s*$/i, '').trimEnd()
    const first = /^[[(]|^\\begin/.test(text) ? readVector(text) : null
    if (first && /^[;,、]/.test(first.rest)) {
      particular = first.vector
      basis = vectorSequence(first.rest)
    } else if (first && !first.rest) {
      particular = first.vector
      basis = []
    } else {
      ({ particular, basis } = vectorCombination(text))
    }
  }
  const inferred = basis.length ? 'infinite' : 'unique'
  if (kind && kind !== inferred) throw new Error('所给解向量与解的情况不一致')
  return { kind: inferred, particular, basis }
}

function verifySolution(expected: string, input: string): VerifyResult {
  const want = readSolution(expected)
  const got = readSolution(input)
  const normalized = got.kind === 'none' ? '无解'
    : got.kind === 'unique' ? vectorText(got.particular)
    : `特解：${vectorText(got.particular)}；基础解系：${got.basis.map(vectorText).join(',')}`
  if (want.kind !== got.kind) return outcome(normalized, '解的情况不对')
  if (want.kind === 'none' || got.kind === 'none') return outcome(normalized)
  const dim = want.particular.length
  if ([got.particular, ...got.basis].some((v) => v.length !== dim)) return outcome(normalized, `解向量须为 ${dim} 维`)
  const n = want.basis.length
  if (got.basis.length !== n || rank(got.basis) !== n) return outcome(normalized, `基础解系须含 ${n} 个线性无关的向量`)
  if (rank([...want.basis, ...got.basis]) !== n) return outcome(normalized, '所给基础解系未张成齐次解空间')
  const difference = got.particular.map((entry, i) => qSub(entry, want.particular[i]))
  return outcome(normalized, rank([...want.basis, difference]) === n ? undefined : '所给特解不满足原方程组')
}

const EIGEN_LABEL = /^(?:\\lambda|λ|lambda)(?:_?\{?\d+\}?)?\s*=\s*/i

const EIGEN_LISTS = /^(?:矩阵\s*A?\s*的)?(?:全部)?特征值\s*(?:分别)?\s*(?:为|是|:)?\s*(.+?)\s*[;,]?\s*(?:其|它们)?(?:各自)?(?:对应|相应)的?(?:线性无关的)?特征向量\s*(?:依次|分别)?\s*(?:为|是|:)?\s*(.+)$/

/** 「特征值 -1/2, 1, 3/2，对应特征向量 (1,1,0), (1,1,1), (1,0,1)」：两串按顺序配对 */
function readEigenLists(text: string): Map<string, Q[]> | null {
  const m = EIGEN_LISTS.exec(text)
  if (!m) return null
  const values = m[1].split(/[,、;]/).map((x) => x.trim().replace(EIGEN_LABEL, '')).filter(Boolean)
  const vectors = vectorSequence(m[2])
  if (values.length !== vectors.length) throw new Error('特征值和特征向量的个数对不上')
  const pairs = new Map<string, Q[]>()
  values.forEach((v, i) => {
    const value = qs(parseRational(v))
    if (pairs.has(value)) throw new Error(`特征值 ${value} 重复`)
    pairs.set(value, vectors[i])
  })
  return pairs
}

function readEigenpairs(input: string): Map<string, Q[]> {
  const lists = readEigenLists(clean(input).replace(/^特征值与特征向量\s*:\s*/, ''))
  if (lists) return lists
  const text = clean(input).replace(/^特征值与特征向量\s*:\s*/, '')
    .replace(/[,、]\s*(?=(?:\\lambda|λ|lambda)(?:_?\{?\d+\}?)?\s*=)/gi, ';')
  const pairs = new Map<string, Q[]>()
  for (const part of text.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean)) {
    const match = /^(.+?)\s*(?::|,|、|->|→|\\to\b)\s*(.+)$/.exec(part.replace(EIGEN_LABEL, ''))
    if (!match) throw new Error('请逐组写出特征值及其对应的特征向量')
    const value = qs(parseRational(match[1]))
    if (pairs.has(value)) throw new Error(`特征值 ${value} 重复`)
    pairs.set(value, singleVector(match[2].replace(/^(?:其)?(?:对应的)?特征向量\s*(?:为|是|:)\s*/, '')))
  }
  return pairs
}

function verifyEigenpairs(expected: string, input: string): VerifyResult {
  const want = readEigenpairs(expected)
  const got = readEigenpairs(input)
  const normalized = [...got].map(([value, vector]) => `${value}: ${vectorText(vector)}`).join('；')
  if (got.size !== want.size) return outcome(normalized, `应给出 ${want.size} 组特征值和特征向量`)
  for (const [value, v] of got) {
    const w = want.get(value)
    if (!w) return outcome(normalized, `${value} 不是所求的特征值`)
    if (v.length !== w.length || v.every(qIsZero) || rank([v, w]) !== 1) {
      return outcome(normalized, `${value} 所对应的特征向量不对`)
    }
  }
  return outcome(normalized)
}

// E(X)、EX、D(X)、DX、Var(X) 都认（教材和学生常写 EX、DX）
const MOMENT = /(?:^|[,、;\n])\s*(E\s*\(\s*X\s*\)|E\s*X|(?:D|Var)\s*\(\s*X\s*\)|D\s*X|数学期望|期望|均值|方差)\s*[=:≈]\s*([^,、;\n]+)/gi
type Distribution = { points: Map<string, Q>; mean: Q; variance: Q }

function readDistribution(input: string, support?: string[]): Distribution {
  const text = clean(input).replace(/^(?:X\s*的)?(?:分布列|分布律)\s*(?:为|是|:)?\s*/, '').replace(/\\operatorname\s*\{\s*Var\s*\}/gi, 'Var')
  const moments = new Map<string, Q>()
  const rest = trimSeparators(text.replace(MOMENT, (_, label: string, expression: string) => {
    const key = /^(?:E|数学期望|期望|均值)/i.test(label) ? 'mean' : 'variance'
    if (moments.has(key)) throw new Error('期望或方差重复')
    moments.set(key, parseRational(expression))
    return ''
  })).replace(/^(\\begin\{array\}\{[^}]*\}\s*)x\s*&/i, '$1')
    .replace(/(\\\\\s*(?:\\hline\s*)?)P\s*(?:\(\s*X\s*=\s*x\s*\))?\s*&/i, '$1')
  const mean = moments.get('mean')
  const variance = moments.get('variance')
  if (!mean || !variance) throw new Error('请给出期望 E(X) 和方差 D(X)')
  if (qCmp(variance, ZERO) < 0) throw new Error('方差须为非负数')

  const points = new Map<string, Q>()
  const add = (x: Q, p: Q): void => {
    const key = qs(x)
    if (points.has(key)) throw new Error(`随机变量的取值 ${key} 重复`)
    if (qCmp(p, ZERO) < 0 || qCmp(p, ONE) > 0) throw new Error('概率须在 0 与 1 之间')
    points.set(key, p)
  }
  if (/[:=≈]/.test(rest)) {
    for (const item of rest.split(/[,、;\n]+/)) {
      const match = /^\s*(?:P\s*\(\s*X\s*=\s*([^)]*)\s*\)|([^:=≈]+))\s*[:=≈]\s*(.+)$/i.exec(item)
      if (!match) throw new Error('请给出每个取值对应的概率')
      add(parseRational(match[1] ?? match[2]), probability(match[3]))
    }
  } else {
    const rows = parseMatrixInput(rest)
    if (rows.length === 2 && rows[0].length === support?.length) {
      rows[0].forEach((x, i) => add(x, rows[1][i]))
    } else if (rows.length === 1 && rows[0].length === support?.length) {
      rows[0].forEach((p, i) => add(q(support[i]), p))
    } else {
      for (const row of rows) {
        if (row.length !== 2) throw new Error('每个取值须对应一个概率')
        add(row[0], row[1])
      }
    }
  }
  return { points, mean, variance }
}

function verifyDistribution(expected: string, input: string): VerifyResult {
  const want = readDistribution(expected)
  const got = readDistribution(input, [...want.points.keys()])
  const normalized = `${[...got.points].map(([x, p]) => `${x}:${qs(p)}`).join(', ')}；E(X)=${qs(got.mean)}；D(X)=${qs(got.variance)}`
  if (want.points.size !== got.points.size) return outcome(normalized, '分布列的取值个数不对')
  for (const [x, expectedProb] of want.points) {
    const p = got.points.get(x)
    if (!p || !decimalMatches(expectedProb, p)) return outcome(normalized, `${x} 对应的概率不对`)
  }
  if (!decimalMatches(want.mean, got.mean)) return outcome(normalized, '期望不对')
  return outcome(normalized, decimalMatches(want.variance, got.variance) ? undefined : '方差不对')
}

function verifyDependence(expected: string, input: string): VerifyResult {
  const word = clean(input).replace(/^(?:该)?向量组\s*(?:是|为)?\s*/, '').replace(/\s*的$/, '').replace(/\s+/g, '')
  const normalized = /^(?:线性)?相关$/.test(word) ? '线性相关'
    : /^(?:线性)?(?:无关|独立|不相关)$/.test(word) ? '线性无关' : ''
  return normalized ? outcome(normalized, normalized === expected ? undefined : '线性相关性的判断不对')
    : outcome(word, '请填写线性相关或线性无关')
}

/** 复合答案沿用 text，用可展示的标题区分核对规则。其他文字答案继续走原有核对。 */
export function verifyStructuredText(expected: string, input: string): VerifyResult | null {
  const value = clean(expected)
  try {
    if (value === '线性相关' || value === '线性无关') return verifyDependence(value, input)
    if (/^线性方程组\s*:/.test(value)) return verifySolution(value, input)
    if (/^特征值与特征向量\s*:/.test(value)) return verifyEigenpairs(value, input)
    if (/^分布列\s*:/.test(value)) return verifyDistribution(value, input)
    if (/^概率\s*:/.test(value)) return verifyProbability(value, input, false)
    if (/^泊松概率\s*:/.test(value)) return verifyProbability(value, input, true)
    return null
  } catch (error) {
    return unreadable(input.trim(), error instanceof Error ? error.message : String(error))
  }
}
