/**
 * OMML（Word/PowerPoint 公式）→ LaTeX。
 *
 * 覆盖：分式、上下标（含左上下标）、根式、定界符、矩阵/行列式/分段（m:d 包 m:m 或 m:eqArr）、
 * 求和积分等大型运算符、重音、上下划线、函数（含 lim 下标）、上下组合字符、方程组、
 * 方框、幻影，以及常见 Unicode 符号到 LaTeX 命令的映射。
 * 不认识的元素按顺序递归转换子元素，不会丢内容。
 */
import { parseXml, child, kids, isOn, chooseAlternate, textContent, type XElement } from './xml.ts'
import { UNICODE_TO_LATEX, COMBINING_ACCENT, INVISIBLE_RE, decodeMathAlnum, mapSymbolFontChar, type MathVariant } from './symbols.ts'

interface MCtx {
  inFName: boolean
  inEqArr: boolean
}

const BASE_CTX: MCtx = { inFName: false, inEqArr: false }

/** 一个 <m:oMath>/<m:oMathPara> 片段 → LaTeX（不带 $） */
export function ommlToLatex(ommlXml: string): string {
  const doc = parseXml(ommlXml)
  const roots: XElement[] = []
  const find = (el: XElement) => {
    for (const c of kids(el)) {
      if (c.name === 'm:oMathPara' || c.name === 'm:oMath') roots.push(c)
      else find(c)
    }
  }
  find(doc)
  if (!roots.length) return tidy(convSeq(doc, BASE_CTX))
  return roots
    .map((r) => mathToLatex(r))
    .filter(Boolean)
    .join(' ')
}

/** 已解析好的 m:oMath / m:oMathPara 元素 → LaTeX */
export function mathToLatex(el: XElement): string {
  return tidy(conv(el, BASE_CTX))
}

/** 去掉首尾空白和多余的空格命令 */
function tidy(s: string): string {
  let t = s.replace(/[ \t\n]+/g, ' ').trim()
  for (;;) {
    const before = t
    t = t.replace(/^(\\ |\\quad|\\,|~)\s*/, '').replace(/\s*(\\ |\\quad|\\,|~)$/, '')
    t = t.trim()
    if (t === before) break
  }
  return t
}

/* ------------------------------ 拼接与包裹 ------------------------------ */

/** 拼接 LaTeX 片段：命令后面紧跟字母时补一个空格 */
export function joinTex(parts: string[]): string {
  const out: string[] = []
  let endsInCommand = false
  let endsInSlash = false
  for (const p of parts) {
    if (!p) continue
    if (endsInCommand && /^[A-Za-z]/.test(p)) out.push(' ')
    // 只检查当前片段，长公式不反复扫描已经拼好的前缀。
    endsInCommand = /\\[A-Za-z]+$/.test(p) || (endsInSlash && /^[A-Za-z]+$/.test(p))
    endsInSlash = p.endsWith('\\')
    out.push(p)
  }
  return out.join('')
}

