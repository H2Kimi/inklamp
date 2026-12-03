/**
 * Word 自动编号（numbering.xml）：按 abstractNum 计数，渲染「1．」「一、」「（1）」「①」这类标签。
 * 考试卷常用自动编号给题目编号，不渲染的话题号就丢了。
 */
import { child, kids, attr, isOn, type XElement } from './xml.ts'

interface LvlDef {
  start: number
  fmt: string
  text: string
  suff: string
  isLgl: boolean
}

interface NumDef {
  abs: string
  starts: Map<number, number> // lvlOverride/startOverride
  lvls: Map<number, LvlDef> // lvlOverride 里直接给的级别定义
}

function readLvl(lvl: XElement): LvlDef {
  return {
    start: Number(attr(child(lvl, 'w:start'), 'w:val') ?? '1') || 0,
    fmt: attr(child(lvl, 'w:numFmt'), 'w:val') ?? 'decimal',
    text: attr(child(lvl, 'w:lvlText'), 'w:val') ?? '',
    suff: attr(child(lvl, 'w:suff'), 'w:val') ?? 'tab',
    isLgl: !!child(lvl, 'w:isLgl') && isOn(child(lvl, 'w:isLgl')),
  }
}

const CN = '零一二三四五六七八九'

function chineseNumber(n: number): string {
  if (n <= 0) return String(n)
  if (n < 10) return CN[n]
  if (n < 20) return '十' + (n % 10 ? CN[n % 10] : '')
  if (n < 100) return CN[Math.floor(n / 10)] + '十' + (n % 10 ? CN[n % 10] : '')
  if (n < 1000) {
    const rest = n % 100
    const head = CN[Math.floor(n / 100)] + '百'
    if (!rest) return head
    return head + (rest < 10 ? '零' + CN[rest] : rest < 20 ? '一' + chineseNumber(rest) : chineseNumber(rest))
  }
  return String(n)
}

function roman(n: number): string {
  if (n <= 0 || n >= 4000) return String(n)
  const table: [number, string][] = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
    [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ]
  let s = ''
  for (const [v, r] of table) while (n >= v) {
    s += r
    n -= v
  }
  return s
}

function letters(n: number): string {
  if (n <= 0) return String(n)
  const ch = String.fromCharCode(65 + ((n - 1) % 26))
  return ch.repeat(Math.floor((n - 1) / 26) + 1)
}

export function formatNumber(n: number, fmt: string): string {
  switch (fmt) {
    case 'decimal':
      return String(n)
    case 'decimalZero':
      return n < 10 ? `0${n}` : String(n)
    case 'upperLetter':
      return letters(n)
    case 'lowerLetter':
      return letters(n).toLowerCase()
    case 'upperRoman':
      return roman(n)
    case 'lowerRoman':
      return roman(n).toLowerCase()
    case 'chineseCounting':
    case 'chineseCountingThousand':
    case 'japaneseCounting':
    case 'taiwaneseCounting':
    case 'taiwaneseCountingThousand':
    case 'ideographDigital':
      return chineseNumber(n)
    case 'chineseLegalSimplified':
      return chineseNumber(n).replace(/[一二三四五六七八九十百]/g, (c) => '壹贰叁肆伍陆柒捌玖拾佰'['一二三四五六七八九十百'.indexOf(c)])
    case 'ideographTraditional':
      return '甲乙丙丁戊己庚辛壬癸'[(n - 1) % 10] ?? String(n)
    case 'ideographZodiac':
      return '子丑寅卯辰巳午未申酉戌亥'[(n - 1) % 12] ?? String(n)
    case 'decimalEnclosedCircle':
    case 'decimalEnclosedCircleChinese':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : `(${n})`
    case 'decimalEnclosedParen':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x2474 + n - 1) : `(${n})`
    case 'decimalEnclosedFullstop':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x2488 + n - 1) : `${n}.`
    case 'decimalFullWidth':
    case 'decimalFullWidth2':
      return String(n).replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d)))
    case 'none':
      return ''
    default:
      return String(n)
  }
}

export interface NumberingLabel {
  label: string
  bullet: boolean
  suffix: string
}

export class Numbering {
  private readonly abstracts = new Map<string, Map<number, LvlDef>>()
  private readonly nums = new Map<string, NumDef>()
  private readonly counters = new Map<string, number[]>()
  private readonly usedNums = new Set<string>()

  constructor(root: XElement | null) {
    const numbering = root ? (child(root, 'w:numbering') ?? root) : null
    if (!numbering) return
    for (const a of kids(numbering, 'w:abstractNum')) {
      const id = a.attrs['w:abstractNumId'] ?? ''
      const lvls = new Map<number, LvlDef>()
      for (const l of kids(a, 'w:lvl')) lvls.set(Number(l.attrs['w:ilvl'] ?? '0'), readLvl(l))
      this.abstracts.set(id, lvls)
    }
    for (const n of kids(numbering, 'w:num')) {
      const id = n.attrs['w:numId'] ?? ''
      const def: NumDef = { abs: attr(child(n, 'w:abstractNumId'), 'w:val') ?? '', starts: new Map(), lvls: new Map() }
      for (const o of kids(n, 'w:lvlOverride')) {
        const ilvl = Number(o.attrs['w:ilvl'] ?? '0')
        const so = child(o, 'w:startOverride')
        if (so) def.starts.set(ilvl, Number(attr(so, 'w:val') ?? '1'))
        const lvl = child(o, 'w:lvl')
        if (lvl) def.lvls.set(ilvl, readLvl(lvl))
      }
      this.nums.set(id, def)
    }
  }

  private lvlDef(num: NumDef, ilvl: number): LvlDef | undefined {
    return num.lvls.get(ilvl) ?? this.abstracts.get(num.abs)?.get(ilvl)
  }

  /** 遇到一个编号段落：计数 +1 并返回标签 */
  next(numId: string, ilvl: number): NumberingLabel | null {
    const num = this.nums.get(numId)
    if (!num) return null
    const lvl = this.lvlDef(num, ilvl)
    if (!lvl) return null
    const key = num.abs || `num:${numId}`
    const counters = this.counters.get(key) ?? []
    if (!this.usedNums.has(numId)) {
      this.usedNums.add(numId)
      for (const [l, start] of num.starts) {
        counters[l] = start - 1
        counters.length = Math.max(counters.length, l + 1)
      }
    }
    counters[ilvl] = (counters[ilvl] ?? lvl.start - 1) + 1
    counters.length = ilvl + 1 // 更深的级别重新计数
    this.counters.set(key, counters)
    const suffix = lvl.suff === 'space' ? ' ' : lvl.suff === 'nothing' ? '' : '\t'
    if (lvl.fmt === 'bullet') return { label: '', bullet: true, suffix: '' }
    const label = lvl.text.replace(/%(\d)/g, (_m, d: string) => {
      const l = Number(d) - 1
      const def = this.lvlDef(num, l) ?? lvl
      const v = counters[l] ?? def.start
      return formatNumber(v, lvl.isLgl ? 'decimal' : def.fmt)
    })
    return { label, bullet: false, suffix: label ? suffix : '' }
  }
}
