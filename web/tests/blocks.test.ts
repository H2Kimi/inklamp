// 模型正文分块（components/tutor/blocks.ts，课堂和错题本助教共用）。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { displayMath, inlineText, parseBlocks } from '../src/components/tutor/blocks.ts'

test('段落、列表、独立公式', () => {
  const b = parseBlocks('第一段\n第二行\n\n1. 先移项\n2. 再求逆\n\n$$X=(A-2E)^{-1}B$$\n\n- 一\n- 二')
  assert.deepEqual(b, [
    { t: 'p', lines: ['第一段', '第二行'] },
    { t: 'ol', items: ['先移项', '再求逆'], start: 1 },
    { t: 'math', tex: 'X=(A-2E)^{-1}B' },
    { t: 'ul', items: ['一', '二'] },
  ])
})

test('\\[…\\] 和 \\(…\\) 定界符；\\\\[2pt] 换行不算', () => {
  assert.deepEqual(parseBlocks('看 \\(A\\) 和\n\\[B\\]'), [{ t: 'p', lines: ['看 $A$ 和'] }, { t: 'math', tex: 'B' }])
  assert.deepEqual(parseBlocks('$$a\\\\[2pt]b$$'), [{ t: 'math', tex: 'a\\\\[2pt]b' }])
})

test('标题按加粗行；> 引用去掉记号（课堂页原来的 LessonText 支持的，合并后保留）', () => {
  assert.deepEqual(parseBlocks('## 小结\n> 先看秩'), [{ t: 'p', lines: ['**小结**', '先看秩'] }])
})

test('流式：没闭合的 $$ 和 $ 先不显示', () => {
  assert.deepEqual(parseBlocks('先看\n\n$$X=', true), [{ t: 'p', lines: ['先看'] }])
  assert.deepEqual(parseBlocks('矩阵 $A=\\begin', true), [{ t: 'p', lines: ['矩阵'] }])
  // 不在流式时原样显示
  assert.deepEqual(parseBlocks('矩阵 $A', false), [{ t: 'p', lines: ['矩阵 $A'] }])
})

test('inlineText：去掉行内代码反引号；流式时去掉没配对的最后一个 **', () => {
  assert.equal(inlineText('用 `rank` 看'), '用 rank 看')
  assert.equal(inlineText('**矩阵 $A$ 可逆**，然后 **还没', true), '**矩阵 $A$ 可逆**，然后 还没')
  assert.equal(inlineText('然后 **还没', false), '然后 **还没')
  assert.equal(inlineText('**成对**', true), '**成对**')
})

test('displayMath：交给 Rich 按独立公式渲染，去掉里面多余的 $', () => {
  assert.equal(displayMath('a=$b$'), '$$a=b$$')
})