function matchBrace(s: string, open: number): number {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** 字符串整体是不是一个可以直接挂上下标的“原子” */
function isAtom(s: string): boolean {
  if (!s) return false
  if (Array.from(s).length === 1) return true
  if (/^\\[A-Za-z]+$/.test(s)) return true
  if (s[0] === '{' && matchBrace(s, 0) === s.length - 1) return true
  // \cmd{...}（单参数，如 \mathrm{T}、\hat{x}、\sqrt{x}）
  const m = /^\\[A-Za-z]+(\[[^\]]*\])?\{/.exec(s)
  if (m && matchBrace(s, m[0].length - 1) === s.length - 1) return true
  // \begin{env}...\end{env}
  const env = /^\\begin\{([A-Za-z*]+)\}/.exec(s)
  if (env && s.endsWith(`\\end{${env[1]}}`) && s.split(`\\begin{${env[1]}}`).length === 2) return true
  // \left...\right 整体
  if (s.startsWith('\\left')) {
    const re = /\\(left|right)(?![A-Za-z])/g
    let depth = 0
    let m2: RegExpExecArray | null
    while ((m2 = re.exec(s))) {
      depth += m2[1] === 'left' ? 1 : -1
      if (depth === 0) {
        const rest = s.slice(m2.index + 6)
        // \right 后面只剩一个定界符
        return /^(\\[A-Za-z]+|\\\||\\\{|\\\}|.)$/.test(rest)
      }
    }
  }
  return false
}

function wrapBase(s: string): string {
  if (!s) return '{}'
  return isAtom(s) ? s : `{${s}}`
}

/** 上下标内容：单个字符不加花括号，其余都加 */
function wrapScript(s: string): string {
  const cps = Array.from(s)
  if (cps.length === 1 && s !== '\\' && s !== '{' && s !== '}') return s
  return `{${s}}`
}

/* ------------------------------ 元素分派 ------------------------------ */

function convSeq(el: XElement | undefined, ctx: MCtx): string {
  if (!el) return ''
  const parts: string[] = []
  for (const c of el.children) if (c.type === 'el') parts.push(conv(c, ctx))
  return joinTex(parts)
}

/** 参数容器（m:e / m:sub / ...）里去掉属性节点和空 run 后，只剩一个元素时返回它 */
function soleChild(el: XElement | undefined): XElement | undefined {
  if (!el) return undefined
  const real = kids(el).filter((c) => {
    if (c.name.endsWith('Pr')) return false
    if (c.name === 'm:r') return textContent(c).replace(INVISIBLE_RE, '').trim() !== ''
    if (c.name.startsWith('w:bookmark') || c.name === 'w:proofErr') return false
    return true
  })
  return real.length === 1 ? real[0] : undefined
}

function prVal(pr: XElement | undefined, name: string): string | undefined {
  const el = child(pr, name)
  return el ? (el.attrs['m:val'] ?? el.attrs.val) : undefined
}

/** 读 begChr/endChr 之类：元素缺省用默认值；有元素但值为空串表示“没有” */
function chrVal(pr: XElement | undefined, name: string, def: string): string {
  const el = child(pr, name)
  if (!el) return def
  const v = el.attrs['m:val'] ?? el.attrs.val
  return v === undefined ? def : v
}

function conv(el: XElement, ctx: MCtx): string {
  switch (el.name) {
    case 'm:oMathPara': {
      const items = kids(el, 'm:oMath').map((m) => conv(m, ctx)).filter(Boolean)
      return items.join(' \\\\ ')
    }
    case 'm:oMath':
    case 'm:e':
    case 'm:num':
    case 'm:den':
    case 'm:sub':
    case 'm:sup':
    case 'm:deg':
    case 'm:lim':
    case 'm:box':
      return convSeq(el, ctx)
    case 'm:r':
      return runToLatex(el, ctx)
    case 'm:f':
      return convFrac(el, ctx)
    case 'm:sSub': {
      const b = baseOf(child(el, 'm:e'), ctx)
      return `${b}_${wrapScript(convSeq(child(el, 'm:sub'), ctx))}`
    }
    case 'm:sSup': {
      const b = baseOf(child(el, 'm:e'), ctx)
      return `${b}^${wrapScript(convSeq(child(el, 'm:sup'), ctx))}`
    }
    case 'm:sSubSup': {
      const b = baseOf(child(el, 'm:e'), ctx)
      const sub = convSeq(child(el, 'm:sub'), ctx)
      const sup = convSeq(child(el, 'm:sup'), ctx)
      return `${b}_${wrapScript(sub)}^${wrapScript(sup)}`
    }
    case 'm:sPre': {
      const sub = convSeq(child(el, 'm:sub'), ctx)
      const sup = convSeq(child(el, 'm:sup'), ctx)
      const e = convSeq(child(el, 'm:e'), ctx)
      return `{}_${wrapScript(sub)}^${wrapScript(sup)}${wrapBase(e)}`
    }
    case 'm:rad': {
      const pr = child(el, 'm:radPr')
      const hide = isOn(child(pr, 'm:degHide'), 'm:val')
      const deg = hide ? '' : convSeq(child(el, 'm:deg'), ctx)
      const e = convSeq(child(el, 'm:e'), ctx)
      return deg ? `\\sqrt[${deg}]{${e}}` : `\\sqrt{${e}}`
    }
    case 'm:d':
      return convDelim(el, ctx)
    case 'm:m':
      return `\\begin{matrix}${matrixBody(el, ctx)}\\end{matrix}`
    case 'm:eqArr':
      return convEqArr(el, ctx)
    case 'm:nary':
      return convNary(el, ctx)
    case 'm:acc':
      return convAcc(el, ctx)
    case 'm:bar': {
      const pos = prVal(child(el, 'm:barPr'), 'm:pos') ?? 'bot'
      const e = convSeq(child(el, 'm:e'), ctx)
      return pos === 'top' ? `\\overline{${e}}` : `\\underline{${e}}`
    }
    case 'm:borderBox':
      return `\\boxed{${convSeq(child(el, 'm:e'), ctx)}}`
    case 'm:func': {
      const name = convSeq(child(el, 'm:fName'), { ...ctx, inFName: true })
      const e = convSeq(child(el, 'm:e'), ctx)
      return joinTex([name, e])
    }
    case 'm:fName':
      return convSeq(el, { ...ctx, inFName: true })
    case 'm:limLow':
    case 'm:limUpp':
      return convLim(el, ctx)
    case 'm:groupChr':
      return convGroupChr(el, ctx)
    case 'm:phant': {
      const pr = child(el, 'm:phantPr')
      const showEl = child(pr, 'm:show')
      const show = showEl ? isOn(showEl, 'm:val') : true
      const e = convSeq(child(el, 'm:e'), ctx)
      return show ? e : `\\phantom{${e}}`
    }
    case 'mc:AlternateContent':
      return convSeq(chooseAlternate(el), ctx)
    case 'w:r':
      return wordRunInMath(el)
    case 'w:del':
    case 'w:moveFrom':
      return ''
    default:
      if (el.name.endsWith('Pr')) return '' // 各种属性节点：m:fPr、m:ctrlPr、w:rPr ...
      if (el.name.startsWith('w:bookmark') || el.name === 'w:proofErr') return ''
      return convSeq(el, ctx)
  }
}

/** 上下标的底：结构上是一个整体（定界符、重音等）就不加花括号 */
function baseOf(e: XElement | undefined, ctx: MCtx): string {
  const only = soleChild(e)
  if (only?.name === 'm:r') {
    // 底是一段多字符文字时，上下标只挂在最后一个字符上：渲染效果一样，语义也更接近原意。
    // Word 自己生成的底通常只有一个字符；LibreOffice 等会写出 “,x”“ax”“AB+B” 这样的底。
    const raw = runText(only).replace(INVISIBLE_RE, '')
    const chars = Array.from(raw)
    const st = runStyle(only, ctx)
    const wholeName = (st.sty === 'p' || ctx.inFName) && (FUNCS.has(raw) || OPNAMES.has(raw))
    if (chars.length > 1 && !wholeName && !CJK_RE.test(chars[chars.length - 1])) {
      const last = chars[chars.length - 1]
      return joinTex([mathTextToLatex(chars.slice(0, -1).join(''), st), wrapBase(mathTextToLatex(last, st))])
    }
  }
  const s = convSeq(e, ctx)
  if (only && ['m:d', 'm:acc', 'm:bar', 'm:rad', 'm:borderBox', 'm:func'].includes(only.name)) {
    return isAtom(s) ? s : only.name === 'm:d' ? s : `{${s}}`
  }
  return wrapBase(s)
}

/* ------------------------------ 分式 ------------------------------ */

function convFrac(el: XElement, ctx: MCtx): string {
  const type = prVal(child(el, 'm:fPr'), 'm:type') ?? 'bar'
  const num = convSeq(child(el, 'm:num'), ctx)
  const den = convSeq(child(el, 'm:den'), ctx)
  if (type === 'lin' || type === 'skw') return `${wrapBase(num)}/${wrapBase(den)}`
  if (type === 'noBar') return `\\genfrac{}{}{0pt}{}{${num}}{${den}}`
  return `\\frac{${num}}{${den}}`
}

/* ------------------------------ 定界符与矩阵 ------------------------------ */

const ENV_BY_DELIM: Record<string, string> = {
  '()': 'pmatrix',
  '[]': 'bmatrix',
  '||': 'vmatrix',
  '‖‖': 'Vmatrix',
  '∥∥': 'Vmatrix',
  '{}': 'Bmatrix',
}

/** \left / \right 后面用的定界符 */
function lrDelim(c: string): string {
  switch (c) {
    case '':
      return '.'
    case '{':
      return '\\{'
    case '}':
      return '\\}'
    case '‖':
    case '∥':
      return '\\|'
    case '⟨':
    case '〈':
    case '<':
      return '\\langle'
    case '⟩':
    case '〉':
    case '>':
      return '\\rangle'
    case '⌊':
      return '\\lfloor'
    case '⌋':
      return '\\rfloor'
    case '⌈':
      return '\\lceil'
    case '⌉':
      return '\\rceil'
    case '\\':
      return '\\backslash'
    case '［':
      return '['
    case '］':
      return ']'
    case '（':
      return '('
    case '）':
      return ')'
    default:
      return c
  }
}

/** 不用 \left\right 时的定界符写法 */
function plainDelim(c: string): string {
  if (c === '') return ''
  const lr = lrDelim(c)
  return lr === '.' ? '' : lr
}

/** 这些内容放在括号里会变高，括号要用 \left \right */
const TALL_RE = /\\(frac|dfrac|binom|genfrac|begin|sum|prod|coprod|int|iint|iiint|oint|underset|overset|underbrace|overbrace|bigcup|bigcap|left)(?![A-Za-z])/

function matrixBody(m: XElement, ctx: MCtx): string {
  return kids(m, 'm:mr')
    .map((mr) =>
      kids(mr, 'm:e')
        .map((e) => convSeq(e, ctx))
        .join('&'),
    )
    .join('\\\\')
}

function matrixCols(m: XElement): number {
  return Math.max(0, ...kids(m, 'm:mr').map((mr) => kids(mr, 'm:e').length))
}

function casesEnv(body: string, cols: number): string {
  if (cols <= 2) return `\\begin{cases}${body}\\end{cases}`
  return `\\left\\{\\begin{array}{${'l'.repeat(cols)}}${body}\\end{array}\\right.`
}

function convDelim(el: XElement, ctx: MCtx): string {
  const pr = child(el, 'm:dPr')
  const beg = chrVal(pr, 'm:begChr', '(')
  const end = chrVal(pr, 'm:endChr', ')')
  const sep = chrVal(pr, 'm:sepChr', '|')
  const es = kids(el, 'm:e')

  if (es.length === 1) {
    const only = soleChild(es[0])
    if (only?.name === 'm:m') {
      const body = matrixBody(only, ctx)
      if (beg === '{' && end === '') return casesEnv(body, matrixCols(only))
      const env = ENV_BY_DELIM[beg + end]
      if (env) return `\\begin{${env}}${body}\\end{${env}}`
      return `\\left${lrDelim(beg)}\\begin{matrix}${body}\\end{matrix}\\right${lrDelim(end)}`
    }
    if (only?.name === 'm:eqArr' && beg === '{' && end === '') {
      const rows = eqArrRows(only, ctx)
      const cols = Math.max(1, ...rows.map((r) => r.split('&').length))
      return casesEnv(rows.join('\\\\'), cols)
    }
    // 括号包住无横线分式 = 组合数
    if (only?.name === 'm:f' && beg === '(' && end === ')' && prVal(child(only, 'm:fPr'), 'm:type') === 'noBar') {
      return `\\binom{${convSeq(child(only, 'm:num'), ctx)}}{${convSeq(child(only, 'm:den'), ctx)}}`
    }
  }

  const sepTex = sep === '|' ? '|' : (UNICODE_TO_LATEX[sep] ?? sep)
  const inner = joinTexSep(
    es.map((e) => convSeq(e, ctx)),
    sepTex,
  )
  const growEl = child(pr, 'm:grow')
  const grow = growEl ? isOn(growEl, 'm:val') : true
  if (!grow || !TALL_RE.test(inner)) return joinTex([plainDelim(beg), inner, plainDelim(end)])
  return joinTex([`\\left${lrDelim(beg)}`, inner, `\\right${lrDelim(end)}`])
}

function joinTexSep(items: string[], sep: string): string {
  let out = ''
  items.forEach((it, i) => {
    if (i > 0) out = joinTex([out, sep])
    out = joinTex([out, it])
  })
  return out
}

function eqArrRows(el: XElement, ctx: MCtx): string[] {
  return kids(el, 'm:e').map((e) => convSeq(e, { ...ctx, inEqArr: true }))
}

function convEqArr(el: XElement, ctx: MCtx): string {
  const rows = eqArrRows(el, ctx)
  const env = rows.some((r) => /(^|[^\\])&/.test(r)) ? 'aligned' : 'gathered'
  return `\\begin{${env}}${rows.join('\\\\')}\\end{${env}}`
}

/* ------------------------------ 大型运算符 ------------------------------ */

const NARY: Record<string, string> = {
  '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint',
  '∯': '\\oiint', '∰': '\\oiiint', '⋃': '\\bigcup', '⋂': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge',
  '⨁': '\\bigoplus', '⨂': '\\bigotimes', '⨀': '\\bigodot', '⨄': '\\biguplus', '⨆': '\\bigsqcup',
}

function convNary(el: XElement, ctx: MCtx): string {
  const pr = child(el, 'm:naryPr')
  const chr = chrVal(pr, 'm:chr', '∫')
  const cmd = NARY[chr] ?? UNICODE_TO_LATEX[chr] ?? chr
  const subHide = isOn(child(pr, 'm:subHide'), 'm:val')
  const supHide = isOn(child(pr, 'm:supHide'), 'm:val')
  const sub = subHide ? '' : convSeq(child(el, 'm:sub'), ctx)
  const sup = supHide ? '' : convSeq(child(el, 'm:sup'), ctx)
  let out = cmd
  if (sub) out += `_${wrapScript(sub)}`
  if (sup) out += `^${wrapScript(sup)}`
  const e = convSeq(child(el, 'm:e'), ctx)
  return joinTex([out, e])
}

/* ------------------------------ 重音、上下组合 ------------------------------ */

const ACC_WIDE: Record<string, string> = {
  '\\hat': '\\widehat',
  '\\tilde': '\\widetilde',
  '\\bar': '\\overline',
  '\\vec': '\\overrightarrow',
}

function accentCmd(chr: string): string {
  const map: Record<string, string> = {
    '^': '\\hat', 'ˆ': '\\hat', '~': '\\tilde', '˜': '\\tilde', '¯': '\\bar', '‾': '\\bar', '˙': '\\dot',
    '¨': '\\ddot', '→': '\\vec', '⃗': '\\vec', '←': '\\overleftarrow', '↔': '\\overleftrightarrow', 'ˇ': '\\check',
    '˘': '\\breve', '´': '\\acute', '`': '\\grave', '˚': '\\mathring',
  }
  return COMBINING_ACCENT[chr] ?? map[chr] ?? '\\hat'
}

function convAcc(el: XElement, ctx: MCtx): string {
  const chr = chrVal(child(el, 'm:accPr'), 'm:chr', '̂')
  const e = convSeq(child(el, 'm:e'), ctx)
  let cmd = accentCmd(chr)
  const single = Array.from(e).length === 1 || /^\\[A-Za-z]+$/.test(e)
  if (!single && ACC_WIDE[cmd]) cmd = ACC_WIDE[cmd]
  return `${cmd}{${e}}`
}

const LIM_OPS = /^(\\(lim|liminf|limsup|max|min|sup|inf|det|gcd|Pr|underbrace|overbrace)(?![A-Za-z])|\\operatorname\{)/

function convLim(el: XElement, ctx: MCtx): string {
  const e = convSeq(child(el, 'm:e'), ctx)
  const lim = convSeq(child(el, 'm:lim'), ctx)
  if (!lim) return e
  if (el.name === 'm:limLow') {
    if (LIM_OPS.test(e)) return `${e}_${wrapScript(lim)}`
    return `\\underset{${lim}}{${e}}`
  }
  if (/^\\overbrace(?![A-Za-z])/.test(e)) return `${e}^${wrapScript(lim)}`
  return `\\overset{${lim}}{${e}}`
}

function convGroupChr(el: XElement, ctx: MCtx): string {
  const pr = child(el, 'm:groupChrPr')
  const chr = chrVal(pr, 'm:chr', '⏟')
  const pos = prVal(pr, 'm:pos') ?? 'bot'
  const e = convSeq(child(el, 'm:e'), ctx)
  if (chr === '⏟') return `\\underbrace{${e}}`
  if (chr === '⏞') return `\\overbrace{${e}}`
  const sym = UNICODE_TO_LATEX[chr] ?? chr
  return pos === 'top' ? `\\overset{${sym}}{${e}}` : `\\underset{${sym}}{${e}}`
}

/* ------------------------------ 文字 run ------------------------------ */

/** 标准 LaTeX 里有现成命令的函数名 */
const FUNCS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth',
  'log', 'ln', 'lg', 'exp', 'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker',
  'deg', 'gcd', 'arg', 'hom', 'Pr',
])

