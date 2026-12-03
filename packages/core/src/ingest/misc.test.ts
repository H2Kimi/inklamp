/**
 * 乱码检测、卷头的各种写法、txt/md/图片/老格式/不支持类型、类型嗅探、sha256。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { detectGarbled, analyzeGarbled, readExamHeader, parseFile, detectKind, sha256Hex, extractFormulas } from './index.ts'

/* ------------------------------ 乱码 ------------------------------ */

test('detectGarbled：正常中文、英文、公式符号不命中', () => {
  assert.equal(detectGarbled(''), false)
  assert.equal(detectGarbled('设 A 为三阶方阵，且 |A|=−3，则 |2A^3+4A^2|=____。'), false)
  assert.equal(detectGarbled('Let α1, α2, ⋯, αm be linearly independent; λ ≤ 3, ξ ∈ ℝ.'), false)
  assert.equal(detectGarbled('Café résumé naïve'), false)
  // 少量私用区字符（项目符号）不算
  assert.equal(detectGarbled(' 第一点内容比较长的一段说明文字\n 第二点内容也比较长的一段说明'), false)
})

test('detectGarbled：私用区、替换符、cid、编码错位都能命中', () => {
  assert.equal(detectGarbled(' 设矩阵 '), true)
  assert.equal(detectGarbled('设矩阵A的特征值为�����，求��'), true)
  assert.equal(detectGarbled('(cid:12)(cid:34)(cid:56)(cid:78) 题目'), true)
  // UTF-8 中文被当成 GBK 解码
  const mojibake = new TextDecoder('gbk').decode(new TextEncoder().encode('设矩阵A的特征值为1，2，3，求矩阵的行列式和逆矩阵。'))
  assert.equal(detectGarbled(mojibake), true)
  assert.ok(analyzeGarbled(mojibake).reasons.some((r) => r.includes('GBK')))
  assert.equal(detectGarbled('锟斤拷锟斤拷锟斤拷'), true)
  // UTF-8 被当成 Latin-1 / Windows-1252
  const latin = new TextDecoder('latin1').decode(new TextEncoder().encode('Café ¿qué? Ñandú ça va à côté'))
  assert.equal(detectGarbled(latin), true)
  const cp1252 = new TextDecoder('windows-1252').decode(new TextEncoder().encode('这是一份线性代数期末试卷'))
  assert.equal(detectGarbled(cp1252), true)
  // 正常的法语长句不误判
  assert.equal(detectGarbled("Les élèves étudient l'algèbre linéaire à l'université pendant le premier semestre de l'année."), false)
  // 中文为主但夹着大量 À–ÿ：数学字体映射丢失
  assert.equal(detectGarbled('设矩阵满足ÃÄÅÆÇÈÉ方程组有解，求ËÌÍÎÏ的值并说明理由'), true)
})

/* ------------------------------ 卷头 ------------------------------ */

test('readExamHeader：开卷、小时、满分、A 卷', () => {
  const h = readExamHeader(['北京某某大学2022-2023学年秋季学期', '《高等数学》期末考试试卷（A卷）', '考试方式：开卷　考试时间：2小时　满分：150分', '一、选择题（共30分）'].join('\n'))
  assert.equal(h.school, '北京某某大学')
  assert.equal(h.term, '2022-2023学年秋季学期')
  assert.equal(h.title, '《高等数学》期末考试试卷（A卷）')
  assert.equal(h.form, '开卷')
  assert.equal(h.minutes, 120)
  assert.equal(h.totalScore, 150)
  assert.equal(h.paperCode, 'A')
})

test('readExamHeader：勾选框、学院、大题分数加总', () => {
  const text = [
    '某某理工大学信息学院',
    '2021—2022 学年 第二学期 线性代数 补考试卷',
    '考试形式：闭卷☑ 开卷□　答题时间：100 分钟　试卷类型：B',
    '学院：________ 姓名：________',
    '一、填空题（每空2分，共20分）',
    '1. 题目',
    '二、计算题（共80分）',
  ].join('\n')
  const h = readExamHeader(text)
  assert.equal(h.school, '某某理工大学信息学院')
  assert.equal(h.term, '2021-2022学年第二学期')
  assert.equal(h.form, '闭卷')
  assert.equal(h.minutes, 100)
  assert.equal(h.paperCode, 'B')
  assert.equal(h.totalScore, 100)
  assert.equal(h.title, '2021—2022学年第二学期线性代数补考试卷')
})

test('readExamHeader：读不到就留空', () => {
  assert.deepEqual(readExamHeader('第三章 矩阵\n本章介绍矩阵的运算'), {})
  const h = readExamHeader('答题时限：　　　分钟　考试形式：　　　　　\n试卷编号：　1-B')
  assert.equal(h.minutes, undefined)
  assert.equal(h.form, undefined)
  assert.equal(h.paperCode, '1-B')
})

/* ------------------------------ 文本类 ------------------------------ */

