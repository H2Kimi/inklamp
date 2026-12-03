/**
 * 压缩炸弹防护：上传的 docx/pptx 解压后太大、条目太多、声明大小造假时，
 * parseFile 要很快返回带 warning 的空文档，不能卡住或撑爆内存。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { parseFile } from './index.ts'
import { OoxmlPackage, ZipLimitError, zipEntryCount, DEFAULT_ZIP_LIMITS } from './zip.ts'

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

/** 造一个 docx：document.xml 里塞 padBytes 字节的空白（高度可压缩） */
async function bombDocx(padBytes: number): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file('_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="word/document.xml"/></Relationships>`)
  const doc = `<?xml version="1.0"?><w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t>一、选择题</w:t></w:r></w:p>${' '.repeat(padBytes)}</w:body></w:document>`
  zip.file('word/document.xml', doc)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } })
}

/** 把中央目录和本地头里 name 条目的「解压大小」改成 fake（模拟声明值造假） */
function forgeUncompressedSize(buf: Uint8Array, name: string, fake: number): Uint8Array {
  const out = new Uint8Array(buf)
  const dv = new DataView(out.buffer)
  const nameBytes = new TextEncoder().encode(name)
  const matchName = (at: number) => nameBytes.every((b, i) => out[at + i] === b)
  for (let i = 0; i + 46 < out.length; i++) {
    const sig = dv.getUint32(i, true)
    if (sig === 0x04034b50 && dv.getUint16(i + 26, true) === nameBytes.length && matchName(i + 30)) dv.setUint32(i + 22, fake, true)
    if (sig === 0x02014b50 && dv.getUint16(i + 28, true) === nameBytes.length && matchName(i + 46)) dv.setUint32(i + 24, fake, true)
  }
  return out
}

test('压缩炸弹：声明的解压大小超过单件上限，直接拒绝，不解压', async () => {
  const buf = await bombDocx(DEFAULT_ZIP_LIMITS.partBytes + 1024)
  assert.ok(buf.byteLength < 200_000, `样例应该很小，实际 ${buf.byteLength}`)
  const t0 = Date.now()
  const doc = await parseFile(buf, 'bomb.docx')
  assert.ok(Date.now() - t0 < 3000, '应该很快返回')
  assert.equal(doc.kind, 'docx')
  assert.equal(doc.blocks.length, 0)
  assert.equal(doc.pages.length, 0)
  assert.ok(doc.warnings.some((w) => /过大|太大/.test(w)), doc.warnings.join('；'))
})

test('压缩炸弹：声明大小造假时，边解压边计数也能拦住', async () => {
  const raw = await bombDocx(DEFAULT_ZIP_LIMITS.partBytes + 1024)
  const forged = forgeUncompressedSize(raw, 'word/document.xml', 1000)
  const doc = await parseFile(forged, 'forged.docx')
  assert.equal(doc.blocks.length, 0)
  assert.ok(doc.warnings.some((w) => /太大/.test(w)), doc.warnings.join('；'))
})

test('压缩炸弹：整包合计上限和条目数上限', async () => {
  const small = await bombDocx(10_000)
  // 合计上限比 document.xml 还小：读主文档时就超了
  const pkg = await OoxmlPackage.open(small, { maxEntries: 100, partBytes: 1_000_000, totalBytes: 5_000 })
  await assert.rejects(pkg.text('word/document.xml'), ZipLimitError)
  // 条目数：样例有 3 个文件 + JSZip 自动加的 2 个目录条目
  assert.equal(zipEntryCount(small), 5)
  await assert.rejects(OoxmlPackage.open(small, { maxEntries: 4, partBytes: 1_000_000, totalBytes: 5_000_000 }), ZipLimitError)
  // 正常大小的文件照常解析
  const ok = await parseFile(small, 'ok.docx')
  assert.equal(ok.warnings.length, 0, ok.warnings.join('；'))
  assert.ok(ok.blocks.some((b) => b.text.includes('选择题')))
})
