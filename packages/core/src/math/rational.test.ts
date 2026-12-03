import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frac, parseRational, q, qAdd, qCmp, qDiv, qEq, qMul, qPow, qSub, qToLatex, qs, tryParseRational } from './rational.ts'

test('q / qs：约分、分母为正', () => {
  assert.deepEqual(q('2/-4'), { n: -1n, d: 2n })
  assert.deepEqual(q('-6/3'), { n: -2n, d: 1n })
  assert.deepEqual(q(0), { n: 0n, d: 1n })
  assert.deepEqual(q('0/5'), { n: 0n, d: 1n })
  assert.deepEqual(q(7n), { n: 7n, d: 1n })
  assert.deepEqual(q(0.1), { n: 1n, d: 10n })
  assert.deepEqual(q(-2.5), { n: -5n, d: 2n })
  assert.deepEqual(q(1e-7), { n: 1n, d: 10000000n })
  assert.deepEqual(q({ n: 4n, d: -6n }), { n: -2n, d: 3n })
  assert.equal(qs(q('6/4')), '3/2')
  assert.equal(qs(q('-282')), '-282')
  assert.throws(() => frac(1n, 0n))
  assert.throws(() => q(Number.NaN))
})

test('四则运算与比较', () => {
  const a = q('1/2')
  const b = q('1/3')
  assert.equal(qs(qAdd(a, b)), '5/6')
  assert.equal(qs(qSub(a, b)), '1/6')
  assert.equal(qs(qMul(a, b)), '1/6')
  assert.equal(qs(qDiv(a, b)), '3/2')
  assert.equal(qs(qAdd(q('1/6'), q('5/6'))), '1')
  assert.equal(qCmp(a, b), 1)
  assert.equal(qCmp(b, a), -1)
  assert.equal(qCmp(a, q('2/4')), 0)
  assert.ok(qEq(qPow(q('-2/3'), 3), q('-8/27')))
  assert.ok(qEq(qPow(q(2), -2), q('1/4')))
  assert.throws(() => qDiv(a, q(0)))
})

test('qToLatex：分数写成 \\frac，负号在前', () => {
  assert.equal(qToLatex(q(-3)), '-3')
  assert.equal(qToLatex(q('1/2')), '\\frac{1}{2}')
  assert.equal(qToLatex(q('-3/4')), '-\\frac{3}{4}')
})

test('parseRational：各种写法', () => {
  const cases: [string, string][] = [
    ['33', '33'],
    ['  -282 ', '-282'],
    ['−282', '-282'],
    ['－５', '-5'],
    ['1/2', '1/2'],
    ['-1/2', '-1/2'],
    ['0.25', '1/4'],
    ['.5', '1/2'],
    ['\\frac{3}{4}', '3/4'],
    ['-\\frac{3}{4}', '-3/4'],
    ['\\dfrac{-6}{8}', '-3/4'],
    ['\\frac12', '1/2'],
    ['$-\\frac{1}{3}$', '-1/3'],
    ['2^3', '8'],
    ['-2^2', '-4'],
    ['(-2)^2', '4'],
    ['2^{-1}', '1/2'],
    ['2^10', '1024'],
    ['2(3+1)', '8'],
    ['2\\cdot 3', '6'],
    ['6÷4', '3/2'],
    ['3×(1/3)', '1'],
    ['\\left(1+\\frac{1}{2}\\right)', '3/2'],
    ['½', '1/2'],
    ['1-2-3', '-4'],
    ['8/4/2', '1'],
  ]
  for (const [src, want] of cases) assert.equal(qs(parseRational(src)), want, src)
})

test('parseRational：看不懂时抛错', () => {
  for (const bad of ['', 'abc', '1/0', '\\sqrt{2}', '1+', '(1', '1 2', '\\frac{1}']) {
    assert.throws(() => parseRational(bad), Error, bad)
  }
  assert.equal(tryParseRational('x'), null)
})

test('天文数字：嵌套乘方、连乘超过位数上限时立刻报错，不卡住', () => {
  const t0 = Date.now()
  for (const s of [
    '(((9^256)^256)^256)^256',
    '((9^256)^256)^256/((9^256)^256)^255+((7^256)^256)^256/((5^256)^256)^256',
    Array.from({ length: 2000 }, () => '9^256').join('*'),
  ]) {
    assert.throws(() => parseRational(s), /数太大/)
  }
  assert.ok(Date.now() - t0 < 2000, `用了 ${Date.now() - t0}ms`)
  // 正常范围的乘方照常算
  assert.equal(qs(parseRational('2^100')), (2n ** 100n).toString())
  assert.equal(qs(parseRational('(1/3)^5')), '1/243')
})
