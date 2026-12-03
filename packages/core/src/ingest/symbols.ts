/**
 * Unicode 数学符号 → LaTeX 命令，以及 Symbol 字体私用区字符 → Unicode。
 * 供 OMML 转换、PDF/文本清洗共用。
 */

/** 单个字符 → LaTeX（数学模式） */
export const UNICODE_TO_LATEX: Record<string, string> = {
  // 希腊小写（ε/φ 按 Word 的习惯：U+03B5→varepsilon、U+03F5→epsilon，U+03C6→varphi、U+03D5→phi）
  'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\varepsilon', 'ϵ': '\\epsilon',
  'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta', 'ϑ': '\\vartheta', 'ι': '\\iota', 'κ': '\\kappa', 'ϰ': '\\varkappa',
  'λ': '\\lambda', 'μ': '\\mu', 'ν': '\\nu', 'ξ': '\\xi', 'ο': 'o', 'π': '\\pi', 'ϖ': '\\varpi',
  'ρ': '\\rho', 'ϱ': '\\varrho', 'σ': '\\sigma', 'ς': '\\varsigma', 'τ': '\\tau', 'υ': '\\upsilon',
  'φ': '\\varphi', 'ϕ': '\\phi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
  // 希腊大写（和拉丁字母同形的直接用拉丁字母）
  'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta', 'ϴ': '\\Theta', 'Λ': '\\Lambda', 'Ξ': '\\Xi', 'Π': '\\Pi',
  'Σ': '\\Sigma', 'Υ': '\\Upsilon', 'ϒ': '\\Upsilon', 'Φ': '\\Phi', 'Ψ': '\\Psi', 'Ω': '\\Omega',
  'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O',
  'Ρ': 'P', 'Τ': 'T', 'Χ': 'X',
  // 运算与关系
  '−': '-', '‐': '-', '‑': '-', '–': '-', '∓': '\\mp', '±': '\\pm', '×': '\\times', '÷': '\\div',
  '·': '\\cdot', '⋅': '\\cdot', '∙': '\\cdot', '∗': '\\ast', '⋆': '\\star', '∘': '\\circ', '•': '\\bullet',
  '⊕': '\\oplus', '⊗': '\\otimes', '⊙': '\\odot', '⊖': '\\ominus',
  '≤': '\\le', '≥': '\\ge', '⩽': '\\leqslant', '⩾': '\\geqslant', '≦': '\\leqq', '≧': '\\geqq',
  '≠': '\\ne', '≈': '\\approx', '≡': '\\equiv', '≢': '\\not\\equiv', '∼': '\\sim', '≃': '\\simeq',
  '≅': '\\cong', '∝': '\\propto', '≪': '\\ll', '≫': '\\gg', '≺': '\\prec', '≻': '\\succ',
  '≜': '\\triangleq', '≝': '\\stackrel{\\mathrm{def}}{=}', '≔': ':=', '≐': '\\doteq', '≮': '\\nless', '≯': '\\ngtr',
  '∈': '\\in', '∉': '\\notin', '∋': '\\ni', '∌': '\\not\\ni', '⊂': '\\subset', '⊃': '\\supset',
  '⊆': '\\subseteq', '⊇': '\\supseteq', '⊊': '\\subsetneq', '⊋': '\\supsetneq', '⊄': '\\not\\subset',
  '∪': '\\cup', '∩': '\\cap', '∖': '\\setminus', '∅': '\\varnothing', '⌀': '\\varnothing',
  '∀': '\\forall', '∃': '\\exists', '∄': '\\nexists', '¬': '\\neg', '∧': '\\wedge', '∨': '\\vee',
  '⊥': '\\perp', '∥': '\\parallel', '∦': '\\nparallel', '∣': '\\mid', '∤': '\\nmid', '‖': '\\|',
  '∠': '\\angle', '∡': '\\measuredangle', '△': '\\triangle', '▵': '\\triangle', '□': '\\square', '◇': '\\diamond',
  '∎': '\\blacksquare', '⊤': '\\top', '⊢': '\\vdash', '⊨': '\\models',
  // 箭头
  '→': '\\to', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow', '⇐': '\\Leftarrow',
  '⇔': '\\Leftrightarrow', '↦': '\\mapsto', '⟶': '\\longrightarrow', '⟵': '\\longleftarrow',
  '⟹': '\\Longrightarrow', '⟸': '\\Longleftarrow', '⟺': '\\Longleftrightarrow', '↑': '\\uparrow',
  '↓': '\\downarrow', '⇑': '\\Uparrow', '⇓': '\\Downarrow', '↗': '\\nearrow', '↘': '\\searrow',
  '⇀': '\\rightharpoonup', '⇌': '\\rightleftharpoons',
  // 省略号
  '⋯': '\\cdots', '…': '\\ldots', '⋮': '\\vdots', '⋱': '\\ddots', '⋰': '\\mathinner{⋰}',
  // 微积分与杂项
  '∞': '\\infty', '∂': '\\partial', '∇': '\\nabla', '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod',
  '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '√': '\\surd', '∛': '\\sqrt[3]{}',
  '′': "'", '″': "''", '‴': "'''", '°': '^{\\circ}', '℃': '^{\\circ}\\mathrm{C}',
  'ℏ': '\\hbar', 'ℓ': '\\ell', '℘': '\\wp', 'ℜ': '\\Re', 'ℑ': '\\Im', 'ℵ': '\\aleph', 'ı': '\\imath', 'ȷ': '\\jmath',
  'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}',
  'ℙ': '\\mathbb{P}', 'ℍ': '\\mathbb{H}', 'ⅇ': 'e', 'ⅈ': 'i', 'ⅆ': '\\mathrm{d}', 'ℎ': 'h',
  'ℬ': '\\mathcal{B}', 'ℰ': '\\mathcal{E}', 'ℱ': '\\mathcal{F}', 'ℋ': '\\mathcal{H}', 'ℐ': '\\mathcal{I}',
  'ℒ': '\\mathcal{L}', 'ℳ': '\\mathcal{M}', 'ℛ': '\\mathcal{R}', 'ℯ': 'e', 'ℊ': 'g', 'ℴ': 'o',
  'ℭ': '\\mathfrak{C}', 'ℌ': '\\mathfrak{H}', 'ℨ': '\\mathfrak{Z}',
  '⟨': '\\langle', '⟩': '\\rangle', '〈': '\\langle', '〉': '\\rangle',
  '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil',
  '∵': '\\because', '∴': '\\therefore', '∶': ':', '∷': '::', '⁄': '/', '∕': '/',
  // 全角 ASCII 在公式里按半角处理
  '＋': '+', '－': '-', '＝': '=', '＜': '<', '＞': '>', '（': '(', '）': ')', '［': '[', '］': ']',
  '｜': '|', '／': '/', '，': ',', '：': ':', '；': ';', '！': '!', '．': '.',
}

