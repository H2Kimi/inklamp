/**
 * 老格式转换：在临时目录里先用 soffice 把 docx 转成 .doc，再用 convertLegacyOffice 转回 docx 并解析。
 * 本机没有 LibreOffice 时跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { convertLegacyOffice, findSoffice, parseFile, listFormulas, normalizeLatex, extractFormulas } from './index.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const FIXTURE = join(ROOT, 'fixtures/private/linear-algebra/docx/线性代数期末试卷_2023-2024学年第一学期(1-A).docx')
const soffice = findSoffice()

/** 没有私有 fixtures 时用一个最小的 docx */
async function sampleDocx(): Promise<Uint8Array> {
  if (existsSync(FIXTURE)) return readFileSync(FIXTURE)
  const zip = new JSZip()
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  )
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>《线性代数》期末考试试卷</w:t></w:r></w:p><w:p><w:r><w:t>一、单项选择题</w:t></w:r></w:p></w:body></w:document>`)
  return zip.generateAsync({ type: 'uint8array' })
}

test('convertLegacyOffice：docx → .doc → docx 往返', { skip: soffice ? false : '本机没有 soffice', timeout: 90_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'exam-legacy-test-'))
  try {
    const src = join(dir, 'paper.docx')
    writeFileSync(src, await sampleDocx())
    // 先造一个 .doc
    const t0 = Date.now()
    const docPath = await convertLegacyOffice(src, join(dir, 'doc'), { target: 'doc' })
    assert.ok(docPath && docPath.endsWith('.doc'), '生成 .doc 失败')
    const legacy = await parseFile(readFileSync(docPath), 'paper.doc')
    assert.equal(legacy.kind, 'legacy_office')
    assert.ok(legacy.warnings.length > 0)
    // 再转回 docx
    const t1 = Date.now()
    const back = await convertLegacyOffice(docPath, join(dir, 'back'))
    assert.ok(back && back.endsWith('.docx'), '转回 docx 失败')
    const doc = await parseFile(readFileSync(back), 'paper.docx')
    assert.equal(doc.kind, 'docx')
    const text = doc.pages.map((p) => p.text).join('\n')
    assert.ok(text.includes('线性代数'))
    assert.ok(text.includes('单项选择题'))
    t.diagnostic(`docx→doc ${t1 - t0}ms，doc→docx ${Date.now() - t1}ms，往返后公式 ${listFormulas(doc.blocks).length} 个，警告：${doc.warnings.join('；') || '无'}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * 换一个生成器检验通用性：3 套卷经 LibreOffice 往返（docx→doc→docx）后，OMML 是 LibreOffice 写的，
 * 结构和 Word 不同（整段 m:nor、多字符的上下标底等）。还原率应仍 ≥ 90%。
 * 剩下的差异是 LibreOffice 往返本身丢的信息：转置 T 的正体、分段函数右侧的“无括号”变成了 }。
 */
test('LibreOffice 往返后的 docx：公式还原率', { skip: soffice && existsSync(FIXTURE) ? false : '没有 soffice 或私有 fixtures', timeout: 90_000 }, async (t) => {
  const FIX = dirname(dirname(FIXTURE))
  const papers = (JSON.parse(readFileSync(join(FIX, 'papers.json'), 'utf8')) as { papers: { id: string; file: string; sections: { questions: { stem: string; options?: string[] }[] }[] }[] }).papers
  const dir = mkdtempSync(join(tmpdir(), 'exam-legacy-test-'))
  let total = 0
  let ok = 0
  try {
    for (const p of papers) {
      const src = join(dir, `${p.id}.docx`)
      writeFileSync(src, readFileSync(join(FIX, 'docx', p.file)))
      const docPath = await convertLegacyOffice(src, join(dir, 'doc'), { target: 'doc' })
      assert.ok(docPath)
      const back = await convertLegacyOffice(docPath, join(dir, 'back'))
      assert.ok(back)
      const doc = await parseFile(readFileSync(back), `${p.id}.docx`)
      const pool = new Map<string, number>()
      for (const g of listFormulas(doc.blocks).map(normalizeLatex)) pool.set(g, (pool.get(g) ?? 0) + 1)
      let k = 0
      let n = 0
      for (const s of p.sections)
        for (const q of s.questions)
          for (const f of [q.stem, ...(q.options ?? [])].flatMap((x) => extractFormulas(x)).map(normalizeLatex)) {
            n++
            const c = pool.get(f) ?? 0
            if (c > 0) {
              pool.set(f, c - 1)
              k++
            }
          }
      t.diagnostic(`${p.id}：${k}/${n}`)
      total += n
      ok += k
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  t.diagnostic(`LibreOffice 往返后还原率：${ok}/${total} = ${((ok / total) * 100).toFixed(1)}%`)
  assert.ok(ok / total >= 0.9)
})

test('convertLegacyOffice：没有 soffice 或文件不存在时返回 null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exam-legacy-test-'))
  try {
    assert.equal(await convertLegacyOffice(join(dir, '不存在.doc'), dir), null)
    writeFileSync(join(dir, 'a.doc'), 'x')
    assert.equal(await convertLegacyOffice(join(dir, 'a.doc'), dir, { sofficePath: join(dir, 'no-such-soffice') }), null)
    // 不认识的扩展名
    writeFileSync(join(dir, 'a.xyz'), 'x')
    assert.equal(await convertLegacyOffice(join(dir, 'a.xyz'), dir), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
