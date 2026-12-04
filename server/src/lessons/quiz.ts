/** 在题号分配之前核对口答判据。能从条件直接计算时，题面优先于老师提供的算式。 */
import { math, tutor, type GradeSource } from '@exam/core'
import { oralNumber } from '@exam/core/math/verify-oral.ts'
import { close } from '@exam/core/math/verify-calculus.ts'
import { cofactorQuizKey, cofactorQuizSteps } from './questions.ts'
import { asksCalendarDate, datedFact } from './calendar.ts'
import { magnitude, unitSuffix } from './units.ts'

export interface OralQuiz { stem: string; answers: string[]; calculation?: string; source?: GradeSource; checkedCalculation?: string }

const smallInteger = '(\\d{1,3}|[一二两三四五六七八九十])'
const integer = (s: string) => s === '两' ? 2 : /^\d+$/.test(s) ? Number(s) : '〇一二三四五六七八九十'.indexOf(s)
const shape = new RegExp(smallInteger + '行' + smallInteger + '列')
const identityOrder = new RegExp(smallInteger + '阶单位矩阵')
const element = new RegExp('第' + smallInteger + '行第' + smallInteger + '列')

function matrixFact(stem: string, parent: string) {
  // 只在本题没有自己的矩阵条件时借用原题。两组不同的形状不能拼成一道题。
  const context = shape.test(stem) || identityOrder.test(stem) ? stem : stem + ' ' + parent
  const specified = new RegExp('^' + smallInteger + '(行|列)矩阵的(行|列)数是多少[？?]$').exec(stem)
  if (specified && specified[2] === specified[3]) return String(integer(specified[1]))
  if (/单位矩阵/.test(context)) {
    if (/^单位矩阵(?:的)?主对角线上(?:的元素)?是几/.test(stem)) return '1'
    const order = identityOrder.exec(stem)
    if (order && /非零元素有几个/.test(stem)) return String(integer(order[1]))
    const at = element.exec(stem)
    if (at && (at.index === 0 || /(?:单位矩阵|这个矩阵|该矩阵)/.test(stem)) && /的值是多少/.test(stem)) {
      return integer(at[1]) === integer(at[2]) ? '1' : '0'
    }
  }
  const dims = !/转置|乘积|相乘|拼接|划去|删除/.test(stem) && shape.exec(context)
  if (dims && /(?:矩阵|行|列)/.test(context)) {
    if (/共有几个(?:数|元素)?[？?]/.test(stem)) return String(integer(dims[1]) * integer(dims[2]))
    if (/有几行[？?]/.test(stem)) return String(integer(dims[1]))
    if (/有几列[？?]/.test(stem)) return String(integer(dims[2]))
  }
  const rows = new RegExp(smallInteger + '排数字每排有' + smallInteger + '个').exec(stem)
  if (rows && /按排写成矩阵后有几行/.test(stem)) return String(integer(rows[1]))
}

/** 只接题面同时给全操作数与目标的点积、矩阵乘积单元素。 */
function productEntry(stem: string) {
  const t = math.normalizeMathChars(stem).replace(/\s+/g, '')
  const dot = /^(?:已知|设)?向量a=\(([-+\d.,]+)\),b=\(([-+\d.,]+)\),求a\*b[。?]/i.exec(t)
  if (dot) {
    const rows = dot.slice(1).map(row => row.split(','))
    if (rows[0].length !== rows[1].length || rows[0].length > 12 ||
      rows.some(row => row.some(n => !/^[+-]?\d+(?:\.\d+)?$/.test(n)))) return
    return math.qs(rows[0].reduce((sum, n, i) => math.qAdd(sum, math.qMul(math.q(n), math.q(rows[1][i]))), math.ZERO))
  }
  const target = /[,。]求(AB|BA)的\(([1-9]),([1-9])\)元[。?]/.exec(t)
  if (!target || !/A=\\begin/.test(t) || !/B=\\begin/.test(t)) return
  try {
    const [a, b, ...other] = math.extractLatexMatrices(stem)
    if (!a || !b || other.length || t.indexOf('A=') > t.indexOf('B=') ||
      [a,b].some(m => m.rows.length > 12 || m.rows.some(row => row.length > 12))) return
    const [left, right] = target[1] === 'AB' ? [a.rows, b.rows] : [b.rows, a.rows]
    const n = math.matMul(left, right)[Number(target[2]) - 1]?.[Number(target[3]) - 1]
    return n && math.qs(n)
  } catch { return }
}