/** 组合附加符号（跟在字母后面）→ 重音命令 */
export const COMBINING_ACCENT: Record<string, string> = {
  '̀': '\\grave', '́': '\\acute', '̂': '\\hat', '̃': '\\tilde', '̄': '\\bar',
  '̅': '\\bar', '̆': '\\breve', '̇': '\\dot', '̈': '\\ddot', '̊': '\\mathring',
  '̌': '\\check', '⃗': '\\vec', '⃑': '\\vec', '⃛': '\\dddot', '⃖': '\\overleftarrow',
  '⃡': '\\overleftrightarrow',
}

/* -------------------------- 数学字母数字区块（U+1D400） -------------------------- */

export type MathVariant =
  | 'bold'
  | 'italic'
  | 'bolditalic'
  | 'script'
  | 'boldscript'
  | 'fraktur'
  | 'doublestruck'
  | 'boldfraktur'
  | 'sans'
  | 'sansbold'
  | 'sansitalic'
  | 'sansbolditalic'
  | 'mono'

const LATIN_VARIANTS: MathVariant[] = [
  'bold', 'italic', 'bolditalic', 'script', 'boldscript', 'fraktur', 'doublestruck', 'boldfraktur',
  'sans', 'sansbold', 'sansitalic', 'sansbolditalic', 'mono',
]
const GREEK_VARIANTS: [number, MathVariant][] = [
  [0x1d6a8, 'bold'], [0x1d6e2, 'italic'], [0x1d71c, 'bolditalic'], [0x1d756, 'sansbold'], [0x1d790, 'sansbolditalic'],
]
const DIGIT_VARIANTS: [number, MathVariant][] = [
  [0x1d7ce, 'bold'], [0x1d7d8, 'doublestruck'], [0x1d7e2, 'sans'], [0x1d7ec, 'sansbold'], [0x1d7f6, 'mono'],
]
/** 每种希腊变体 58 个字符的排列顺序（位置 17 是 ϴ） */
const GREEK_ORDER = Array.from('ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ')

/** 把数学字母数字（如 𝑥、𝐀、ℝ 的同类）还原成基本字符 + 变体 */
export function decodeMathAlnum(cp: number): { ch: string; variant: MathVariant } | null {
  if (cp >= 0x1d400 && cp < 0x1d400 + 52 * 13) {
    const k = cp - 0x1d400
    const variant = LATIN_VARIANTS[Math.floor(k / 52)]
    const j = k % 52
    const ch = j < 26 ? String.fromCharCode(65 + j) : String.fromCharCode(97 + j - 26)
    return { ch, variant }
  }
  if (cp === 0x1d6a4) return { ch: 'ı', variant: 'italic' }
  if (cp === 0x1d6a5) return { ch: 'ȷ', variant: 'italic' }
  for (const [start, variant] of GREEK_VARIANTS) {
    if (cp >= start && cp < start + 58) {
      const ch = GREEK_ORDER[cp - start]
      return ch ? { ch, variant } : null
    }
  }
  for (const [start, variant] of DIGIT_VARIANTS) {
    if (cp >= start && cp < start + 10) return { ch: String(cp - start), variant }
  }
  return null
}

