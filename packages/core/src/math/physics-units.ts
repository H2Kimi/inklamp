// 数值换到同一单位后再比较。单位符号区分大小写，摄氏温度的零点单独处理。
interface Unit {
  dimension: string
  scale: number
  offset: number
}

const units = new Map<string, Unit>()
const superscripts = '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻'

function plain(text: string): string {
  return text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (power) =>
    '^' + Array.from(power, (c) => '0123456789+-'[superscripts.indexOf(c)]).join(''),
  ).normalize('NFKC').replace(/−/g, '-').replace(/\\mu\s*/g, 'μ')
    .replace(/\\mathrm\{([^{}]+)\}/g, '$1').replace(/\\[,;]/g, ' ').replace(/\$/g, '').trim()
}

function unitKey(raw: string): string {
  return plain(raw).replace(/\\cdot|[·⋅∙×*]/g, '·').replace(/\^\{([+-]?\d+)\}/g, '^$1')
    .replace(/\s*([/·^])\s*/g, '$1').replace(/\s+/g, '·')
}

type UnitRow = [scale: number, aliases: string, offset?: number]

function register(dimension: string, rows: UnitRow[]): void {
  for (const [scale, aliases, offset = 0] of rows) {
    for (const alias of aliases.split('|')) units.set(unitKey(alias), { dimension, scale, offset })
  }
}

register('length', [
  [1, 'm|米'], [1000, 'km|千米'], [0.1, 'dm|分米'], [0.01, 'cm|厘米'], [0.001, 'mm|毫米'], [1e-6, 'μm|um|微米'],
])
register('mass', [[1, 'kg|千克|公斤'], [0.001, 'g|克'], [1e-6, 'mg|毫克']])
register('time', [[1, 's|秒'], [0.001, 'ms|毫秒'], [1e-6, 'μs|us|微秒'], [1e-9, 'ns|纳秒'], [60, 'min|分钟']])
register('velocity', [
  [1, 'm/s|m·s^-1|米/秒|米每秒'], [0.01, 'cm/s|cm·s^-1|厘米/秒'], [0.001, 'mm/s'], [1000, 'km/s'], [1 / 3.6, 'km/h|千米/小时'],
])
register('acceleration', [[1, 'm/s²|m/s2|m·s^-2|米每二次方秒'], [0.01, 'cm/s²|cm/s2|cm·s^-2']])
register('force', [[1, 'N|牛|牛顿|kg·m/s²'], [0.001, 'mN|毫牛'], [1000, 'kN|千牛']])
register('impulse', [[1, 'N·s|Ns|牛秒|kg·m/s|kg·m·s^-1'], [0.001, 'mN·s|g·m/s']])
register('energy', [
  [1, 'J|焦|焦耳|N·m|Nm|kg·m²/s²'], [1000, 'kJ|千焦'], [0.001, 'mJ|毫焦'], [1e-6, 'μJ|uJ|微焦'], [1e-9, 'nJ|纳焦'],
])
register('inertia', [[1, 'kg·m²|kg·m2|kgm²'], [1e-4, 'kg·cm²'], [1e-7, 'g·cm²'], [0.001, 'g·m²']])
register('angularMomentum', [[1, 'kg·m²/s|kg·m²·s^-1|N·m·s|J·s'], [1e-7, 'g·cm²/s']])
register('angle', [[1, 'rad|弧度'], [Math.PI / 180, '°|度|deg']])
register('angularVelocity', [[1, 'rad/s|rad·s^-1|弧度/秒'], [Math.PI / 180, '°/s'], [2 * Math.PI / 60, 'r/min|rpm|转/分']])
register('angularAcceleration', [[1, 'rad/s²|rad/s2|rad·s^-2'], [Math.PI / 180, '°/s²']])
register('waveNumber', [[1, 'rad/m|rad·m^-1|m^-1|1/m'], [100, 'rad/cm|cm^-1|1/cm']])
register('frequency', [[1, 'Hz|赫兹|赫|s^-1|1/s'], [1000, 'kHz|千赫'], [1e6, 'MHz|兆赫']])
register('temperature', [[1, 'K|开尔文|开'], [1, '°C|摄氏度', 273.15]])
register('pressure', [[1, 'Pa|帕|帕斯卡|N/m²'], [1000, 'kPa|千帕'], [1e6, 'MPa|兆帕']])
register('ratio', [[0.01, '%|百分比'], [1, '1|无量纲']])
register('field', [[1, 'N/C|V/m|牛/库|伏/米'], [1000, 'kN/C|kV/m'], [100, 'V/cm']])
register('voltage', [[1, 'V|伏|伏特'], [1000, 'kV|千伏'], [0.001, 'mV|毫伏'], [1e-6, 'μV|uV|微伏']])
register('capacitance', [[1, 'F|法|法拉'], [0.001, 'mF|毫法'], [1e-6, 'μF|uF|微法|微法拉'], [1e-9, 'nF|纳法'], [1e-12, 'pF|皮法']])
register('magneticField', [[1, 'T|特|特斯拉|Wb/m²'], [0.001, 'mT|毫特'], [1e-6, 'μT|uT|微特'], [1e-9, 'nT|纳特']])
register('current', [[1, 'A|安|安培'], [0.001, 'mA|毫安'], [1e-6, 'μA|uA|微安']])
register('flux', [[1, 'Wb|韦|韦伯|T·m²|V·s'], [0.001, 'mWb|毫韦'], [1e-6, 'μWb|uWb|微韦']])
register('circulation', [[1, 'T·m'], [0.001, 'mT·m'], [1e-6, 'μT·m|uT·m']])

export function convertPhysicsUnit(value: number, from: string, to: string): number | undefined {
  const source = units.get(unitKey(from))
  const target = units.get(unitKey(to))
  if (!source || !target || source.dimension !== target.dimension) return undefined
  return source === target ? value : (value * source.scale + (source.offset - target.offset)) / target.scale
}

const decimal = '(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?'
const magnitude = new RegExp(`^([+-]?)(?:(${decimal})\\s*\\*?\\s*(π)|(π)|(${decimal}))(?:\\s*/\\s*([+-]?${decimal}))?\\s*(.*)$`, 'u')

/** 支持小数、分数、π 的倍数和科学记数法，其余字符全部留给单位检查。 */
export function readPhysicsQuantity(input: string): { value: number; unit: string } | undefined {
  if (!input || input.length > 180) return undefined
  const raw = plain(input).replace(/\\pi\b|pi/gi, 'π').replace(/\\times/g, '×')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
    .replace(/\s*[×*·]\s*10\s*\^\s*\{?([+-]?\d+)\}?/g, 'e$1')
    .replace(/^([+-]?)10\s*\^\s*\{?([+-]?\d+)\}?/, (_, sign, exponent) => `${sign}1e${exponent}`)
  const match = magnitude.exec(raw)
  if (!match) return undefined
  const [, sign, factor, multiplePi, singlePi, number, divisor, unit] = match
  const coefficient = factor ?? number ?? '1'
  const numerator = Number(coefficient) * (multiplePi || singlePi ? Math.PI : 1)
  const denominator = Number(divisor ?? 1)
  if (!Number.isFinite(denominator) || denominator === 0) return undefined
  const value = (sign === '-' ? -numerator : numerator) / denominator
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(coefficient.split(/[eE]/)[0]))) return undefined
  return { value, unit: unit.trim() }
}
