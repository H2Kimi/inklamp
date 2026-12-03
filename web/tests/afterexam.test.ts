// 考后回忆、补考日期、模拟冲刺的纯函数（components/afterexam/rate.ts、components/mock/labels.ts）。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AfterExamBrief, HitRate } from '../src/api/afterexam.ts'
import { examWhen, rateLines, tierGroup } from '../src/components/afterexam/rate.ts'
import { pauseText } from '../src/components/mock/labels.ts'

const day = (offset: number) => {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const brief = (makeup: { known: boolean } | null) => ({ courseId: 'c', due: false, makeup }) as unknown as AfterExamBrief

test('examWhen：没转补考照原来写「x月x日考试」和天数', () => {
  const w = examWhen(undefined, day(10))
  assert.match(w.line, /^\d+月\d+日考试$/)
  assert.equal(w.short, w.line)
  assert.equal(w.days, 10)
  assert.equal(w.makeup, false)
  assert.deepEqual(examWhen(brief(null), null), { line: '考试日期还没定', short: null, days: null, makeup: false })
})

test('examWhen：补考日期还不知道时不写估的日期、不给天数（侧栏、计划页不再显示「28 天」）', () => {
  const w = examWhen(brief({ known: false }), day(28))
  assert.equal(w.line, '补考 · 日期还不知道')
  assert.equal(w.short, '补考')
  assert.equal(w.days, null)
  assert.equal(w.makeup, true)
})

test('examWhen：补考日期定了写「补考 · x月x日」，天数照常', () => {
  const w = examWhen(brief({ known: true }), day(5))
  assert.match(w.line, /^补考 · \d+月\d+日$/)
  assert.equal(w.short, w.line)
  assert.equal(w.days, 5)
})

const tier = (predicted: number, hit = 0, miss = 0, unsure = 0) => ({ predicted, hit, miss, unsure })
const rate = (over: Partial<HitRate>): HitRate => ({ must: tier(0), key: tier(0), low: tier(0), none: tier(0), extra: 0, marked: 0, ...over })

test('rateLines：有往年卷的课说「往年考得少的」；只按资料估计的课说「了解级的」「说不考的」', () => {
  const r = rate({ key: tier(8, 3), low: tier(4, 2), none: tier(1, 1) })
  assert.deepEqual(rateLines(r), ['重点 8 个，考了 3 个', '往年考得少的考了 3 个'])
  assert.deepEqual(rateLines(r, { materials: true }), ['重点 8 个，考了 3 个', '了解级的考了 2 个', '说不考的考了 1 个'])
})

test('rateLines：加进考点的题仍算不在原来的考点里，另外说加了几个新考点', () => {
  assert.deepEqual(rateLines(rate({ extra: 2 })), ['有 2 道题不在原来的考点里'])
  assert.deepEqual(rateLines(rate({ extra: 2 }), { added: 1 }), ['有 2 道题不在原来的考点里，已加进 1 个新考点'])
  assert.deepEqual(rateLines(rate({ extra: 0 }), { added: 1 }), [])
})

test('tierGroup：只按资料估计的课低频写「了解」，往年没考过写「不考」', () => {
  assert.equal(tierGroup('low'), '低频')
  assert.equal(tierGroup('none'), '往年没考过')
  assert.equal(tierGroup('low', true), '了解')
  assert.equal(tierGroup('none', true), '不考')
  assert.equal(tierGroup('must', true), '必考')
})

test('pauseText：「共 3 分钟」有空格，「共不到 1 分钟」没有', () => {
  assert.equal(pauseText({ count: 1, sec: 20, awayCount: 0, awaySec: 0 }), '暂停 1 次，共不到 1 分钟')
  assert.equal(pauseText({ count: 2, sec: 180, awayCount: 0, awaySec: 0 }), '暂停 2 次，共 3 分钟')
  assert.equal(pauseText({ count: 0, sec: 0, awayCount: 0, awaySec: 0 }), '没有暂停')
})
