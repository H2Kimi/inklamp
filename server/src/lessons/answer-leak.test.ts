import { test } from 'node:test'
import assert from 'node:assert/strict'
import { concludedValues, revealsIndex, revealsKey, stemStatesAnswer } from './questions.ts'
import { stemRevealsKey } from './leaks.ts'

test('数值结论按完整的数读，条件和同一题里的提问分开看', () => {
  assert.equal(revealsKey('读数为 0.021，下一项在 10.02 处。', '0.02'), false)
  assert.equal(revealsKey('结果为 0.0200。', '0.02'), true)
  assert.equal(revealsKey('例子取在 x=2 处。', '2'), false)
  assert.equal(revealsKey('解得 x=2 时满足。', '2'), true)
  assert.equal(stemRevealsKey('在 x=2 处，切线斜率等于多少？', '2'), false)
  assert.equal(stemRevealsKey('一袋还剩 6 个，加入另一袋，结果等于多少？', '6'), false)
  assert.equal(stemRevealsKey('结果=2，请填空。', '2'), true)
})

test('「正确答案是…」只查新题题面：讲解原题时这么说不算泄题（12-02 用户实测「矩阵的秩」反复被拦）', () => {
  assert.equal(stemStatesAnswer(String.raw`求矩阵 $A=\begin{pmatrix}1&2\\2&4\end{pmatrix}$ 的秩。`), false)
  assert.equal(stemStatesAnswer('求秩。正确答案是 2'), true)
})

test('撞数时把讲解里算出的数交给重试，让新题避开', () => {
  const text = String.raw`化成阶梯形后非零行有两行，所以 $r(A)=2$。上一题：$P(B\mid A)=\frac{3}{9}=\frac{1}{3}$，盒里还剩 9 个。`
  assert.deepEqual(concludedValues(text).sort(), ['1/3', '2', '9'].sort())
  // 短答案照旧严格：讲解里写出「= 2」，答案是 2 的新题会被拦下，重试时带着「不能是 2」
  assert.equal(revealsKey(text, '2'), true)
})

test('判别式中的短数后有指数、符号或连式均属中间量，结论仍然保密', () => {
  for (const s of ['Δ=1²−4·1·1', 'Δ=1^2-4', 'Δ=1×3', 'Δ=1+4', 'Δ=1/3', 'Δ=12']) assert.equal(revealsKey(s, '1'), false, s)
  assert.equal(revealsKey('Δ=1²−4·1·1=−3。', '-3'), true)
  assert.equal(revealsKey('答案是1。', '1'), true)
})

test('短文字答案：讲解刚说「横着看是行」，单步题问「横着排成的一条叫行还是列」算泄题；无关的「是行」不算', async () => {
  const { revealsShortTerm } = await import('./questions.ts')
  const stem = '在行列式里，横着排成的一条叫行还是列？只填一个字。'
  assert.equal(revealsShortTerm('横着看是行，竖着看是列。原题从左上角找位置。', '行', stem), true)
  assert.equal(revealsShortTerm('划去的是第 1 行和第 2 列，剩下的数按原顺序排。', '行', stem), false)
  assert.equal(revealsShortTerm('这个函数是奇函数。', '奇函数', '判断 f(x)=x^3 的奇偶性，填奇函数或偶函数。'), true)
  // 数字答案不归这里管
  assert.equal(revealsShortTerm('所以秩是 2。', '2', '求秩'), false)
})

test('问划掉哪一行、哪一列时，讲解里先说了「第 1 行」算泄题（12-03 模拟学生「一直没懂」第 2 轮）', () => {
  const said = '找第 1 行、第 2 列的余子式，就把这一整行和这一整列划掉，剩下的二阶行列式就是它。'
  assert.equal(revealsIndex(said, '1', '要找元素 0 的余子式，应划掉哪一整行？'), true)
  assert.equal(revealsIndex(said, '2', '那应划掉哪一列？'), true)
  assert.equal(revealsIndex('先划掉第一行。', '1', '应划掉第几行？'), true)
  // 说的是别的行号、别的方向，或题目不问位置：不算
  assert.equal(revealsIndex(said, '3', '应划掉哪一整行？'), false)
  assert.equal(revealsIndex('划掉第 2 列。', '2', '应划掉哪一整行？'), false)
  assert.equal(revealsIndex('第 12 行开始是附录。', '1', '应划掉哪一行？'), false)
  assert.equal(revealsIndex(said, '1', '这个余子式等于多少？'), false)
})
