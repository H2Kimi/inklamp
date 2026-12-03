// 公式 / 加粗 / 高亮渲染（lib/rich-html.ts）。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderRich } from '../src/lib/rich-html.ts'

test('加粗里带公式：星号不露出来，公式在 <b> 里面', () => {
  const html = renderRich('所以 **矩阵 $A$ 可逆**，继续')
  assert.ok(!html.includes('**'), html)
  assert.match(html, /^所以 <b>矩阵 <span class="katex">/)
  assert.match(html, /可逆<\/b>，继续$/)
})

test('普通加粗、高亮照旧；不成对的 ** 原样留着', () => {
  assert.equal(renderRich('先**移项**再==合并=='), '先<b>移项</b>再<mark>合并</mark>')
  assert.equal(renderRich('只有一个 ** 星号'), '只有一个 ** 星号')
})

test('公式里的 ** 和 == 不当成记号', () => {
  const html = renderRich('$A^{**}$ 和 $a==b$')
  assert.ok(!html.includes('<b>'), html)
  assert.ok(!html.includes('<mark>'), html)
})

test('转义 HTML；正文里的占位字符被去掉，不会冒充公式', () => {
  assert.equal(renderRich('<script>&"'), '&lt;script&gt;&amp;&quot;')
  assert.equal(renderRich('a\uE0000\uE001b'), 'a0b')
})

test('行内公式和紧跟的中文标点包在一起不断行', () => {
  const html = renderRich('答案是 $-3$。下一题')
  assert.match(html, /<span class="math-phrase"><span class="katex">[\s\S]*<\/span>。<\/span>下一题$/)
  // 前面的左括号也一起
  assert.match(renderRich('（$A$ 可逆）'), /^<span class="math-phrase">（<span class="katex">/)
  // 前后没有标点就不包
  assert.ok(!renderRich('设 $A$ 可逆').includes('math-phrase'))
})

test('$$…$$ 独占一行，行末标点跟着公式', () => {
  const html = renderRich('$$3\\cdot(-9)+2\\cdot(-3)=-27-6$$。')
  assert.match(html, /^<span class="math-line"><span class="katex-display">/)
  assert.match(html, /。<\/span>$/)
  assert.match(renderRich('求 $x$ \n ．'), /class="math-phrase".*．<\/span>$/s)
  assert.ok(!html.includes('math-phrase'))
})

test('前面带反斜杠的 \\$ 不算公式', () => {
  assert.equal(renderRich('价格 \\$5 和 \\$6'), '价格 \\$5 和 \\$6')
})
