/** MTEF 只用 END 划分层次。空槽也占一个位置，不能在读记录时滤掉。 */
export type MathRecord =
  | { kind: 'line'; children: MathRecord[] }
  | { kind: 'char'; face: number; font: string; code?: number; position?: number; functionStart: boolean; accents: number[] }
  | { kind: 'accent'; ids: number[] }
  | { kind: 'template'; id: number; variation: number; children: MathRecord[] }
  | { kind: 'pile'; align: number; children: MathRecord[] }
  | { kind: 'matrix'; rows: number; cols: number; rowLines: number[]; colLines: number[]; children: MathRecord[] }

function invalid(): never {
  throw new Error('公式数据不完整或过于复杂')
}

export class MtefReader {
  readonly data: Uint8Array
  readonly version: number
  private pos = 0
  private records = 0
  private fonts: string[] = ['']
  private faces = new Map<number, string>()

  constructor(data: Uint8Array) {
    this.data = data
    this.version = this.byte()
    if (data.length > 1024 * 1024 || (this.version !== 3 && this.version !== 5)) invalid()
    this.skip(4)
    if (this.version === 5) {
      this.string()
      this.skip(1)
    }
  }

  private byte(): number {
    if (this.pos >= this.data.length) invalid()
    return this.data[this.pos++]
  }

  private word(): number {
    return this.byte() | (this.byte() << 8)
  }

  private unsigned(): number {
    const b = this.byte()
    return b === 255 ? this.word() : b
  }

  private skip(n: number) {
    this.pos += n
    if (this.pos > this.data.length) invalid()
  }

  private string(): string {
    const end = this.data.indexOf(0, this.pos)
    if (end < 0 || end - this.pos > 4096) invalid()
    const value = new TextDecoder().decode(this.data.subarray(this.pos, end))
    this.pos = end + 1
    return value
  }

  private partitions(n: number): number[] {
    const start = this.pos
    this.skip(Math.ceil((n + 1) / 4))
    return Array.from({ length: n + 1 }, (_, i) => (this.data[start + (i >> 2)] >> (2 * (i % 4))) & 3)
  }

  private dimensions() {
    let remaining = this.byte()
    while (remaining > 0) {
      const b = this.byte()
      if ((b >> 4) === 15) remaining--
      if (remaining && (b & 15) === 15) remaining--
    }
  }

  private preferences() {
    this.skip(1)
    this.dimensions()
    this.dimensions()
    const styles = this.byte()
    for (let i = 1; i <= styles; i++) {
      const font = this.unsigned()
      if (font) {
        this.faces.set(i, this.fonts[font] ?? '')
        this.skip(1)
      }
    }
  }

  private ruler() {
    this.skip(this.byte() * 3)
  }

  private formatting(tag: number) {
    switch (tag) {
      case 7:
        this.ruler()
        break
      case 8: {
        const index = this.version === 3 ? this.byte() : this.unsigned()
        this.skip(1)
        if (this.version === 3) this.faces.set(-index, this.string())
        else this.faces.set(-(++this.styleCount), this.fonts[index] ?? '')
        break
      }
      case 9: {
        const size = this.byte()
        this.skip(size === 101 ? 2 : size === 100 ? 3 : 1)
        break
      }
      case 10: case 11: case 12: case 13: case 14:
        break
      case 15:
        this.unsigned()
        break
      case 16: {
        const opt = this.byte()
        this.skip(opt & 1 ? 8 : 6)
        if (opt & 4) this.string()
        break
      }
      case 17:
        this.unsigned()
        this.fonts.push(this.string())
        break
      case 18:
        this.preferences()
        break
      case 19:
        this.string()
        break
      default:
        if (tag < 100) invalid()
        this.skip(this.unsigned())
    }
  }
  private styleCount = 0

  list(depth = 0): MathRecord[] {
    if (depth > 64) invalid()
    const out: MathRecord[] = []
    while (this.pos < this.data.length) {
      if (++this.records > 32_000) invalid()
      const raw = this.byte()
      const tag = this.version === 3 ? raw & 15 : raw
      if (tag === 0) return out
      if (tag > 6) {
        if (this.version === 3 && tag > 14) invalid()
        this.formatting(tag)
        continue
      }
      const opt = this.version === 3 ? raw >> 4 : this.byte()
      if (opt & 8 && this.word() === 0x8080) this.skip(4)
      out.push(this.structure(tag, opt, depth + 1))
    }
    // 有的写入器只终止最外层的 LINE，流长度已经明确给出。
    if (depth !== 0) invalid()
    return out
  }

  private structure(tag: number, opt: number, depth: number): MathRecord {
    switch (tag) {
      case 1: {
        if (opt & 4) this.skip(2)
        if (opt & 2) this.inlineRuler()
        return { kind: 'line', children: opt & 1 ? [] : this.list(depth) }
      }
      case 2: {
        const old = this.version === 3
        const b = this.byte()
        const face = !old && b === 255 ? this.word() - 32768 : b - 128
        const code = old || !(opt & 32) ? this.word() : undefined
        const position = !old && opt & 4 ? this.byte() : !old && opt & 16 ? this.word() : undefined
        const accents = opt & (old ? 2 : 1) ? this.list(depth).flatMap((r) => r.kind === 'accent' ? r.ids : []) : []
        return { kind: 'char', code, position, face, font: this.faces.get(face) ?? '', functionStart: !old && !!(opt & 2), accents }
      }
      case 3: {
        const id = this.byte()
        let variation = this.byte()
        if (this.version === 5 && variation & 128) variation = (variation & 127) | (this.byte() << 8)
        this.skip(1)
        return { kind: 'template', id, variation, children: this.list(depth) }
      }
      case 4: {
        const align = this.byte()
        this.skip(1)
        if (opt & 2) this.inlineRuler()
        return { kind: 'pile', align, children: this.list(depth) }
      }
      case 5: {
        this.skip(3)
        const rows = this.byte(), cols = this.byte()
        if (!rows || !cols || rows * cols > 4096) invalid()
        const rowLines = this.partitions(rows), colLines = this.partitions(cols)
        return { kind: 'matrix', rows, cols, rowLines, colLines, children: this.list(depth) }
      }
      case 6: {
        const ids = [this.byte()]
        // 公式 3.0 在同一条记录中串写重音，再以零结尾；外层列表另有自己的 END。
        if (this.version === 3) {
          for (let next = this.byte(); next; next = this.byte()) {
            if (ids.length >= 32) invalid()
            ids.push(next)
          }
        }
        return { kind: 'accent', ids }
      }
      default:
        return invalid()
    }
  }

  private inlineRuler() {
    if (this.byte() !== 7) invalid()
    this.ruler()
  }
}
