/**
 * PDF：fixtures/private/linear-algebra/pdf 下 3 个由 LibreOffice 从 docx 转出的 PDF。
 * 看逐页字数、乱码判断、needsVision、卷头，以及公式在文字层里变成了什么样。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inlineFormulaPdf, makePdf, textStream } from './testing/pdf.ts'
import { parseFile, readExamHeader, analyzeGarbled } from './index.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const DIR = join(ROOT, 'fixtures/private/linear-algebra/pdf')
const HAS = existsSync(DIR)
const skip = HAS ? false : '没有私有 fixtures'
/** 学校名从金标准读，不写进仓库 */
const goldSchool = (): string =>
  (JSON.parse(readFileSync(join(ROOT, 'fixtures/private/linear-algebra/papers.json'), 'utf8')) as { papers: { school: string }[] }).papers[0].school.replace(/考试试卷$/, '')

test('pdf（合成）：空白页 needsVision，编码错位判为乱码', async () => {
  const utf8AsLatin1 = (s: string) => String.fromCharCode(...new TextEncoder().encode(s))
  const buf = makePdf([
    textStream(['Linear Algebra Final Exam, Part One', '1. Compute the determinant of the matrix A.', '2. Find the rank of B.']),
    '',
    // UTF-8 中文字节被当成 WinAnsi 字体编码写进 PDF：文字层是 “è¿™æ˜¯…” 这样的乱码
    textStream([utf8AsLatin1('这是一份线性代数期末试卷的第三页内容，'), utf8AsLatin1('用来模拟字体编码错误造成的乱码文字层。')]),
  ])
  const doc = await parseFile(buf, '合成.pdf')
  assert.equal(doc.kind, 'pdf')
  assert.equal(doc.pages.length, 3)
  const [p1, p2, p3] = doc.pages
  assert.ok(p1.text.includes('Compute the determinant'))
  assert.deepEqual([p1.garbled, p1.needsVision], [false, false])
  assert.deepEqual([p2.charCount, p2.garbled, p2.needsVision], [0, false, true])
  assert.equal(p3.garbled, true, `第 3 页应判为乱码：${p3.text.slice(0, 40)}`)
  assert.equal(p3.needsVision, true)
  assert.ok(doc.warnings.some((w) => w.includes('第 2 页几乎没有文字')))
  assert.ok(doc.warnings.some((w) => w.includes('乱码')))
})

test('pdf（合成）：损坏的 PDF 不抛异常', async () => {
  const doc = await parseFile(new TextEncoder().encode('%PDF-1.4\n这不是 PDF'), '坏的.pdf')
  assert.equal(doc.kind, 'pdf')
  assert.equal(doc.blocks.length, 0)
  assert.ok(doc.warnings.length > 0)
})

test('pdf（合成）：只有断行矩阵和游离上下标的页标记 mathHeavy', async () => {
  const doc = await parseFile(makePdf([
    textStream(['This is the introduction of the course.', 'Here are many words without any mathematical structure.']),
    textStream(['1. Read the matrix A in the following problem.', '1 -2 3', '0 -5 6', '7 8 9']),
    textStream(['2. Compute these power expressions:', 'x=1+x0', '2', 'a=b+y1', '3', 'x2+y=0', '4']),
    '',
  ]), '合成页.pdf')
  assert.deepEqual(doc.pages.map((p) => p.mathHeavy === true), [false, true, true, false])
  assert.deepEqual(doc.pages.map((p) => p.needsVision), [false, false, false, true])
  assert.ok(doc.warnings.some((w) => /第 2、3 页公式较多/.test(w)))
})

test('pdf：逐页文字、乱码与 needsVision', { skip }, async (t) => {
  for (const f of readdirSync(DIR).filter((n) => n.endsWith('.pdf')).sort()) {
    const buf = readFileSync(join(DIR, f))
    const t0 = performance.now()
    const doc = await parseFile(buf, f, { role: 'past_paper' })
    const ms = performance.now() - t0
    assert.equal(doc.kind, 'pdf')
    assert.equal(doc.pages.length, 3)
    for (const pg of doc.pages) {
      assert.ok(pg.charCount > 200, `${f} 第 ${pg.page} 页字数 ${pg.charCount}`)
      assert.equal(pg.garbled, false, `${f} 第 ${pg.page} 页误判为乱码：${analyzeGarbled(pg.text).reasons.join('、')}`)
      assert.equal(pg.needsVision, false)
    }
    // 块：大题标题被识别出来，块 id 唯一
    assert.equal(doc.blocks.filter((b) => b.kind === 'heading').length, 4)
    assert.equal(new Set(doc.blocks.map((b) => b.id)).size, doc.blocks.length)
    // 公式多：给出 warning
    assert.ok(doc.warnings.some((w) => w.includes('公式较多')), `${f} 应提示公式结构不可靠`)
    t.diagnostic(
      `${f}：${ms.toFixed(0)}ms，各页字数 ${doc.pages.map((p) => p.charCount).join('/')}，乱码 ${doc.pages.map((p) => p.garbled).join('/')}，needsVision ${doc.pages.map((p) => p.needsVision).join('/')}`,
    )
  }
})

