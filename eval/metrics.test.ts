import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { comparePartitions, greedyMatch, stemSimilarity } from './metrics.ts'
import { renderPaperText, type FixturePaper } from './render.ts'

test('comparePartitions：完全一致、改标签名不影响、完全打散', () => {
  const g = ['a', 'a', 'b', 'b', 'c']
  const same = comparePartitions(['x', 'x', 'y', 'y', 'z'], g)
  assert.equal(same.rand, 1)
  assert.equal(same.ari, 1)
  assert.equal(same.f1, 1)
  const singletons = comparePartitions(['1', '2', '3', '4', '5'], g)
  assert.equal(singletons.precision, 1) // 没有同组对
  assert.equal(singletons.recall, 0)
  assert.equal(singletons.rand, 8 / 10)
  assert.ok(singletons.ari <= 0.0001)
  const one = comparePartitions(['k', 'k', 'k', 'k', 'k'], g)
  assert.equal(one.recall, 1)
  assert.equal(one.precision, 2 / 10)
  assert.ok(Math.abs(one.ari) < 1e-9)
})

test('comparePartitions：ARI 与手算一致', () => {
  // a = {0,1,2}{3,4}，b = {0,1}{2,3,4}：ss=2（01、34），sumA=4，sumB=4，pairs=10
  const r = comparePartitions(['a', 'a', 'a', 'b', 'b'], ['x', 'x', 'y', 'y', 'y'])
  const expected = (4 * 4) / 10
  assert.ok(Math.abs(r.ari - (2 - expected) / (4 - expected)) < 1e-12)
  assert.equal(r.rand, 6 / 10)
})

test('stemSimilarity / greedyMatch', () => {
  assert.equal(stemSimilarity('设 $A$ 为三阶方阵', '设$A$为三阶方阵'), 1)
  const s = stemSimilarity('求矩阵的秩', '求矩阵的逆')
  assert.ok(s > 0.5 && s < 1)
  const { match } = greedyMatch(['计算行列式 D', '求矩阵 X', '证明线性无关'], ['证明向量组线性无关', '计算行列式D', '无关的东西完全不同'])
  assert.deepEqual(match, [1, -1, 0])
})

test('renderPaperText：题号、选项、填空横线、括号（有私有金标准时）', { skip: !existsSync(new URL('../fixtures/private/linear-algebra/papers.json', import.meta.url)) }, () => {
  const data = JSON.parse(readFileSync(new URL('../fixtures/private/linear-algebra/papers.json', import.meta.url), 'utf8'))
  const p: FixturePaper = data.papers[0]
  const t = renderPaperText(p)
  assert.ok(t.startsWith(p.school))
  assert.match(t, /一、单项选择题（/)
  assert.match(t, /\n1．\t设\$A=/)
  assert.match(t, /（A）/)
  assert.match(t, /_{14}/)
  assert.doesNotMatch(t, /\{blank\}|\{paren\}/)
  assert.doesNotMatch(t, /满分|总分100/) // 卷面不写总分（和原卷一致）
})
