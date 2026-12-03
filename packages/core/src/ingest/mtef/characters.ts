import { symbolFontGlyph } from '../symbols.ts'
import type { MathRecord } from './records.ts'

type Character = Extract<MathRecord, { kind: 'char' }>

// MT Extra 的字库位置由字体决定，不能当作拉丁字母。
const extra: Record<number, string> = {
  0x20: ' ', 0x3c: '◃', 0x3e: '▹', 0x43: '∐', 0x44: 'ƛ', 0x49: '∩',
  0x4b: '…', 0x4c: '⋯', 0x4d: '⋮', 0x4e: '⋰', 0x4f: '⋱', 0x51: '∵', 0x55: '∪',
  0x60: '‵', 0x61: '↦', 0x62: '↕', 0x63: '⇕', 0x66: '≻', 0x68: 'ℏ',
  0x6c: 'ℓ', 0x6d: '∓', 0x6f: '∘', 0x70: '≺',
}

const special: Record<number, string> = {
  0xeb01: '⥂', 0xeb02: '⥄', 0xeb05: '⤢', 0xeb06: '⤡',
  0xef00: '\t', 0xef01: '', 0xef02: '\u2009', 0xef03: '\u2005', 0xef04: '\u2004',
  0xef05: '\u2003', 0xef06: '\u2003\u2003', 0xef08: '\u200a',
  0xec07: '|', 0xec08: '|', 0xec09: '‖', 0xec0a: '‖',
}

export function character(r: Character, version: number): string | undefined {
  const cp = r.code
  // 公式 3.0 的空格字体占 EBxx；MathType 5 的同一组宽度移到了 EFxx。
  if (version === 3 && r.face === 24 && cp !== undefined && cp >= 0xeb00 && cp <= 0xeb08) return special[cp + 0x400]
  if (cp !== undefined && cp in special) return special[cp]
  const local = cp === undefined || (cp >= 0xf000 && cp <= 0xf0ff) || (version === 3 && cp < 256)
  if (local || (cp !== undefined && cp >= 0xe000 && cp <= 0xf8ff && r.position !== undefined)) {
    const pos = r.position ?? (cp === undefined ? undefined : cp & 255)
    if (pos === undefined) return undefined
    if (/MT Extra/i.test(r.font) || r.face === 11) return extra[pos]
    if (/Symbol/i.test(r.font) || [4, 5, 6].includes(r.face)) return symbolFontGlyph(pos)
    if (pos >= 32 && (pos < 127 || cp === undefined && pos >= 160)) return String.fromCharCode(pos)
  }
  if (cp === 9) return '\t'
  if (cp === undefined || cp < 32 || (cp >= 0x7f && cp < 0xa0) ||
    (cp >= 0xd800 && cp <= 0xf8ff) || cp >= 0xfffd) return undefined
  return String.fromCharCode(cp)
}

export function embellish(s: string, id: number): string | undefined {
  const above: Record<number, string> = {
    2: 'dot', 3: 'ddot', 4: 'dddot', 8: 'tilde', 9: 'hat', 10: 'not', 11: 'vec',
    12: 'overleftarrow', 13: 'overleftrightarrow', 16: 'sout', 17: 'bar', 19: 'overgroup',
    21: 'xcancel', 22: 'cancel', 23: 'bcancel', 24: 'ddddot',
    29: 'underline', 33: 'underrightarrow', 34: 'underleftarrow', 35: 'underleftrightarrow',
  }
  if (above[id]) return `\\${above[id]}{${s}}`
  if (id === 5 || id === 6 || id === 18) return s + "'".repeat(id === 18 ? 3 : id - 4)
  if (id === 7) return `{}^{\\backprime}${s}`
  const mark: Record<number, string> = {
    14: '\\rightharpoonup', 15: '\\leftharpoonup', 20: '\\smile',
    25: '.', 26: '..', 27: '...', 28: '....', 30: '\\sim', 31: '\\frown', 32: '\\smile',
    36: '\\rightharpoondown', 37: '\\leftharpoondown',
  }
  if (mark[id]) return `\\${id < 25 ? 'overset' : 'underset'}{${mark[id]}}{${s}}`
  return undefined
}