/** 没有现成命令、但应当排成算子的常见名字 */
const OPNAMES = new Set([
  'rank', 'tr', 'Tr', 'diag', 'sgn', 'sign', 'span', 'Re', 'Im', 'cov', 'Cov', 'var', 'Var', 'grad', 'div',
  'rot', 'curl', 'lcm', 'arccot', 'arcsec', 'arccsc', 'sh', 'ch', 'th', 'cth', 'arsh', 'arch', 'tg', 'ctg',
  'rk', 'adj', 'Res', 'mod', 'erf', 'id', 'Ker', 'Im', 'proj', 'argmax', 'argmin',
])

interface RunStyle {
  sty?: string
  scr?: string
  nor: boolean
  inFName: boolean
  inEqArr: boolean
}

function runStyle(r: XElement, ctx: MCtx): RunStyle {
  const rPr = child(r, 'm:rPr')
  const norEl = child(rPr, 'm:nor')
  return {
    sty: prVal(rPr, 'm:sty'),
    scr: prVal(rPr, 'm:scr'),
    nor: norEl ? isOn(norEl, 'm:val') : false,
    inFName: ctx.inFName,
    inEqArr: ctx.inEqArr,
  }
}

function runToLatex(r: XElement, ctx: MCtx): string {
  return mathTextToLatex(runText(r), runStyle(r, ctx))
}

