/** 只读复合文档根目录的指定数据流。所有偏移相对传入的部件，永远不打开嵌入对象。 */
const END = 0xfffffffe
const FREE = 0xffffffff
const MAX_FILE = 8 * 1024 * 1024
const MAX_EQUATION = 1024 * 1024

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error('公式对象的目录或数据不完整')
}

const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)
const words = (b: Uint8Array) => {
  const v = viewOf(b)
  return Array.from({ length: b.length / 4 }, (_, i) => v.getUint32(i * 4, true))
}

/** 扇区编号必须在实际存储范围内；有声明长度时也核对链尾。 */
function chain(start: number, table: number[], count: number, expected?: number): number[] {
  const seen = new Set<number>()
  for (let id = start; id !== END; id = table[id]) {
    check(id < count && id < table.length && !seen.has(id) && seen.size < (expected ?? count))
    seen.add(id)
  }
  check(expected === undefined || expected === seen.size)
  return [...seen]
}

function readStream(file: Uint8Array, streamName: string): Uint8Array | null {
  check(file.length >= 512 && file.length <= MAX_FILE)
  const h = viewOf(file)
  check(h.getUint32(0) === 0xd0cf11e0 && h.getUint32(4) === 0xa1b11ae1)
  const major = h.getUint16(26, true)
  const shift = h.getUint16(30, true)
  check((major === 3 && shift === 9) || (major === 4 && shift === 12))
  check(h.getUint16(28, true) === 0xfffe && h.getUint16(32, true) === 6 && h.getUint32(56, true) === 4096)
  const size = 1 << shift
  const count = file.length / size - 1
  check(Number.isInteger(count) && count > 0)
  const sector = (id: number) => {
    check(id < count)
    return file.subarray((id + 1) * size, (id + 2) * size)
  }

  const fatCount = h.getUint32(44, true)
  const difCount = h.getUint32(72, true)
  const tablesNeeded = Math.ceil(count / (size / 4))
  check(fatCount >= tablesNeeded && fatCount <= count && difCount <= count)
  const fatIds = new Set<number>()
  const appendFat = (ids: number[]) => {
    for (const id of ids) {
      if (id === FREE) continue
      check(id < count && fatIds.size < fatCount && !fatIds.has(id))
      fatIds.add(id)
    }
  }
  appendFat(words(file.subarray(76, 512)))
  const difSeen = new Set<number>()
  let dif = h.getUint32(68, true)
  for (let i = 0; i < difCount; i++) {
    check(!difSeen.has(dif))
    difSeen.add(dif)
    const ids = words(sector(dif))
    dif = ids.pop()!
    appendFat(ids)
  }
  check((dif === END || (!difCount && dif === FREE)) && fatIds.size === fatCount)
  const fat = [...fatIds].slice(0, tablesNeeded).flatMap((id) => words(sector(id)))
  for (const id of fatIds) check(fat[id] === 0xfffffffd)
  for (const id of difSeen) check(fat[id] === 0xfffffffc)
  const regular = (start: number, length: number) => {
    check(length <= count * size)
    const ids = chain(start, fat, count, Math.ceil(length / size))
    const data = new Uint8Array(length)
    ids.forEach((id, i) => data.set(sector(id).subarray(0, length - i * size), i * size))
    return data
  }

  const dirs = chain(h.getUint32(48, true), fat, count)
  const entry = (id: number) => {
    const offset = id * 128
    check(offset < dirs.length * size)
    return viewOf(sector(dirs[Math.floor(offset / size)]).subarray(offset % size, offset % size + 128))
  }
  const lengthOf = (v: DataView) => {
    if (major === 4) check(v.getUint32(124, true) === 0)
    return v.getUint32(120, true)
  }
  const root = entry(0)
  check(root.getUint8(66) === 5)
  const stack = [root.getUint32(76, true)]
  const visited = new Set<number>()
  while (stack.length) {
    const id = stack.pop()!
    if (id === FREE) continue
    check(!visited.has(id))
    visited.add(id)
    const v = entry(id)
    stack.push(v.getUint32(68, true), v.getUint32(72, true))
    const nameBytes = streamName.length * 2
    if (v.getUint8(66) !== 2 || v.getUint16(64, true) !== nameBytes + 2) continue
    const name = new TextDecoder('utf-16le').decode(new Uint8Array(v.buffer, v.byteOffset, nameBytes))
    if (name.toLowerCase() !== streamName.toLowerCase()) continue
    const length = lengthOf(v)
    const start = v.getUint32(116, true)
    check(length >= 28 && length <= MAX_EQUATION)
    if (length >= 4096) return regular(start, length)
    const miniFat = words(regular(h.getUint32(60, true), h.getUint32(64, true) * size))
    const store = regular(root.getUint32(116, true), lengthOf(root))
    const miniIds = chain(start, miniFat, Math.floor(store.length / 64), Math.ceil(length / 64))
    const data = new Uint8Array(length)
    miniIds.forEach((n, i) => data.set(store.subarray(n * 64, n * 64 + Math.min(64, length - i * 64)), i * 64))
    return data
  }
  return null
}

/** 去掉公式编辑器的 OLE 头，按声明的正文长度截掉流尾填充。 */
export function equationMtef(file: Uint8Array): Uint8Array | null {
  try {
    const native = readStream(file, 'Equation Native')
    if (!native) return null
    const h = viewOf(native)
    const header = h.getUint16(0, true)
    const length = h.getUint32(8, true)
    check(header === 28 && length > 0 && length <= native.length - header)
    return native.subarray(header, header + length)
  } catch {
    return null
  }
}

/** Ribbit 对象把带数学定界符的原始公式放在属性 100。只读这一项，不引入对象附带的导言。 */
export function ribbitLatex(file: Uint8Array): string | null {
  try {
    const data = readStream(file, '\x054lulntzg5wwiencwDcsyrgogNh')
    if (!data || data.length < 48) return null
    const v = viewOf(data)
    check(v.getUint16(0, true) === 0xfffe && v.getUint32(24, true) === 1)
    const section = v.getUint32(44, true)
    check(section >= 48 && section + 8 <= data.length)
    const end = section + v.getUint32(section, true)
    const count = v.getUint32(section + 4, true)
    const values = section + 8 + count * 8
    check(values <= end && end <= data.length)
    for (let i = section + 8; i < values; i += 8) {
      if (v.getUint32(i, true) !== 100) continue
      const p = section + v.getUint32(i + 4, true)
      check(p >= values && p + 8 <= end && v.getUint32(p, true) === 8)
      const size = v.getUint32(p + 4, true)
      check(size <= 128 * 1024 && size % 2 === 0 && p + 8 + size <= end)
      const text = new TextDecoder('utf-16le', { fatal: true }).decode(data.subarray(p + 8, p + 8 + size)).replace(/\0$/, '').trim()
      // 去掉一层定界符，正文随后与 Word 自带公式走相同的段落拼接。
      for (const [left, right] of [['$$', '$$'], ['$', '$'], ['\\[', '\\]'], ['\\(', '\\)']]) {
        if (text.startsWith(left) && text.endsWith(right)) {
          const body = text.slice(left.length, -right.length).trim()
          if (!body || /[\x00-\x08\x0b\x0c\x0e-\x1f]|(?<!\\)\$/.test(body)) return null
          return body
        }
      }
    }
    return null
  } catch {
    return null
  }
}