/* ------------------------------ Symbol 字体 ------------------------------ */

/** Symbol 字体码位（0x20–0xFF）→ Unicode。Word 里插入的「符号」常以 w:sym 或私用区 F0xx 出现 */
const SYMBOL_FONT: Record<number, string> = {
  0x22: '∀', 0x24: '∃', 0x27: '∋', 0x2a: '∗', 0x2d: '−', 0x40: '≅', 0x5c: '∴', 0x5e: '⊥', 0x60: '‾',
  0x41: 'Α', 0x42: 'Β', 0x43: 'Χ', 0x44: 'Δ', 0x45: 'Ε', 0x46: 'Φ', 0x47: 'Γ', 0x48: 'Η', 0x49: 'Ι',
  0x4a: 'ϑ', 0x4b: 'Κ', 0x4c: 'Λ', 0x4d: 'Μ', 0x4e: 'Ν', 0x4f: 'Ο', 0x50: 'Π', 0x51: 'Θ', 0x52: 'Ρ',
  0x53: 'Σ', 0x54: 'Τ', 0x55: 'Υ', 0x56: 'ς', 0x57: 'Ω', 0x58: 'Ξ', 0x59: 'Ψ', 0x5a: 'Ζ',
  0x61: 'α', 0x62: 'β', 0x63: 'χ', 0x64: 'δ', 0x65: 'ε', 0x66: 'φ', 0x67: 'γ', 0x68: 'η', 0x69: 'ι',
  0x6a: 'ϕ', 0x6b: 'κ', 0x6c: 'λ', 0x6d: 'μ', 0x6e: 'ν', 0x6f: 'ο', 0x70: 'π', 0x71: 'θ', 0x72: 'ρ',
  0x73: 'σ', 0x74: 'τ', 0x75: 'υ', 0x76: 'ϖ', 0x77: 'ω', 0x78: 'ξ', 0x79: 'ψ', 0x7a: 'ζ', 0x7e: '∼',
  0xa1: 'ϒ', 0xa2: '′', 0xa3: '≤', 0xa4: '⁄', 0xa5: '∞', 0xa6: 'ƒ', 0xab: '↔', 0xac: '←', 0xad: '↑',
  0xae: '→', 0xaf: '↓', 0xb0: '°', 0xb1: '±', 0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂',
  0xb7: '•', 0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈', 0xbc: '…', 0xc0: 'ℵ', 0xc1: 'ℑ', 0xc2: 'ℜ',
  0xc3: '℘', 0xc4: '⊗', 0xc5: '⊕', 0xc6: '∅', 0xc7: '∩', 0xc8: '∪', 0xc9: '⊃', 0xca: '⊇', 0xcb: '⊄',
  0xcc: '⊂', 0xcd: '⊆', 0xce: '∈', 0xcf: '∉', 0xd0: '∠', 0xd1: '∇', 0xd5: '∏', 0xd6: '√', 0xd7: '⋅',
  0xd8: '¬', 0xd9: '∧', 0xda: '∨', 0xdb: '⇔', 0xdc: '⇐', 0xdd: '⇑', 0xde: '⇒', 0xdf: '⇓', 0xe1: '〈',
  0xe5: '∑', 0xf1: '〉', 0xf2: '∫',
}

/** Wingdings 等装饰字体：常见的勾选框、圆点 */
const WINGDINGS: Record<number, string> = {
  0x6c: '●', 0x6e: '■', 0x6f: '□', 0x71: '❑', 0x75: '◆', 0x76: '❖', 0x9f: '•', 0xa7: '▪', 0xa8: '□',
  0xfb: '✗', 0xfc: '✓', 0xfd: '☒', 0xfe: '☑',
}

/** 只返回已知的 Symbol 字形，让公式解析器能计入未知字符。 */
export function symbolFontGlyph(code: number): string | undefined {
  const c = code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code
  return SYMBOL_FONT[c] ?? (c >= 32 && c < 127 ? String.fromCharCode(c) : undefined)
}

/** Word 文字及符号标签还支持 Wingdings，遇到未知位置沿用原来的回退字形。 */
export function mapSymbolFontChar(font: string, code: number): string {
  const c = code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code
  const f = font.toLowerCase()
  if (f.includes('symbol')) return symbolFontGlyph(c) ?? String.fromCharCode(c)
  if (f.includes('wingdings') || f.includes('webdings')) return WINGDINGS[c] ?? '•'
  return String.fromCodePoint(code)
}

/** 零宽字符、函数应用符等不可见字符 */
export const INVISIBLE_RE = /[​‌‍⁠⁡⁢⁣⁤﻿­]/g