function runText(r: XElement): string {
  let text = ''
  for (const c of kids(r)) {
    if (c.name === 'm:t' || c.name === 'w:t') text += textContent(c)
    else if (c.name === 'w:tab') text += ' '
    else if (c.name === 'w:sym') {
      const code = parseInt(c.attrs['w:char'] ?? '', 16)
      if (Number.isFinite(code)) text += mapSymbolFontChar(c.attrs['w:font'] ?? '', code)
    }
  }
  return text
}

/** 公式里夹的普通 Word run（少见），按 \text 处理 */
function wordRunInMath(r: XElement): string {
  let text = ''
  for (const c of kids(r)) if (c.name === 'w:t') text += textContent(c)
  text = text.replace(INVISIBLE_RE, '')
  return text.trim() ? `\\text{${escapeText(text)}}` : ''
}

const CJK_RE = /[⺀-⿟　-〿぀-ヿ㄀-ㄯ㐀-䶿一-鿿豈-﫿！-～｟-￯“”‘’]/
const SPACE_RE = /[   -   　]/
const OP_ADJ_RE = /[+\-−=<>≤≥≠±×÷·⋅→⇒⇔∈≈≡]/

/** \text{} 里的转义 */
export function escapeText(s: string): string {
  return s.replace(/[\\{}$&#^_%~]/g, (c) => {
    if (c === '\\') return '\\textbackslash{}'
    if (c === '~') return '\\textasciitilde{}'
    if (c === '^') return '\\textasciicircum{}'
    return '\\' + c
  })
}