/** 两色球不放回，同色连抽的条件概率，只匹配已明确第一次、第二次事件的题。 */
function redDraw(stem: string) {
  if (!/不放回/.test(stem) || !/第一次(?:取到|取走|抽到)红球/.test(stem) || !/第二次(?:也)?(?:取到|抽到)红球/.test(stem)) return
  const counts = /(?:盒|袋)[^。；]{0,12}?有\s*(\d{1,3})\s*(?:个|枚)红球[和、，,]\s*(\d{1,3})\s*(?:个|枚)白球/.exec(stem)
  if (!counts || !/(?:已知[^。]{0,30}求[^。]*(?:第二次|P\(B\|A\))|求第二次[^。]*概率)/.test(stem) ||
    /(?:黑球|蓝球|绿球|添入|放入|至少|至多)/.test(stem)) return
  const red = Number(counts[1]), white = Number(counts[2])
  if (!red || !white) return
  const total = red + white - 1
  return { red, white, total, answer: math.qs(math.qDiv(math.q(red - 1), math.q(total))) }
}

export function oralSteps(stem: string) {
  const q = redDraw(stem)
  if (!q) return cofactorQuizSteps(stem)?.map(step => ({ ...step, source: 'program' as const }))
  const setup = `原有 ${q.red} 个红球、${q.white} 个白球，已经取走一个红球且不放回。`
  return [
    { source: 'program' as const, stem: setup + '现在一共还有几个球？', answers: [String(q.total)] },
    { source: 'program' as const, stem: setup + '现在还有几个红球？', answers: [String(q.red - 1)] },
    { source: 'program' as const, stem: setup + '再随机取一个，取到红球的概率是多少？', answers: [q.answer] },
  ]
}

/** 识记时长只取刚讲的同一事件，须有明确天数且能用起止日期复算。 */
function taughtDays(stem: string, evidence: string) {
  if (!/(?:多少|几)天/.test(stem)) return
  const paragraph = evidence.split(/\n\s*\n/).find(p => /(?:前后|历时|持续|共计)\s*\d+\s*天/.test(p))
  if (!paragraph || ![...stem.matchAll(/[\p{Script=Han}]{4,}/gu)].some(m =>
    Array.from({ length: m[0].length - 3 }, (_, i) => m[0].slice(i, i + 4)).some(part => paragraph.includes(part)))) return
  const periods = [...paragraph.matchAll(/(?:前后|历时|持续|共计)\s*(\d+)\s*天/g)]
  const dates = [...paragraph.matchAll(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)]
  if (periods.length !== 1 || dates.length !== 2 || !dates[0][1]) return
  const days = dates.map(d => {
    const year = Number(d[1] || dates[0][1]), month = Number(d[2]) - 1, day = Number(d[3])
    const date = new Date(Date.UTC(year, month, day))
    return date.getUTCMonth() === month && date.getUTCDate() === day ? date.getTime() / 86_400_000 : NaN
  })
  const n = Number(periods[0][1]), span = days[1] - days[0]
  if (span >= 0 && (span === n || span + 1 === n)) return String(n)
}

/** 只从完整的一次参数方程读系数，平方项、额外项和多个同名方程都不猜。 */
function parameterCoefficient(stem: string) {
  const text = math.normalizeMathChars(stem).replace(/[\s$]/g, '')
  const target = /([xyz])(?:这一式里|的表达式里|式中)t的系数|在参数方程([xyz])=[^,。?]+中,t的系数/.exec(text)
  if (!target) return
  const variable = target[1] ?? target[2]
  const assignments = [...text.matchAll(new RegExp(variable + '=([^,。?中]+)', 'g'))]
  if (assignments.length !== 1) return
  const line = /^[-+]?\d+(?:\.\d+)?([+-])(\d+(?:\.\d+)?)?t$/.exec(assignments[0][1])
  if (line) return (line[1] === '-' ? '-' : '') + (line[2] ?? '1')
}

