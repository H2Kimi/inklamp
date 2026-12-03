import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { equationMtef, ribbitLatex } from './cfb.ts'
import { parseFile, listFormulas } from './index.ts'
import { escapeCell } from './docx.ts'

const end = 0xfffffffe, free = 0xffffffff
const v3 = [3, 1, 1, 3, 0, 10, 1, 2, 131, 113, 0, 0, 0]
const v5 = [5, 1, 0, 6, 0, 77, 84, 0, 1, 10, 1, 0, 2, 0, 131, 117, 0, 0, 0]
const ribbitName = '\x054lulntzg5wwiencwDcsyrgogNh'

function native(bytes: number[], length = 28 + bytes.length) {
  const b = Buffer.alloc(length)
  b.writeUInt16LE(28)
  b.writeUInt32LE(0x20000, 2)
  b.writeUInt32LE(bytes.length, 8)
  b.set(bytes, 28)
  return b
}

function property(tex: string) {
  const value = Buffer.from(tex + '\0', 'utf16le')
  const p = Buffer.alloc(72 + value.length)
  p.writeUInt16LE(0xfffe)
  p.writeUInt32LE(1, 24)
  p.writeUInt32LE(48, 44)
  p.writeUInt32LE(p.length - 48, 48)
  p.writeUInt32LE(1, 52)
  p.writeUInt32LE(100, 56)
  p.writeUInt32LE(16, 60)
  p.writeUInt32LE(8, 64)
  p.writeUInt32LE(value.length, 68)
  p.set(value, 72)
  return p
}

/** 在内存里建头、目录、扇区表和一条流，短流实际经过 MiniFAT。 */
function compound(data: Buffer, name = 'Equation Native', sectorSize = 512) {
  const small = data.length < 4096
  const start = small ? 3 : 2
  const count = Math.ceil(data.length / sectorSize)
  const b = Buffer.alloc((1 + start + count) * sectorSize)
  const at = (n: number) => (n + 1) * sectorSize
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(b)
  b.writeUInt16LE(sectorSize === 512 ? 3 : 4, 26)
  b.writeUInt16LE(0xfffe, 28)
  b.writeUInt16LE(Math.log2(sectorSize), 30)
  b.writeUInt16LE(6, 32)
  b.writeUInt32LE(sectorSize === 4096 ? 1 : 0, 40)
  b.writeUInt32LE(1, 44)
  b.writeUInt32LE(1, 48)
  b.writeUInt32LE(4096, 56)
  b.writeUInt32LE(small ? 2 : end, 60)
  b.writeUInt32LE(small ? 1 : 0, 64)
  b.writeUInt32LE(end, 68)
  b.fill(255, 76, 512)
  b.writeUInt32LE(0, 76)
  b.fill(255, at(0), at(1))
  b.writeUInt32LE(0xfffffffd, at(0))
  b.writeUInt32LE(end, at(0) + 4)
  if (small) {
    b.writeUInt32LE(end, at(0) + 8)
    b.fill(255, at(2), at(3))
    const n = Math.ceil(data.length / 64)
    for (let i = 0; i < n; i++) b.writeUInt32LE(i + 1 === n ? end : i + 1, at(2) + 4 * i)
  }
  const entry = (off: number, label: string, type: number, child: number, first: number, length: number) => {
    b.write(label, off, 'utf16le')
    b.writeUInt16LE((label.length + 1) * 2, off + 64)
    b[off + 66] = type
    b[off + 67] = 1
    b.writeUInt32LE(free, off + 68)
    b.writeUInt32LE(free, off + 72)
    b.writeUInt32LE(child, off + 76)
    b.writeUInt32LE(first, off + 116)
    b.writeUInt32LE(length, off + 120)
  }
  entry(at(1), 'Root Entry', 5, 1, small ? start : end, small ? Math.ceil(data.length / 64) * 64 : 0)
  entry(at(1) + 128, name, 2, free, small ? 0 : start, data.length)
  for (let i = 0; i < count; i++) b.writeUInt32LE(i + 1 === count ? end : start + i + 1, at(0) + 4 * (start + i))
  data.copy(b, at(start))
  return b
}

test('复合文档的短流、普通流、4096 字节扇区都按公式头声明的长度读取', () => {
  for (const sector of [512, 4096]) {
    for (const length of [200, 5000]) {
      assert.deepEqual(Array.from(equationMtef(compound(native(v3, length), 'Equation Native', sector)) ?? []), v3)
    }
  }
})

test('复合文档拒绝循环、越界扇区、超大声明和截断的公式头', () => {
  const b = compound(native(v3, 150))
  for (const [index, value] of [[512 + 4, 1], [1536, 0], [1536, 0x12345678], [512 + 12, 3], [1024 + 128 + 120, 0x7fffffff], [2048 + 8, 150]]) {
    const damaged = Buffer.from(b)
    damaged.writeUInt32LE(value, index)
    assert.equal(equationMtef(damaged), null)
  }
  assert.equal(equationMtef(b.subarray(0, -20)), null)
})

