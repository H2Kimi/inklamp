import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSubtitleBody, segmentTerms, subtitleWindow, type SubtitleLine } from './subtitle.ts'

/** 造一份字幕：每行 4 秒，行间停顿 0.2 秒；topic(t) 决定第 t 行讲什么 */
function makeSubs(n: number, topic: (i: number) => string, opts: { punct?: boolean; gapEvery?: number } = {}): { body: SubtitleLine[] } {
  const body: SubtitleLine[] = []
  let t = 0
  for (let i = 0; i < n; i++) {
    const content = topic(i) + (opts.punct && i % 3 === 2 ? '。' : '')
    body.push({ from: t, to: t + 4, content })
    t += 4.2
    if (opts.gapEvery && i % opts.gapEvery === opts.gapEvery - 1) t += 1.5
  }
  return { body }
}

const FILLER = ['大家好我们继续往下看', '这个地方要注意一下', '同学们可以先暂停想一想', '好我们来看下一个问题', '这里写得清楚一点']

test('解析字幕 JSON：丢掉不合法的行并按时间排序', () => {
  const lines = parseSubtitleBody({
    body: [
      { from: 10, to: 12, content: '第二句' },
      { from: 0, to: 2, content: ' 第一句 ' },
      { from: 5, to: 4, content: '倒着的' },
      { from: 'x', to: 3, content: '坏时间' },
      { from: 3, to: 4, content: '' },
      null,
    ],
  })
  assert.deepEqual(lines, [
    { from: 0, to: 2, content: '第一句' },
    { from: 10, to: 12, content: '第二句' },
  ])
  assert.deepEqual(parseSubtitleBody(null), [])
  assert.deepEqual(parseSubtitleBody({ body: 'x' }), [])
})

test('词表：关键词 + 短的段标题，课程名不算', () => {
  const terms = segmentTerms({ title: '1.2 特征值的求法', keywords: ['特征多项式', '特征值', '线性代数', '特征值'] }, ['线性代数'])
  assert.deepEqual(terms.map((t) => t.text), ['特征多项式', '特征值', '特征值求法'])
  assert.equal(terms[0].weight, 1.5)
  assert.equal(terms[1].weight, 1)
})

test('字幕窗口：找到关键词最集中的一段，时长在 2–10 分钟内', () => {
  // 0–200 行（约 14 分钟）：前 80 行讲行列式，80–150 行讲特征值，后面讲二次型
  const subs = makeSubs(200, (i) => {
    if (i >= 80 && i < 150 && i % 3 === 0) return '我们来求这个矩阵的特征值'
    if (i >= 80 && i < 150 && i % 5 === 1) return '先写出特征多项式'
    if (i < 80 && i % 4 === 0) return '这个行列式按第一行展开'
    if (i >= 150 && i % 4 === 0) return '二次型写成矩阵形式'
    return FILLER[i % FILLER.length]
  })
  const lines = parseSubtitleBody(subs)
  const terms = segmentTerms({ title: '特征值的求法', keywords: ['特征值', '特征多项式'] })
  const w = subtitleWindow(terms, lines)
  assert.ok(w)
  const dur = w.endSec - w.startSec
  assert.ok(dur >= 120 && dur <= 615, `时长 ${dur}`)
  // 窗口落在第 80–150 行（约 336–630 秒）附近
  assert.ok(w.startSec >= 80 * 4.2 - 20, `起点 ${w.startSec}`)
  assert.ok(w.endSec <= 150 * 4.2 + 20, `终点 ${w.endSec}`)
  assert.deepEqual(w.hits.slice(0, 2).sort(), ['特征值', '特征多项式'].sort())
  assert.ok(w.hitCount >= 10)
  assert.ok(w.lift > 1.5, `lift ${w.lift}`)
  assert.ok(w.excerpt.includes('特征'))
  assert.ok(w.excerpt.length <= 121)
  assert.ok(w.score > 0.5)
})

test('字幕窗口：起止对齐到字幕行的边界（句号或停顿）', () => {
  const subs = makeSubs(
    120,
    (i) => (i >= 40 && i < 75 && i % 2 === 0 ? '这里用到矩阵的秩' : FILLER[i % FILLER.length]),
    { punct: true },
  )
  const lines = parseSubtitleBody(subs)
  const w = subtitleWindow([{ text: '矩阵的秩', weight: 1.5 }], lines)
  assert.ok(w)
  const startLine = lines.findIndex((l) => Math.floor(l.from) === w.startSec)
  assert.ok(startLine >= 0, '起点是某一行的开头')
  assert.ok(startLine === 0 || lines[startLine - 1].content.endsWith('。'), '起点前一行以句号结尾')
  const endLine = lines.findIndex((l) => Math.ceil(l.to) === w.endSec)
  assert.ok(endLine >= 0, '终点是某一行的结尾')
  assert.ok(lines[endLine].content.endsWith('。') || endLine === lines.length - 1, '终点这一行以句号结尾')
})

test('字幕窗口：短视频整段都算；没有命中返回 null', () => {
  const short = parseSubtitleBody(makeSubs(20, (i) => (i % 4 === 0 ? '克拉默法则的条件' : FILLER[i % 5])))
  const w = subtitleWindow([{ text: '克拉默法则', weight: 1.5 }], short)
  assert.ok(w)
  assert.equal(w.startSec, 0)
  assert.equal(w.endSec, Math.ceil(short[short.length - 1].to))

  assert.equal(subtitleWindow([{ text: '正交变换', weight: 1.5 }], short), null)
  assert.equal(subtitleWindow([], short), null)
  assert.equal(subtitleWindow([{ text: '克拉默法则', weight: 1 }], []), null)
})

test('字幕窗口：只命中一次不算找到（minHits）', () => {
  const lines = parseSubtitleBody(makeSubs(200, (i) => (i === 100 ? '顺便提一下正交矩阵' : FILLER[i % 5])))
  assert.equal(subtitleWindow([{ text: '正交矩阵', weight: 1.5 }], lines), null)
  assert.ok(subtitleWindow([{ text: '正交矩阵', weight: 1.5 }], lines, { minHits: 1 }))
})

test('字幕窗口：分散在两处时取更集中的一处', () => {
  // 第一处：30–40 行有 3 次；第二处：150–170 行有 10 次
  const lines = parseSubtitleBody(
    makeSubs(260, (i) => {
      if (i >= 30 && i < 40 && i % 3 === 0) return '基础解系怎么求'
      if (i >= 150 && i < 170 && i % 2 === 0) return '写出基础解系'
      return FILLER[i % 5]
    }),
  )
  const w = subtitleWindow([{ text: '基础解系', weight: 1.5 }], lines, { minSec: 60, maxSec: 300 })
  assert.ok(w)
  assert.ok(w.startSec >= 140 * 4.2 && w.endSec <= 180 * 4.2, `${w.startSec}-${w.endSec}`)
  assert.equal(w.hitCount, 10)
})
