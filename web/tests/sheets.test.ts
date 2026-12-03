// 自测单、一页纸打印版的排版（components/sheets/layout.ts）：填栏、分页、删到放得下。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { droppedHint, fillColumns, fitOnePage, minColumnHeight, paginateSheet, type OnePageUnit } from '../src/components/sheets/layout.ts'

const b = (key: string, h: number) => ({ key, h })

test('填栏：按顺序填，放不下换栏，栏用完返回 null；比一栏还高的块单独占一栏', () => {
  assert.deepEqual(fillColumns([b('a', 60), b('b', 50), b('c', 40)], 2, 100), [['a'], ['b', 'c']])
  assert.equal(fillColumns([b('a', 60), b('b', 50), b('c', 60)], 2, 100), null)
  assert.deepEqual(fillColumns([b('a', 150), b('b', 50)], 2, 100), [['a'], ['b']])
  assert.deepEqual(fillColumns([], 2, 100), [[]])
  assert.equal(minColumnHeight([b('a', 30), b('b', 30), b('c', 40)], 2), 60)
  assert.equal(minColumnHeight([], 2), 0)
})

test('自测单分页：答案在每页底部时，题目区 + 答案区放得下才加；答案另起一页时题目和答案各自分页', () => {
  const groups = Array.from({ length: 6 }, (_, i) => ({ q: b(`q${i}`, 300), a: b(`a${i}`, 40) }))
  const g = { pageH: 1000, titleH: 60, answerHeadH: 30, cols: 2 }
  const pages = paginateSheet(groups, g, false)
  // 第一页：标题 60 + 答案头 30 + 答案两栏；题目两栏各 3 块要 900 > 剩下的，所以每栏 2 块
  assert.equal(pages[0].title, true)
  assert.deepEqual(pages[0].q, [['q0', 'q1'], ['q2', 'q3']])
  assert.deepEqual(pages[0].a.flat(), ['a0', 'a1', 'a2', 'a3'])
  assert.equal(pages[0].aH, 80)
  assert.deepEqual(pages[1].q.flat(), ['q4', 'q5'])
  assert.equal(pages[1].title, false)
  assert.equal(pages.length, 2)
  // 每组的答案都在它题目的那一页
  for (const p of pages) assert.deepEqual(p.a.flat().map((k) => k.slice(1)), p.q.flat().map((k) => k.slice(1)))

  const sep = paginateSheet(groups, g, true)
  assert.ok(sep.filter((p) => !p.answersPage).every((p) => p.a.length === 0))
  const ans = sep.filter((p) => p.answersPage)
  assert.equal(ans.length, 1, '6 个答案一页放得下')
  assert.deepEqual(ans[0].a.flat(), ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'])
  assert.deepEqual(sep.filter((p) => !p.answersPage).flatMap((p) => p.q.flat()), groups.map((x) => x.q.key))

  // 一组比一页还高：单独占一栏，不卡死
  const giant = paginateSheet([{ q: b('q', 5000), a: b('a', 10) }, groups[0]], g, false)
  assert.deepEqual(giant[0].q[0], ['q'])
  assert.deepEqual(giant.flatMap((p) => p.q.flat()), ['q', 'q0'])
})

test('一页纸超长：按名次从大到小删到放得下，并提示删了几条；考点名、分层标题跟着第一条保留的条目', () => {
  const units: OnePageUnit[] = [
    { key: 'm1', rank: 0, h: 40, pointId: 'pm', section: 'must' },
    { key: 'm2', rank: 3, h: 40, pointId: 'pm', section: 'must' },
    { key: 'k1', rank: 1, h: 40, pointId: 'pk', section: 'key' },
    { key: 'l1', rank: 2, h: 40, pointId: 'pl', section: 'low' },
    { key: 'l2', rank: 4, h: 40, pointId: 'pl', section: 'low' },
  ]
  // 带标题的高度：m1 60、m2 40、k1 60、l1 60、l2 40
  const opts = { cols: 2, H: 120, pointH: () => 10, sectionH: () => 10 }
  // 栏高 120：m1 m2 | k1 l1 | l2 放不下 → 删名次最大的 l2
  const fit = fitOnePage(units, opts)
  assert.deepEqual(fit.dropped, ['l2'])
  assert.deepEqual(fit.columns, [['m1', 'm2'], ['k1', 'l1']])
  assert.equal(droppedHint(fit.dropped.length), '内容太多，已按重要程度删掉了 1 条')
  assert.equal(droppedHint(0), null)
  // 栏高 100：按名次 l2 → m2 → l1 删，必考第一条（名次 0）留着
  const tight = fitOnePage(units, { ...opts, H: 100 })
  assert.deepEqual(tight.dropped, ['l2', 'm2', 'l1'])
  assert.deepEqual(tight.columns, [['m1'], ['k1']])

  // 放得下就不删
  const roomy = fitOnePage(units, { ...opts, H: 400 })
  assert.deepEqual(roomy.dropped, [])
  assert.deepEqual(roomy.columns.flat(), ['m1', 'm2', 'k1', 'l1', 'l2'])

  // 正反两面（栏数翻倍）删得更少
  const both = fitOnePage(units, { ...opts, H: 100, cols: 4 })
  assert.ok(both.dropped.length < tight.dropped.length)

  // 开卷索引必须放：排在最后，先删条目给它腾地方
  const withIndex = fitOnePage(units, { ...opts, H: 200, fixed: [b('index', 200)] })
  assert.ok(withIndex.columns.flat().includes('index'))
  assert.equal(withIndex.columns.flat().at(-1), 'index')
  assert.deepEqual(withIndex.dropped, ['l2', 'm2'])
})
