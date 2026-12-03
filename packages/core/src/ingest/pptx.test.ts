/**
 * pptx：用 JSZip 现场造一个演示文稿。sldIdLst 的顺序故意和文件名顺序不同（slide3 → slide1 → slide2），
 * 带备注页、页内公式（mc:AlternateContent + a14:m）、图片、表格、自动编号、组合形状、隐藏页。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { parseFile } from './index.ts'

const NS = [
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"',
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
].join(' ')
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'

const rels = (items: [string, string, string][]) =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_REL}">${items
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`)
    .join('')}</Relationships>`

const sp = (ph: string, paras: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
const para = (runs: string, pPr = '') => `<a:p>${pPr}${runs}</a:p>`
const run = (s: string, rPr = '') => `<a:r>${rPr || '<a:rPr lang="zh-CN"/>'}<a:t>${s}</a:t></a:r>`
const slide = (tree: string, attrs = '') =>
  `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS}${attrs}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${tree}</p:spTree></p:cSld></p:sld>`
const notes = (text: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><p:notes ${NS}><p:cSld><p:spTree>${sp('<p:ph type="sldImg"/>', '')}${sp('<p:ph type="body" idx="1"/>', para(run(text)))}${sp('<p:ph type="sldNum" idx="5"/>', para(run('1')))}</p:spTree></p:cSld></p:notes>`

const det = `<m:d><m:dPr><m:begChr m:val="|"/><m:endChr m:val="|"/></m:dPr><m:e><m:m><m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e><m:e><m:r><m:t>b</m:t></m:r></m:e></m:mr><m:mr><m:e><m:r><m:t>c</m:t></m:r></m:e><m:e><m:r><m:t>d</m:t></m:r></m:e></m:mr></m:m></m:e></m:d>`

async function makePptx(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
  )
  zip.file('_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]))
  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId7"/><p:sldId id="257" r:id="rId5"/><p:sldId id="258" r:id="rId6"/></p:sldIdLst></p:presentation>`,
  )
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    rels([
      ['rId5', 'slide', 'slides/slide1.xml'],
      ['rId6', 'slide', 'slides/slide2.xml'],
      ['rId7', 'slide', 'slides/slide3.xml'],
    ]),
  )

  // slide3：放映顺序第 1 页。标题 + 正文占位符（项目符号）+ 公式（Choice 是 a14:m，Fallback 是图片）
  zip.file(
    'ppt/slides/slide3.xml',
    slide(
      sp('<p:ph idx="1"/>', para(run('定义与性质')) + para(run('按行展开'), '<a:pPr lvl="1"/>')) +
        sp('<p:ph type="title"/>', para(run('第1讲 行列式'))) +
        `<mc:AlternateContent><mc:Choice Requires="a14">${sp('', `<a:p><a14:m><m:oMathPara><m:oMath>${det}<m:r><m:t>=ad−bc</m:t></m:r></m:oMath></m:oMathPara></a14:m></a:p>`)}</mc:Choice><mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="9" name="f"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:blipFill><a:blip r:embed="rId3"/></a:blipFill></p:spPr></p:sp></mc:Fallback></mc:AlternateContent>`,
    ),
  )
  zip.file(
    'ppt/slides/_rels/slide3.xml.rels',
    rels([
      ['rId1', 'notesSlide', '../notesSlides/notesSlide3.xml'],
      ['rId3', 'image', '../media/fallback.png'],
    ]),
  )
  zip.file('ppt/notesSlides/notesSlide3.xml', notes('先讲二阶，再讲三阶'))

  // slide1：第 2 页。图片、表格、带行内公式和上标的文本框
  zip.file(
    'ppt/slides/slide1.xml',
    slide(
      sp('<p:ph type="title"/>', para(run('第2讲 矩阵'))) +
        `<p:pic><p:nvPicPr><p:cNvPr id="4" name="图片 3" descr="矩阵乘法示意"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/></p:blipFill><p:spPr/></p:pic>` +
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="表格"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tr><a:tc><a:txBody>${para(run('运算'))}</a:txBody></a:tc><a:tc><a:txBody>${para(run('是否交换'))}</a:txBody></a:tc></a:tr><a:tr><a:tc><a:txBody>${para(run('乘法'))}</a:txBody></a:tc><a:tc><a:txBody>${para(run('否'))}</a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>` +
        sp('', para(run('设') + `<a14:m><m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath></a14:m>` + run('，且 n') + run('3', '<a:rPr baseline="30000"/>'))),
    ),
  )
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    rels([
      ['rId1', 'notesSlide', '../notesSlides/notesSlide1.xml'],
      ['rId2', 'image', '../media/image1.png'],
    ]),
  )
  zip.file('ppt/notesSlides/notesSlide1.xml', notes('注意矩阵乘法不满足交换律'))

  // slide2：第 3 页，隐藏页。副标题、自动编号、组合形状，没有备注
  zip.file(
    'ppt/slides/slide2.xml',
    slide(
      sp('<p:ph type="ctrTitle"/>', para(run('小结'))) +
        sp('', para(run('要点一'), '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>') + para(run('要点二'), '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>')) +
        `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="7" name="组合"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp('', para(run('组合里的文字')))}</p:grpSp>` +
        sp('<p:ph type="sldNum" idx="12"/>', para(run('3'))),
      ' show="0"',
    ),
  )
  zip.file('ppt/slides/_rels/slide2.xml.rels', rels([]))
  zip.file('ppt/media/image1.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  return zip.generateAsync({ type: 'uint8array' })
}

test('pptx：按 sldIdLst 顺序取页，不按文件名', async () => {
  const doc = await parseFile(await makePptx(), '课件.pptx', { role: 'slides' })
  assert.equal(doc.kind, 'pptx')
  assert.equal(doc.role, 'slides')
  assert.equal(doc.header, undefined)
  assert.equal(doc.pages.length, 3)
  const titles = doc.blocks.filter((b) => b.kind === 'heading').map((b) => [b.page, b.text])
  assert.deepEqual(titles, [
    [1, '第1讲 行列式'],
    [2, '第2讲 矩阵'],
    [3, '小结'],
  ])
  // 每页第一个块是标题（即使标题形状在形状树里排在后面）
  for (const pg of [1, 2, 3]) assert.equal(doc.blocks.find((b) => b.page === pg)?.kind, 'heading')
})

test('pptx：正文、公式、图片、表格、备注', async () => {
  const doc = await parseFile(await makePptx(), '课件.pptx')
  const on = (pg: number) => doc.blocks.filter((b) => b.page === pg)
  // 第 1 页
  const p1 = on(1)
  assert.deepEqual(
    p1.filter((b) => b.kind === 'list_item').map((b) => b.text),
    ['定义与性质', '按行展开'],
  )
  const f = p1.find((b) => b.kind === 'formula')
  assert.ok(f, '页内公式')
  assert.equal(f.latex, '\\begin{vmatrix}a&b\\\\c&d\\end{vmatrix}=ad-bc')
  assert.ok(!p1.some((b) => b.kind === 'image'), '公式的 Fallback 图片不应出现')
  const n1 = p1.find((b) => b.kind === 'notes')
  assert.equal(n1?.text, '先讲二阶，再讲三阶')
  assert.equal(n1?.from, 'notes')
  assert.ok(doc.pages[0].text.includes('> 备注：先讲二阶，再讲三阶'))
  // 第 2 页
  const p2 = on(2)
  assert.equal(p2.find((b) => b.kind === 'image')?.text, '![矩阵乘法示意](ppt/media/image1.png)')
  assert.equal(p2.find((b) => b.kind === 'table')?.text, '| 运算 | 是否交换 |\n| --- | --- |\n| 乘法 | 否 |')
  assert.ok(p2.some((b) => b.kind === 'paragraph' && b.text === '设$x^2$，且 n$^{3}$'))
  assert.equal(p2.find((b) => b.kind === 'notes')?.text, '注意矩阵乘法不满足交换律')
  // 第 3 页
  const p3 = on(3)
  assert.deepEqual(
    p3.filter((b) => b.kind === 'list_item').map((b) => b.text),
    ['1. 要点一', '2. 要点二'],
  )
  assert.ok(p3.some((b) => b.text === '组合里的文字'))
  assert.ok(!p3.some((b) => b.kind === 'notes'))
  assert.ok(!p3.some((b) => b.text === '3'), '页码占位符不读')
  assert.ok(doc.warnings.some((w) => w.includes('第 3 页是隐藏幻灯片')))
  for (const pg of doc.pages) {
    assert.equal(pg.garbled, false)
    assert.equal(pg.needsVision, false)
  }
})
