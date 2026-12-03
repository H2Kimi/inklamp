import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROMPT_VERSIONS } from '../extract/prompts.ts'
import type { SourceDoc } from '../types.ts'
import {
  applyVisionPage, carryVisionDifferences, compareVisionText, formulaTokens, hasPageFormula, jpegSize,
  needsPageVision, validateVisionResult, visionCacheKey, visionRequest,
} from './index.ts'

test('视觉页筛选覆盖扫描、乱码和拉平公式，普通文字及 docx 沿用文字层', () => {
  const plain = { needsVision: false, garbled: false }
  assert.equal(needsPageVision('pdf', plain), false)
  assert.equal(needsPageVision('image', { ...plain, needsVision: true }), true)
  assert.equal(needsPageVision('pdf', { ...plain, needsVision: true }), true)
  assert.equal(needsPageVision('pdf', { ...plain, garbled: true }), true)
  assert.equal(needsPageVision('pdf', { ...plain, mathHeavy: true }), true)
  assert.equal(needsPageVision('docx', { needsVision: true, garbled: true, mathHeavy: true }), false)
  assert.equal(hasPageFormula('一、简答题\n1. 答题____'), false)
  assert.equal(hasPageFormula('求 $x^2$'), true)
})

test('识别结果校验卷头、公式定界符和空白页', () => {
  const text = String.raw`1. 求 $` + String.raw`\left\{ \frac{2}{x} \right\}$ 的值____。`
  assert.deepEqual(validateVisionResult({ text: '  \r\n' + text, header: { title: ' 样卷 ', minutes: 90, totalScore: 100 } }), {
    text, header: { title: '样卷', minutes: 90, totalScore: 100 },
  })
  assert.deepEqual(validateVisionResult({ text: '', blank: true }), { text: '', header: {} })
  for (const raw of [
    [], { text: 3 }, { text: '' }, { text: '有字', blank: true }, { text: '缺 $a' }, { text: '空 $$ $$' },
    { text: String.raw`$\frac{1}{2$` }, { text: String.raw`$\begin{pmatrix}1\end{vmatrix}$` },
    { text: '照抄', header: { totalScore: '100' } }, { text: '照抄', header: { minutes: -1 } }, { text: '照抄', header: [] },
    { text: '页\u0000' }, { text: 'x'.repeat(24_001) },
  ]) assert.throws(() => validateVisionResult(raw))
})

test('SourceDoc 保留普通页与卷面结构并为识别块标记来源和置信度', () => {
  const doc: SourceDoc = {
    id: '试用', fileName: '样卷.pdf', kind: 'pdf', warnings: [],
    pages: [
      { page: 1, text: '原文', charCount: 2, garbled: false, needsVision: false },
      { page: 2, text: '乱码', charCount: 2, garbled: true, needsVision: true, mathHeavy: true },
    ],
    blocks: [{ id: '原块', kind: 'paragraph', text: '原文', from: 'text', page: 1, order: 1 }],
  }
  const math = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
  const text = `## 一、计算题\n1. 求____。\n\n$$\n${math}\n\n$$\n\n附注 [看不清]`
  const differences = applyVisionPage(doc, 2, text, text)
  assert.equal(differences.length, 1)
  assert.deepEqual(doc.pages[1], { page: 2, text, charCount: text.replace(/\s/g, '').length, garbled: false, needsVision: false, mathHeavy: true })
  assert.deepEqual(doc.blocks.map((b) => b.kind), ['paragraph', 'heading', 'paragraph', 'formula', 'paragraph'])
  assert.equal(doc.blocks[0].id, '原块')
  assert.equal(doc.blocks[3].latex, math)
  assert.ok(doc.blocks.slice(1).every((b) => b.page === 2 && b.from === 'vision'))
  assert.deepEqual(doc.blocks.slice(1).map((b) => b.confidence), [0.98, 0.98, 0.98, 0.6])
  assert.throws(() => applyVisionPage(doc, 3, text), /没有这一页/)
})

