import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gramsOf, longSpans, numberBlocks } from './privacy-check.ts'

test('隐私检查：矩阵数字一样才算照抄，换了数字不算', () => {
  const real = String.raw`设$A=\\begin{pmatrix}3&1&0\\\\1&2&1\\\\-2&0&4\\end{pmatrix}$，求$A^{-1}$．`
  const copied = String.raw`设 $A=\begin{pmatrix}3&1&0\\1&2&1\\-2&0&4\end{pmatrix}$，求 $A^{-1}$．`
  const changed = String.raw`设 $A=\begin{pmatrix}3&1&0\\1&3&1\\-2&0&4\end{pmatrix}$，求 $A^{-1}$．`
  const B = numberBlocks(real)
  assert.equal([...numberBlocks(copied)].filter((b) => B.has(b)).length, 1)
  assert.equal([...numberBlocks(changed)].filter((b) => B.has(b)).length, 0)
  // 少于 4 个数的小矩阵不算（太常见）
  assert.equal(numberBlocks(String.raw`$\begin{pmatrix}1&2\end{pmatrix}$`).size, 0)
  assert.equal(numberBlocks('二次型 f(x_1,x_2,x_3)=x_1^2+4x_2^2+x_3^2-4x_1x_2 化为标准形').size, 1)
})

test('隐私检查：长段原文才报，题型通用说法不报', () => {
  const real = '某校期末试卷第五题：设某工厂生产甲乙两种产品，每天的产量分别为若干件，已知生产甲产品每件需要工时三小时，生产乙产品每件需要工时两小时，求最大利润。'
  const G = gramsOf(real)
  assert.equal(longSpans('题目：设某工厂生产甲乙两种产品，每天的产量分别为若干件，已知生产甲产品每件需要工时三小时，后略', G).length, 1)
  assert.equal(longSpans('求最大利润。另一题：已知生产甲产品每件需要工时', G).length, 0)
})