function variantWrap(v: MathVariant | 'roman', s: string): string {
  switch (v) {
    case 'bold':
      return `\\mathbf{${s}}`
    case 'bolditalic':
      return `\\boldsymbol{${s}}`
    case 'script':
    case 'boldscript':
      return `\\mathcal{${s}}`
    case 'fraktur':
    case 'boldfraktur':
      return `\\mathfrak{${s}}`
    case 'doublestruck':
      return `\\mathbb{${s}}`
    case 'sans':
    case 'sansbold':
    case 'sansitalic':
    case 'sansbolditalic':
      return `\\mathsf{${s}}`
    case 'mono':
      return `\\mathtt{${s}}`
    case 'roman':
      return `\\mathrm{${s}}`
    default:
      return s
  }
}

const SCR_TO_VARIANT: Record<string, MathVariant | 'roman'> = {
  'double-struck': 'doublestruck',
  script: 'script',
  fraktur: 'fraktur',
  'sans-serif': 'sans',
  monospace: 'mono',
  roman: 'roman',
}

/** 一串拉丁字母按样式输出 */
function lettersToLatex(word: string, st: RunStyle): string {
  const v = st.scr ? SCR_TO_VARIANT[st.scr] : undefined
  if (v && v !== 'roman') return variantWrap(v, word)
  const upright = st.sty === 'p' || v === 'roman'
  if (st.inFName || (upright && word.length > 1)) {
    if (FUNCS.has(word)) return `\\${word}`
    if (word.length > 1 && (OPNAMES.has(word) || st.inFName)) return `\\operatorname{${word}}`
  }
  if (upright) return `\\mathrm{${word}}`
  if (st.sty === 'b') return `\\mathbf{${word}}`
  if (st.sty === 'bi') return `\\boldsymbol{${word}}`
  return word
}