test('跨过头部的 109 个扇区表索引仍能取出公式，扩展索引链也检查循环', () => {
  const seed = compound(native(v3, 4096))
  const total = 109 * 128 + 1
  const b = Buffer.alloc((total + 1) * 512)
  const at = (sector: number) => (sector + 1) * 512
  seed.copy(b, 0, 0, 512)
  b.writeUInt32LE(110, 44)
  b.writeUInt32LE(111, 48)
  b.writeUInt32LE(110, 68)
  b.writeUInt32LE(1, 72)
  for (let i = 0; i < 109; i++) b.writeUInt32LE(i, 76 + 4 * i)
  b.fill(255, at(0), at(111))
  b.writeUInt32LE(109, at(110))
  b.writeUInt32LE(end, at(110) + 508)
  for (let i = 0; i < 110; i++) b.writeUInt32LE(0xfffffffd, at(0) + 4 * i)
  b.writeUInt32LE(0xfffffffc, at(0) + 4 * 110)
  b.writeUInt32LE(end, at(0) + 4 * 111)
  seed.copy(b, at(111), 1024, 1536)
  const start = total - 8
  b.writeUInt32LE(start, at(111) + 128 + 116)
  for (let i = start; i < total; i++) b.writeUInt32LE(i + 1 === total ? end : i + 1, at(0) + 4 * i)
  seed.copy(b, at(start), 1536)
  assert.deepEqual(Array.from(equationMtef(b) ?? []), v3)
  b.writeUInt32LE(2, 72)
  b.writeUInt32LE(110, at(110) + 508)
  assert.equal(equationMtef(b), null)
})

test('属性集只取带数学定界符的公式项，校验偏移、长度和属性类型', () => {
  for (const tex of ['$z+1$', '$$z+1$$', '\\[ z+1 \\]', '\\(z+1\\)']) {
    assert.equal(ribbitLatex(compound(property(tex), ribbitName)), 'z+1')
  }
  for (const [off, value] of [[44, 9000], [48, 9000], [52, 0xffffffff], [56, 107], [60, 4], [64, 31], [68, 9999]]) {
    const bytes = property('$k$')
    bytes.writeUInt32LE(value, off)
    assert.equal(ribbitLatex(compound(bytes, ribbitName)), null)
  }
})

test('Word 在原位置输出不同公式对象，重复引用、独立段、表格、缺失和外链分别处理', async () => {
  const zip = new JSZip()
  const obj = (prog: string, id: number) => `<w:r><w:object><v:shape><v:imagedata r:id="preview"/></v:shape><o:OLEObject ProgID="${prog}" r:id="r${id}"/></w:object></w:r>`
  const t = (s: string) => `<w:r><w:t>${s}</w:t></w:r>`
  const p = (s: string) => '<w:p>' + s + '</w:p>'
  let body = p(t('甲') + obj('Equation.3', 1) + t('乙') + obj('Equation.DSMT7', 2) + t('丙'))
  body += p(obj('Equation.KSEE3', 1)) + p(obj('Equation.DSMT4', 3) + obj('Equation.DSMT5', 2)) + p(obj('Equation.DSMT6', 4))
  body += `<w:tbl><w:tr><w:tc>${p(obj('Equation.Ribbit', 5))}</w:tc><w:tc>${p(t('示例'))}</w:tc></w:tr></w:tbl>`
  body += p(obj('Equation.3', 6)) + p(obj('Equation.3', 7))
  zip.file('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`)
  const rel = (id: number, target: string, extra = '') => `<Relationship Id="r${id}" Type="x/oleObject" Target="${target}" ${extra}/>`
  zip.file('word/_rels/document.xml.rels', '<Relationships>' + [1, 2, 3, 5, 6].map(i => rel(i, `embeddings/${i}.bin`)).join('') +
    rel(4, 'https://example.invalid/formula.bin', 'TargetMode="External"') + rel(7, 'media/1.bin') + '</Relationships>')
  zip.file('word/embeddings/1.bin', compound(native(v3)))
  zip.file('word/embeddings/2.bin', compound(native(v5)))
  zip.file('word/embeddings/5.bin', compound(property('$c+2$'), ribbitName))
  zip.file('word/embeddings/6.bin', compound(native([3, 1, 1, 3, 0, 1, 2, 131, 120, 0, 2, 131, 136, 232, 0, 0])))
  zip.file('word/media/1.bin', compound(native(v3)))
  const doc = await parseFile(await zip.generateAsync({ type: 'uint8array' }), '对象.docx')
  assert.equal(doc.blocks[0].text, '甲$q$乙$u$丙')
  assert.equal(doc.blocks[1].latex, 'q')
  assert.equal(doc.blocks[2].text, '[公式]$u$')
  assert.equal(doc.blocks[3].text, '[公式]')
  assert.ok(doc.blocks[4].text.includes('| $c+2$ |'))
  assert.equal(doc.blocks.filter((b) => b.kind === 'image').length, 0)
  assert.equal(listFormulas(doc.blocks).length, 6)
  assert.deepEqual(doc.warnings, ['有 3 个公式没读出来，已在原处标为「[公式]」', '有 1 个公式只读出了一部分，请对照原件核对'])
})

test('表格中的增广矩阵保留列分隔线', () => {
  const cell = escapeCell('$\\begin{array}{c|c}u & v\\end{array}$')
  assert.equal(cell, '$\\begin{array}{c\\char124 c}u & v\\end{array}$')
  assert.equal(escapeCell('$\\text{\\$} + |u|$'), '$\\text{\\$} + \\vert u\\vert $')
})