/** 按题面明确要求舍入。只有列式中的数值都能在题面找到才采用近似判据。 */
function requestedRounding(stem: string, expression: string, value: number) {
  const digits = '零一二三四五六七八九'
  const places = /(?:保留(?:到小数点后)?|精确到小数点后)\s*([0-9零一二两三四五六七八九])\s*位(?:小数)?(?!有效)/.exec(stem)
  const figures = /(?:取|保留)\s*([1-9一二两三四五六七八九])\s*位有效数字/.exec(stem)
  const request = figures ?? places
  if (!request || /五成双|五取偶|向上取整|向下取整|截断/.test(stem)) return
  const token = request[1]
  const literals = /\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi
  const given = new Set(Array.from(stem.replace(request[0], '').matchAll(literals), m => Number(m[0])))
  if (Array.from(expression.matchAll(literals)).some(m => !given.has(Number(m[0])))) return
  const n = token === '两' ? 2 : /\d/.test(token) ? Number(token) : digits.indexOf(token)
  if (value === 0) return 0
  const exact = math.tryParseRational(expression)
  if (!exact) return Number(new Intl.NumberFormat('en-US', { useGrouping: false,
    ...(figures ? { maximumSignificantDigits: n } : { maximumFractionDigits: n }) }).format(value))
  // 有理数按分子分母做四舍五入，避免二进制近似把恰好一半舍向错误的一边。
  const decimalPlaces = figures ? n - 1 - Math.floor(Math.log10(Math.abs(value))) : n
  const scale = 10n ** BigInt(Math.abs(decimalPlaces))
  const numerator = exact.n < 0n ? -exact.n : exact.n
  const scaled = decimalPlaces >= 0 ? numerator * scale : numerator
  const divisor = decimalPlaces >= 0 ? exact.d : exact.d * scale
  const rounded = (2n * scaled + divisor) / (2n * divisor)
  return Number((exact.n < 0n ? '-' : '') + rounded + 'e' + -decimalPlaces)
}

/** 中段为 c x、右段恒为 1 时，右连续允许端点有跳跃。仅题干给出的三段不能唯一确定 c。 */
function ambiguousDistribution(stem: string) {
  const text = math.normalizeMathChars(stem).replace(/[\s$]/g, '').replace(/\\(?:leq?|geq?)(?![a-z])/g, s => s.startsWith('\\l') ? '≤' : '≥')
  // 完整匹配条件和问题，题里另给连续性、点概率或明确求最大值时都不适用。
  const form = /^(?:设|已知)?(?:随机变量X的)?分布函数(?:F\(x\))?(?:为|如下)?:当?x<0时F\(x\)=0;当?0≤x<(\d+(?:\.\d+)?)时F\(x\)=([a-z])x;当?x≥\1时F\(x\)=1[。,](?:已知F是分布函数,)?求(?:常数|参数)?\2(?:的值)?(?:\(填一个数\))?[。?]?$/.exec(text)
  return !!form && Number(form[1]) > 0
}