function symbolToLatex(c: string, st: RunStyle): string {
  switch (c) {
    case '&':
      return st.inEqArr ? '&' : '\\&'
    case '{':
      return '\\{'
    case '}':
      return '\\}'
    case '#':
      return '\\#'
    case '%':
      return '\\%'
    case '$':
      return '\\$'
    case '_':
      return '\\_'
    case '~':
      return '\\sim'
    case '\\':
      return '\\backslash'
    case '^':
      return '\\hat{}'
  }
  const mapped = UNICODE_TO_LATEX[c]
  if (mapped !== undefined) {
    if ((st.sty === 'b' || st.sty === 'bi') && /^\\[a-zA-Z]+$/.test(mapped)) return `\\boldsymbol{${mapped}}`
    return mapped
  }
  return c
}

/** 公式 run 的文字 → LaTeX */
export function mathTextToLatex(raw: string, rawStyle: RunStyle): string {
  const text = raw.replace(INVISIBLE_RE, '')
  if (!text) return ''
  let st = rawStyle
  if (st.nor) {
    // m:nor（正文文字）：真的是英文单词（≥3 个字母、含小写、不是函数名）才排成 \text；
    // 否则按公式处理——LibreOffice 会把 “A=B”“=n” 这类公式片段整段标成 m:nor。中文由下面的分支包 \text。
    const wordy = (text.match(/[A-Za-z]+/g) ?? []).some((w) => w.length >= 3 && /[a-z]/.test(w) && !FUNCS.has(w))
    if (wordy) return text.trim() ? `\\text{${escapeText(text)}}` : '\\ '
    st = { ...st, nor: false }
  }
  const chars = Array.from(text)
  const out: string[] = []
  let i = 0
  while (i < chars.length) {
    const c = chars[i]
    if (CJK_RE.test(c) && !UNICODE_TO_LATEX[c]) {
      let j = i
      while (j < chars.length && (CJK_RE.test(chars[j]) && !UNICODE_TO_LATEX[chars[j]])) j++
      out.push(`\\text{${escapeText(chars.slice(i, j).join(''))}}`)
      i = j
      continue
    }
    if (/[A-Za-z]/.test(c)) {
      let j = i
      while (j < chars.length && /[A-Za-z]/.test(chars[j])) j++
      out.push(lettersToLatex(chars.slice(i, j).join(''), st))
      i = j
      continue
    }
    if (SPACE_RE.test(c)) {
      let j = i
      let wide = false
      while (j < chars.length && SPACE_RE.test(chars[j])) {
        if (chars[j] === '　' || chars[j] === ' ') wide = true
        j++
      }
      const prev = chars[i - 1] ?? ''
      const next = chars[j] ?? ''
      if (wide) out.push('\\quad ')
      else if (!OP_ADJ_RE.test(prev) && !OP_ADJ_RE.test(next)) out.push('\\ ')
      i = j
      continue
    }
    const cp = c.codePointAt(0) ?? 0
    const alnum = decodeMathAlnum(cp)
    if (alnum) {
      const inner = UNICODE_TO_LATEX[alnum.ch] ?? alnum.ch
      out.push(alnum.variant === 'italic' ? inner : variantWrap(alnum.variant, inner))
      i++
      continue
    }
    const acc = COMBINING_ACCENT[c]
    if (acc && out.length) {
      const last = out.pop() as string
      out.push(`${acc}{${last}}`)
      i++
      continue
    }
    out.push(symbolToLatex(c, st))
    i++
  }
  return joinTex(out)
}

/** 给外部（例如 PDF/文本清洗）用：把一段含 Unicode 数学符号的字符串转成 LaTeX */
export function unicodeMathToLatex(s: string): string {
  return mathTextToLatex(s, { nor: false, inFName: false, inEqArr: false })
}

