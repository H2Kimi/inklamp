/**
 * 用 JSZip 现场造 docx，覆盖金标准里没有、但真实 Word/WPS 文件常见的结构：
 * 自动编号、样式标题、Symbol 字体、隐藏文字、上标、EQ 域、分页、MathType、图片、文本框、
 * 表格（含合并、公式里的竖线）、单列版式表格、内容控件、修订、超链接、命名空间前缀不同。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { parseFile, listFormulas } from './index.ts'

const NS = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:o="urn:schemas-microsoft-com:office:office"',
].join(' ')

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

async function makeDocx(body: string, extra: { styles?: string; numbering?: string; docXml?: string; pageHeader?: string } = {}): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="word/document.xml"/></Relationships>`,
  )
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL_NS}/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="${REL_NS}/numbering" Target="numbering.xml"/>
<Relationship Id="rId5" Type="${REL_NS}/image" Target="media/image1.png"/>
<Relationship Id="rId9" Type="${REL_NS}/image" Target="media/image2.wmf"/>
<Relationship Id="rId10" Type="${REL_NS}/oleObject" Target="embeddings/oleObject1.bin"/>
<Relationship Id="rId20" Type="${REL_NS}/hyperlink" Target="https://example.com" TargetMode="External"/>
<Relationship Id="rId30" Type="${REL_NS}/header" Target="header1.xml"/>
</Relationships>`,
  )
  if (extra.pageHeader) zip.file('word/header1.xml', `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}>${extra.pageHeader}</w:hdr>`)
  zip.file(
    'word/styles.xml',
    extra.styles ??
      `<?xml version="1.0" encoding="UTF-8"?><w:styles ${NS}>
<w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:basedOn w:val="a"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Q"><w:name w:val="题目"/><w:basedOn w:val="a"/><w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="1"/></w:numPr></w:pPr></w:style>
</w:styles>`,
  )
  zip.file(
    'word/numbering.xml',
    extra.numbering ??
      `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${NS}>
<w:abstractNum w:abstractNumId="0">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="%1、"/><w:suff w:val="nothing"/></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%2．"/></w:lvl>
<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="（%3）"/><w:suff w:val="nothing"/></w:lvl>
</w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val=""/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`,
  )
  zip.file('word/media/image1.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  zip.file('word/document.xml', extra.docXml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`)
  return zip.generateAsync({ type: 'uint8array' })
}

const p = (inner: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`
const t = (s: string, rPr = '') => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`
const num = (lvl: number, id = 1) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`
const mathA = `<m:oMath><m:r><m:t>A</m:t></m:r></m:oMath>`
const absA = `<m:oMath><m:d><m:dPr><m:begChr m:val="|"/><m:endChr m:val="|"/></m:dPr><m:e><m:r><m:t>A</m:t></m:r></m:e></m:d></m:oMath>`

const BODY = [
  p(t('第一章 行列式'), '<w:pStyle w:val="1"/>'),
  p(t('选择题'), num(0)),
  p(t('设') + mathA + t('为三阶方阵') + t('答案：B', '<w:vanish/>'), num(1)),
  p(t('填空：') + t('      ', '<w:u w:val="single"/>') + t('。'), '<w:pStyle w:val="Q"/>'),
  p(t('小问') + `<w:r><w:sym w:font="Symbol" w:char="F061"/></w:r>` + t('b', '<w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/>'), num(2)),
  p(t('计算题'), num(0)),
  p(t('求 x') + t('2', '<w:vertAlign w:val="superscript"/>') + t(' 与 ') + `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> EQ \\f(1,2) </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` + t('；价格$5'), num(1)),
  p(t('共') + `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> NUMPAGES </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` + t('3') + `<w:r><w:fldChar w:fldCharType="end"/></w:r>` + t('页')),
  p(t('要点'), num(0, 2)),
  p(`<w:r><w:br w:type="page"/></w:r>`),
  p(`<m:oMathPara><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></m:oMathPara>`),
  p(t('MathType：') + `<w:r><w:object><v:shape><v:imagedata r:id="rId9" o:title=""/></v:shape><o:OLEObject Type="Embed" ProgID="Equation.DSMT4" r:id="rId10"/></w:object></w:r>`),
  p(
    t('如图') +
      `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="图片 1" descr="电路图"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
  ),
  p(
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:docPr id="2" name="文本框 2"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:txbx><w:txbxContent>${p(t('密封线内不要答题'))}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>${p(t('密封线内不要答题'))}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`,
  ),
  `<w:tbl><w:tr><w:tc>${p(t('题目'))}</w:tc><w:tc>${p(absA)}</w:tc></w:tr><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p(t('a|b'))}</w:tc></w:tr></w:tbl>`,
  `<w:tbl><w:tr><w:tc>${p(t('框内的题目'))}${p(mathA)}</w:tc></w:tr></w:tbl>`,
  `<w:sdt><w:sdtPr/><w:sdtContent>${p(t('内容控件里的文字'))}</w:sdtContent></w:sdt>`,
  p(`<w:del w:id="1" w:author="x"><w:r><w:delText>删除的文字</w:delText></w:r></w:del><w:ins w:id="2" w:author="x">${t('插入的文字')}</w:ins>`),
  p(`<w:hyperlink r:id="rId20">${t('链接文字')}</w:hyperlink>`),
].join('')

test('docx（合成）：编号、标题、符号、隐藏文字、上标、EQ 域、字段', async () => {
  const doc = await parseFile(await makeDocx(BODY), '合成.docx')
  assert.equal(doc.kind, 'docx')
  const texts = doc.blocks.map((b) => `${b.kind}|${b.text}`)
  assert.ok(texts.includes('heading|第一章 行列式'), '样式标题')
  assert.ok(texts.includes('heading|一、选择题'), '中文编号的大题')
  assert.ok(texts.includes('list_item|1．\t设$A$为三阶方阵'), '自动题号 + 行内公式，隐藏文字不出现')
  assert.ok(texts.includes('list_item|2．\t填空：____。'), '样式里的编号、下划线空白变横线')
  assert.ok(texts.includes('list_item|（1）小问αβ'), 'Symbol 字体')
  assert.ok(texts.includes('heading|二、计算题'))
  assert.ok(texts.includes('list_item|1．\t求 x$^{2}$ 与 $\\frac{1}{2}$；价格\\$5'), '换大题后小题重新编号、上标、EQ 域、$ 转义')
  assert.ok(texts.includes('paragraph|共3页'), '域代码不出现，域结果出现')
  assert.ok(texts.includes('list_item|要点'))
  const page2 = doc.pages.find((x) => x.page === 2)
  assert.ok(page2, '分页符之后是第 2 页')
  assert.ok(doc.pages[0].text.includes('- 要点'), '项目符号列表')
})

test('docx（合成）：分页、独立公式、MathType、图片、文本框', async () => {
  const doc = await parseFile(await makeDocx(BODY), '合成.docx')
  const formula = doc.blocks.find((b) => b.kind === 'formula')
  assert.ok(formula)
  assert.equal(formula.latex, '\\frac{1}{2}')
  assert.equal(formula.page, 2)
  assert.equal(formula.from, 'omml')
  assert.ok(doc.blocks.some((b) => b.text === 'MathType：[公式]'))
  assert.ok(doc.warnings.some((w) => w.includes('有 1 个公式没读出来')))
  const img = doc.blocks.find((b) => b.kind === 'image')
  assert.ok(img)
  assert.equal(img.text, '![电路图](word/media/image1.png)')
  assert.equal(img.page, 2)
  // 文本框只出现一次（Choice 和 Fallback 不重复）
  assert.equal(doc.blocks.filter((b) => b.text === '密封线内不要答题').length, 1)
})

test('docx（合成）：表格、单列版式表格、内容控件、修订、超链接', async () => {
  const doc = await parseFile(await makeDocx(BODY), '合成.docx')
  const table = doc.blocks.find((b) => b.kind === 'table')
  assert.ok(table)
  assert.equal(table.text, '| 题目 | $\\vert A\\vert $ |\n| --- | --- |\n| a\\|b |  |')
  assert.ok(doc.blocks.some((b) => b.kind === 'paragraph' && b.text === '框内的题目'))
  assert.ok(doc.blocks.some((b) => b.kind === 'formula' && b.latex === 'A'))
  assert.ok(doc.blocks.some((b) => b.text === '内容控件里的文字'))
  assert.ok(doc.blocks.some((b) => b.text === '插入的文字'))
  assert.ok(!doc.blocks.some((b) => b.text.includes('删除的文字')))
  assert.ok(doc.blocks.some((b) => b.text === '链接文字'))
  // 顺序：行内 A、上标、EQ 域分式、独立公式、表格里的行列式（| 换成了 \vert）、版式表格里的 A
  assert.deepEqual(listFormulas(doc.blocks), ['A', '^{2}', '\\frac{1}{2}', '\\frac{1}{2}', '\\vert A\\vert ', 'A'])
})

test('docx（合成）：Word 记下的排版分页优先，手动分页符不重复计', async () => {
  const body = [
    p(t('第一页')),
    p(t('还是第一页') + `<w:r><w:br w:type="page"/></w:r>`),
    p(`<w:r><w:lastRenderedPageBreak/><w:t>第二页</w:t></w:r>`),
    p(t('第二页的段落，') + `<w:r><w:lastRenderedPageBreak/><w:t>跨到第三页</w:t></w:r>`),
    p(t('第三页')),
  ].join('')
  const doc = await parseFile(await makeDocx(body), 'pages.docx')
  const pageOf = (s: string) => doc.blocks.find((b) => b.text.startsWith(s))?.page
  assert.equal(pageOf('第一页'), 1)
  assert.equal(pageOf('还是第一页'), 1)
  assert.equal(pageOf('第二页'), 2)
  assert.equal(pageOf('第二页的段落'), 2)
  assert.equal(pageOf('第三页'), 3)
  assert.equal(doc.pages.length, 3)
})

test('docx（合成）：命名空间前缀不是 w/m 也能解析', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><ns0:document xmlns:ns0="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:ns1="http://schemas.openxmlformats.org/officeDocument/2006/math"><ns0:body><ns0:p><ns0:r><ns0:t>设</ns0:t></ns0:r><ns1:oMath><ns1:sSup><ns1:e><ns1:r><ns1:t>x</ns1:t></ns1:r></ns1:e><ns1:sup><ns1:r><ns1:t>2</ns1:t></ns1:r></ns1:sup></ns1:sSup></ns1:oMath></ns0:p></ns0:body></ns0:document>`
  const doc = await parseFile(await makeDocx('', { docXml: xml }), 'ns.docx')
  assert.equal(doc.blocks[0].text, '设$x^2$')
})

test('docx（合成）：学校、学年印在页眉里也能读出卷头，页眉不进正文', async () => {
  const pageHeader = p(t('某某师范大学 2024—2025 学年第二学期期末考试')) + p(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`)
  const body = p(t('《概率论》试卷（B卷）')) + p(t('考试形式：开卷　考试时长：90分钟')) + p(t('一、选择题（共40分）')) + p(t('二、计算题（共60分）'))
  const doc = await parseFile(await makeDocx(body, { pageHeader }), '页眉.docx')
  assert.deepEqual(doc.header, {
    school: '某某师范大学',
    term: '2024-2025学年第二学期',
    title: '《概率论》试卷（B卷）',
    form: '开卷',
    minutes: 90,
    totalScore: 100,
    paperCode: 'B',
  })
  assert.ok(!doc.blocks.some((b) => b.text.includes('某某师范大学')))
})

test('docx（合成）：损坏的文件不抛异常', async () => {
  const doc = await parseFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), '坏的.docx')
  assert.equal(doc.kind, 'docx')
  assert.equal(doc.blocks.length, 0)
  assert.ok(doc.warnings.length > 0)
})