test('双识别忽略等价排版，在原文区间返回文字、公式与矩阵单元格差异', () => {
  const first = String.raw`求秩 $\left.\dfrac{\alpha_{1}}{2}\right|$，$\begin{pmatrix}1&-2\\3&4\end{pmatrix}$，$x^2$。`
  const second = String.raw`求值 $\frac{α_1}{2}\vert$，$\begin{pmatrix}1&2\\3&5\end{pmatrix}$，$x^3$。`
  const d = compareVisionText(first, second)
  assert.deepEqual(d.map((x) => x.kind), ['text', 'matrix', 'formula'])
  assert.equal(first.slice(d[0].start, d[0].end), '秩')
  assert.equal(d[0].alternative, '值')
  assert.deepEqual(d[1].cells, [
    { matrix: 1, row: 1, column: 2, first: '-2', second: '2' },
    { matrix: 1, row: 2, column: 2, first: '4', second: '5' },
  ])
  assert.equal(d[2].alternative, '$x^3$')
  assert.deepEqual(formulaTokens(String.raw`\alpha x \leq y_{2}`), ['\\alpha', 'x', '\\le', 'y', '_', '2'])
  assert.deepEqual(compareVisionText('Ａ 题', 'A题'), [])
})

test('双识别保留插入行的边界，公式内看不清时高亮整个公式', () => {
  const first = '题一\n题三'
  const second = '题一\n题二\n题三'
  const ds = compareVisionText(first, second)
  assert.equal(ds.length, 1)
  const [d] = ds
  assert.equal(first.slice(0, d.start) + d.alternative + first.slice(d.end), second)
  const text = '求 $x+[看不清]$'
  const unreadable = compareVisionText(text)
  assert.deepEqual(unreadable, [{ start: 2, end: text.length, kind: 'unreadable' }])
})

test('保存改稿后保留未修改处的差异，矩阵整块遗漏时列出单元格', () => {
  const math = String.raw`$\begin{vmatrix}1&-2\\3&4\end{vmatrix}$`
  const base = `求秩 ${math}。`
  const changes = compareVisionText(base, '求值。')
  const matrix = changes.find((d) => d.kind === 'matrix')
  assert.ok(matrix)
  assert.equal(matrix.cells?.length, 4)
  assert.ok(matrix.cells?.every((c) => c.second === null))
  const revised = `题一。求值 ${math}。`
  const a = compareVisionText(base, `求值 ${math.replace('-2', '2')}。`)
  const carried = carryVisionDifferences(base, revised, a)
  assert.equal(carried.length, 1)
  assert.equal(revised.slice(carried[0].start, carried[0].end), math)
})

test('缓存键绑定图片字节、提示版本及识别轮次，图片尺寸从 JPEG 读取', () => {
  const image = Uint8Array.from([255,216,255,192,0,11,8,0,90,0,45,1,1,17,0,255,217])
  assert.deepEqual(jpegSize(image), { width: 45, height: 90 })
  assert.throws(() => jpegSize(image.slice(0, -2)))
  const req = visionRequest(image, 1)
  const second = visionRequest(image, 2)
  assert.equal(req.model, 'deepseek-flash')
  assert.equal(req.thinking, 'disabled')
  assert.equal(req.promptVersion, PROMPT_VERSIONS.vision_page)
  assert.equal(second.promptVersion, PROMPT_VERSIONS['vision_page#2'])
  assert.equal(visionCacheKey(req), visionCacheKey(visionRequest(image.slice(), 1)))
  assert.notEqual(req.system, second.system)
  assert.notEqual(visionCacheKey(req), visionCacheKey(second))
  assert.notEqual(visionCacheKey(req), visionCacheKey({ ...req, promptVersion: req.promptVersion + '-new' }))
  assert.notEqual(visionCacheKey(req), visionCacheKey(visionRequest(Uint8Array.from([...image, 0]), 1)))
})
