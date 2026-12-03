// 练习、错题本、助教的纯函数（components/learn/labels.ts、components/tutor/blocks.ts 的 autoMath）。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autoMath, clipMathText, inlineText } from '../src/components/tutor/blocks.ts'
import { cellsFilled, cellsToInput, memoryOf, passLine, scoreDelta, scoreSentence, whenText } from '../src/components/learn/labels.ts'

test('autoMath：裸写的下标、上标、命令补 $；已有的公式和普通文字不动', () => {
  assert.equal(autoMath('再讲一遍 A_{ij} 怎么定符号'), '再讲一遍 $A_{ij}$ 怎么定符号')
  assert.equal(
    autoMath('不会用代数余子式 A_{ij}，不知道 A_{ij}=(-1)^{i+j}M_{ij}，也不清楚 A_{3j} 与第 3 行元素无关'),
    '不会用代数余子式 $A_{ij}$，不知道 $A_{ij}=(-1)^{i+j}M_{ij}$，也不清楚 $A_{3j}$ 与第 3 行元素无关',
  )
  assert.equal(autoMath('向量 \\alpha_1, \\alpha_2 线性无关'), '向量 $\\alpha_1, \\alpha_2$ 线性无关')
  assert.equal(autoMath('已经有 $A_{ij}$ 了'), '已经有 $A_{ij}$ 了')
  assert.equal(autoMath('$$X=A^{-1}B$$ 然后 x^2'), '$$X=A^{-1}B$$ 然后 $x^2$')
  assert.equal(autoMath('第 3 行，秩为 2'), '第 3 行，秩为 2')
  assert.equal(autoMath('填空 ____ 处'), '填空 ____ 处')
  assert.equal(autoMath('字段 past_paper 不算'), '字段 past_paper 不算')
  // 没闭合的 $ 之后不动
  assert.equal(autoMath('先看 A_1 再看 $B_{'), '先看 $A_1$ 再看 $B_{')
  assert.equal(inlineText('点 A_{ij}'), '点 $A_{ij}$')
})

test('clipMathText：不切进公式，公式按 3 个字算', () => {
  assert.equal(clipMathText('行变换化 E 时把第 2 行', 40), '行变换化 E 时把第 2 行')
  assert.equal(clipMathText('不会用 A_{ij} 的符号规律，总把正负号弄反了还不知道', 12), '不会用 $A_{ij}$ 的符号规…')
  assert.equal(clipMathText('一二三四五 $\\begin{pmatrix}1\\end{pmatrix}$ 六', 6), '一二三四五…')
})

test('记忆状态：后端给的优先；没有时按阶段兜底', () => {
  assert.equal(memoryOf({ memory: 'solid', phase: 'learning', pAtExam: 0.1 }), 'solid')
  assert.equal(memoryOf({ phase: 'unseen', pAtExam: 0.05 }), 'unlearned')
  assert.equal(memoryOf({}), 'unlearned')
  assert.equal(memoryOf({ phase: 'pretested', pAtExam: 0.05 }), 'unlearned')
  assert.equal(memoryOf({ phase: 'review', pAtExam: 0.8 }), 'solid')
  assert.equal(memoryOf({ phase: 'review', pAtExam: 0.4 }), 'fading')
  assert.equal(memoryOf({ phase: 'learning', pAtExam: 0.9 }), 'fading')
})

test('预计分：一句话、及格线、做错不显示加分', () => {
  assert.equal(scoreSentence(13.3), '照现在的进度，考试大约 13 分')
  assert.equal(passLine(100), 60)
  assert.equal(passLine(150), 90)
  assert.equal(scoreDelta(17.6, 13.3, true), '+5 分')
  assert.equal(scoreDelta(17.6, 13.3, false), null)
  assert.equal(scoreDelta(12, 13.3, false), '−1 分')
  assert.equal(scoreDelta(13.4, 13.3, true), null)
  assert.equal(scoreDelta(13, undefined, true), null)
})

test('时间：今天、昨天写出来', () => {
  const now = new Date(2026, 11, 2, 10, 0)
  assert.equal(whenText(new Date(2026, 11, 2, 0, 27).toISOString(), now), '今天 00:27')
  assert.equal(whenText(new Date(2026, 11, 1, 21, 14).toISOString(), now), '昨天 21:14')
  assert.equal(whenText(new Date(2026, 10, 28, 8, 5).toISOString(), now), '11月28日 08:05')
})

test('矩阵格子 → 核对写法', () => {
  assert.equal(cellsToInput([['1', '2'], ['3/2', ' -4 ']]), '1, 2; 3/2, -4')
  assert.equal(cellsToInput([['1', '']]), '1, ?')
  assert.equal(cellsFilled([['1', '']]), false)
  assert.equal(cellsFilled([['1', '0']]), true)
})