test('pdf：卷头信息（字和数字之间被插了空格也能读）', { skip }, async () => {
  const files = readdirSync(DIR).filter((n) => n.endsWith('.pdf')).sort()
  const headers = await Promise.all(files.map(async (f) => (await parseFile(readFileSync(join(DIR, f)), f)).header))
  assert.deepEqual(headers[0], {
    school: goldSchool(),
    term: '2023-2024学年第一学期',
    title: '《线性代数》期末考试试卷',
    form: '闭卷笔试',
    minutes: 120,
    totalScore: 100,
    paperCode: '1-A',
  })
  for (const h of headers.slice(1)) {
    assert.equal(h?.paperCode, '1-B')
    assert.equal(h?.form, undefined)
    assert.equal(h?.minutes, undefined)
    assert.equal(h?.totalScore, 100)
  }
  // 直接对文字调用也一样
  const text = (await parseFile(readFileSync(join(DIR, files[0])), files[0])).pages[0].text
  assert.equal(readExamHeader(text).minutes, 120)
})

test('pdf：公式在文字层里被拉平（记录现象）', { skip }, async (t) => {
  const f = readdirSync(DIR).filter((n) => n.includes('2023-2024'))[0]
  const doc = await parseFile(readFileSync(join(DIR, f)), f)
  const all = doc.pages.map((p) => p.text).join('\n')
  // 没有任何 LaTeX，希腊字母和运算符是 Unicode
  assert.ok(!all.includes('\\begin'))
  assert.ok(all.includes('α') && all.includes('−') && all.includes('⋯'))
  // 上标掉到下一行：x1^2 变成 "x1" 换行 "2"
  assert.match(all, /x1\n2\+/)
  // 下标被拉平：A_{32} 变成 "A32"
  assert.match(all, /A32/)
  // 矩阵按行拆开：第一行跟在 "A=(" 后面，后面的行单独成行
  assert.match(all, /A=\( ?0 2 −3\n− ?1 3 −3/)
  const sample = all.slice(all.indexOf('5．'), all.indexOf('5．') + 60).replace(/\n/g, '⏎')
  t.diagnostic(`文字层样例：${sample}`)
})

test('文字层夹着行内图片，只提醒命中页，保留两侧的正文', async () => {
  const doc = await parseFile(inlineFormulaPdf(), '插图.pdf')
  assert.deepEqual(doc.pages.map(p => [p.needsVision, !!p.mathHeavy]), [[false, false], [true, true]])
  assert.ok(doc.pages[1].text.includes('A common rule is') && doc.pages[1].text.includes('where the two variables'))
  assert.deepEqual(doc.warnings, ['第 2 页的文字里夹着小图，可能有公式没读出。可用看图识别补全'])
})

test('页眉、小图标、大图、远离正文的图都不触发补公式', async () => {
  const text = textStream(['Ordinary prose for this example without any mathematical notation.', 'A second line of ordinary prose in the middle of the page.'])
  const doc = await parseFile(makePdf([
    text + ' q 36 0 0 18 72 805 cm /Im Do Q',
    text + ' q 9 0 0 9 60 758 cm /Im Do Q',
    text + ' q 300 0 0 145 72 470 cm /Im Do Q',
    text + ' q 36 0 0 12 482 711 cm /Im Do Q',
  ]), '普通插图.pdf')
  assert.equal(doc.pages.length, 4)
  assert.ok(doc.pages.every(p => !p.needsVision && !p.mathHeavy))
})

test('PDF 的内联图像和 Form 内的嵌套变换都使用实际绘制位置', async () => {
  const text = 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (The result is) Tj 1 0 0 1 183 700 Tm (, followed by plain text in this paragraph.) Tj ET'
  const doc = await parseFile(makePdf([
    text + ' q 42 0 0 15 139 697 cm BI /W 3 /H 2 /CS /G /BPC 8 /F /AHx ID 00FF0000FF00> EI Q',
    text + ' q 21 0 0 15 96 697 cm /Fm Do Q',
    text + ' q 21 0 0 15 96 100 cm /Fm Do Q',
  ]), '嵌套图片.pdf')
  assert.deepEqual(doc.pages.map(p => p.needsVision), [true, true, false])
})