test('txt：UTF-8 与 GBK 都能读，按空行分段，大题标题识别', async () => {
  const text = '线性代数复习提纲\n\n一、行列式\n\n1. 掌握按行展开\n2. 会算范德蒙德行列式\n\n二、矩阵'
  const utf8 = await parseFile(new TextEncoder().encode(text), '提纲.txt', { role: 'outline' })
  assert.equal(utf8.kind, 'txt')
  assert.equal(utf8.role, 'outline')
  assert.equal(utf8.header, undefined)
  assert.deepEqual(
    utf8.blocks.map((b) => [b.kind, b.text]),
    [
      ['paragraph', '线性代数复习提纲'],
      ['heading', '一、行列式'],
      ['paragraph', '1. 掌握按行展开\n2. 会算范德蒙德行列式'],
      ['heading', '二、矩阵'],
    ],
  )
  // GBK 编码（Windows 记事本）：用 GB18030 解码
  const gbk = Uint8Array.from([0xd4, 0xb2, 0xd3, 0xeb, 0xcf, 0xdf, 0xb6, 0xce]) // “圆与线段”
  const doc = await parseFile(gbk, 'gbk.txt')
  assert.equal(doc.blocks[0].text, '圆与线段')
  assert.ok(doc.warnings.some((w) => w.includes('GB18030')))
  // 换页符分页
  const paged = await parseFile(new TextEncoder().encode('第一页\f第二页'), 'p.txt')
  assert.equal(paged.pages.length, 2)
  assert.equal(paged.blocks[1].page, 2)
})

test('md：标题、列表、表格、独立公式、行内公式、代码块', async () => {
  const md = [
    '# 第一章',
    '',
    '设 $A$ 可逆，则 $|A|\\ne 0$。',
    '',
    '- 要点一',
    '- 要点二',
    '  续行',
    '',
    '$$',
    'A^{-1}=\\frac{1}{|A|}A^*',
    '$$',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```',
    '# 不是标题',
    '```',
    '![图](a.png)',
  ].join('\n')
  const doc = await parseFile(new TextEncoder().encode(md), '笔记.md', { role: 'notes' })
  assert.equal(doc.kind, 'md')
  const kinds = doc.blocks.map((b) => b.kind)
  assert.deepEqual(kinds, ['heading', 'paragraph', 'list_item', 'list_item', 'formula', 'table', 'paragraph', 'image'])
  assert.equal(doc.blocks[0].text, '第一章')
  assert.equal(doc.blocks[3].text, '要点二\n续行')
  assert.equal(doc.blocks[4].latex, 'A^{-1}=\\frac{1}{|A|}A^*')
  assert.deepEqual(extractFormulas(doc.blocks[1].text), ['A', '|A|\\ne 0'])
  assert.ok(doc.pages[0].text.startsWith('# 第一章'))
})

/* ------------------------------ 其他类型 ------------------------------ */

test('图片：needsVision，记为 image 块', async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const doc = await parseFile(png, '拍照.jpg')
  assert.equal(doc.kind, 'image')
  assert.equal(doc.pages[0].needsVision, true)
  assert.equal(doc.blocks[0].kind, 'image')
  assert.equal(doc.blocks[0].id, `${doc.id}:1:1`)
})

test('老格式与不支持的类型：给 warning，不抛异常', async () => {
  const ole = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])
  const doc = await parseFile(ole, '期末.doc')
  assert.equal(doc.kind, 'legacy_office')
  assert.ok(doc.warnings[0].includes('.docx'))
  const ppt = await parseFile(ole, '课件.ppt')
  assert.equal(ppt.kind, 'legacy_office')
  assert.ok(ppt.warnings[0].includes('.pptx'))
  // 扩展名写成 docx 但其实是老格式
  assert.equal((await parseFile(ole, '改了名.docx')).kind, 'legacy_office')
  assert.equal((await parseFile(ole, '表格.xls')).kind, 'unsupported')
  const zip = new JSZip()
  zip.file('xl/workbook.xml', '<workbook/>')
  const xlsx = await parseFile(await zip.generateAsync({ type: 'uint8array' }), '成绩.xlsx')
  assert.equal(xlsx.kind, 'unsupported')
  assert.ok(xlsx.warnings[0].includes('.xlsx'))
})

test('detectKind：按文件头判断，不只看扩展名', async () => {
  assert.equal(await detectKind(new TextEncoder().encode('%PDF-1.7\n...'), '其实是pdf.docx'), 'pdf')
  assert.equal(await detectKind(new TextEncoder().encode('{\\rtf1\\ansi 文字}'), '老文档.doc'), 'legacy_office')
  assert.equal(await detectKind(new TextEncoder().encode('# 标题'), 'a.markdown'), 'md')
  assert.equal(await detectKind(new Uint8Array([1, 2, 3]), 'a.bin'), 'unsupported')
})

test('sha256Hex', () => {
  assert.equal(sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})