export function checkOralQuiz(q: OralQuiz, parent = '', evidence = ''): string | undefined {
  q.source = 'tutor'
  delete q.checkedCalculation
  if (ambiguousDistribution(q.stem)) return '题面没有给出端点左连续或点概率，系数有多个可能值。请给齐条件再独立求解。'
  // 一个点电荷位于原点一侧时，正电荷的场背离它、负电荷的场指向它。多电荷叠加须另算。
  const charge = /^(?:一个|一)?点电荷([+-]?)((?:\d+\.)?\d+)(?:[npμm]?C|库仑)位于原点([左右])侧(?:\d+(?:\.\d+)?(?:[cmk]?m|米)处)?。原点处它产生的(?:电)?场强(?:方向)?指向哪一侧[?？]/.exec(math.normalizeMathChars(q.stem).replace(/\s/g, ''))
  if (charge && Number(charge[2]) > 0) {
    const side = charge[1] === '-' ? charge[3] : charge[3] === '右' ? '左' : '右'
    q.answers = [side, '向' + side]
    q.source = 'program'
    return
  }
  const simple = new RegExp('^(?:把|求|计算)?' + smallInteger + '(加|减|乘以?)' + smallInteger + '[，,](?:和|差|积)是多少[？?]$').exec(q.stem)
  const arithmetic = simple && (simple[2] === '加' ? integer(simple[1]) + integer(simple[3]) :
    simple[2] === '减' ? integer(simple[1]) - integer(simple[3]) : integer(simple[1]) * integer(simple[3]))
  // 同一函数、同一横坐标时，一阶导数等于给定的切线斜率。
  const tangent = /^设函数y=([a-z])\(x\)在x=([-+]?\d+)处的切线斜率为([-+]?\d+(?:\.\d+)?)。按导数的几何意义,\1[′']\(\2\)等于多少\?/.exec(math.normalizeMathChars(q.stem).replace(/\s/g, ''))
  const direct = arithmetic != null ? String(arithmetic) : tangent?.[3] ?? cofactorQuizKey(q.stem) ?? productEntry(q.stem) ?? redDraw(q.stem)?.answer ?? matrixFact(q.stem, parent) ?? parameterCoefficient(q.stem) ?? taughtDays(q.stem, evidence)
  if (direct !== undefined) {
    const expected = Number(direct.includes('/') ? oralNumber(direct) : direct)
    const kept = q.answers.filter(a => magnitude(a, q.stem) === expected)
    q.answers = kept.length ? kept : [direct]
    q.source = 'program'
    if (simple) q.checkedCalculation = integer(simple[1]) + (simple[2] === '加' ? '+' : simple[2] === '减' ? '-' : '*') + integer(simple[3])
    return
  }
  if (asksCalendarDate(q.stem, q.answers) && q.answers.some(a => /^\d{4}(?:年|[./-]\d|$)/.test(a))) {
    return datedFact(q.stem, q.answers, evidence) ? undefined : '史实日期须有同一事件的课堂依据，不能用算式代替。'
  }
  const numeric = q.answers.map(a => magnitude(a, q.stem))
  if (!numeric.some(n => n !== undefined) &&
    !/(?:只填|填一?个|只写)(?:一个)?数(?:值|字|[。？）])/.test(q.stem) &&
    !q.answers.some(a => /\d/.test(a) && /^[0-9\s.$()^*/!√π+−-]+$/.test(a) || unitSuffix.test(a) && /^[-+−]?\d/.test(a))) return
  if (!q.calculation) return '缺少从题设代入数值的 calculation 算式。可改问一个术语，或换成能写出算式的计算题。'
  const value = oralNumber(q.calculation)
  if (value === undefined) return 'calculation 需要是只有数值、四则、乘方、π 或常用函数的有限实数算式。'
  if (!/[*/^×÷·π√!]|\\(?:frac|sqrt)|[\d)]\s*[+−-]|[a-z]+\s*\(/i.test(q.calculation)) {
    return 'calculation 只抄了结果。请从题目条件列出实际运算。'
  }
  // 一份模型列式也可能只在检验候选值。例如将拐点横坐标代入二阶导数会算得零。
  // 无法从题面独立判定哪一个才是目标量时退回整题。
  const rounded = requestedRounding(q.stem, q.calculation, value)
  const valid = q.answers.filter((_, i) => numeric[i] !== undefined && (close(numeric[i]!, value) || numeric[i] === rounded))
  if (!valid.length) return '算式「' + tutor.sanitizeMaterial(q.calculation, 160) + '」算得 ' + value + '，与给定答案「' +
    tutor.sanitizeMaterial(q.answers.join('、'), 160) + '」不符。请列能直接求出目标量的算式，不要只代回候选值。'
  q.source = 'program'
  q.checkedCalculation = q.calculation
  const hasResult = valid.some(a => {
    const n = oralNumber(a)
    return n !== undefined && (rounded === undefined || n === rounded)
  })
  q.answers = hasResult ? valid : [...valid, String(rounded ?? value)]
}
