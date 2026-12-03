import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyAnswer } from '../math/verify.ts'
import * as m from './index.ts'
import { property, seeds } from './test-support.ts'

type Deps = ReturnType<typeof m.variantNormalForm>['params']['deps']
const attrs = 'ABCDE', contains = (sup: string, sub: string) => [...sub].every(c => sup.includes(c))

// 两行在给定属性上相等时，依赖约束它们也必须在右部相等。枚举全部相等属性集复核蕴含。
function reference(deps: Deps) {
  const sets = Array.from({ length: 32 }, (_, mask) => [...attrs].filter((_, i) => mask & (1 << i)).join(''))
  const possible = sets.filter(s => deps.every(fd => !contains(s, fd.left) || contains(s, fd.right)))
  const closure = (s: string) => [...attrs].filter(a => possible.filter(p => contains(p, s)).every(p => p.includes(a))).join('')
  const supers = sets.filter(s => closure(s) === attrs)
  const keys = supers.filter(s => !supers.some(t => t !== s && contains(s, t)))
  return { sets, closure, supers, keys }
}
property(m.variantAttributeClosure, ({ deps, start }) => {
  const set = reference(deps).closure(start)
  return { right: `闭包 = {${[...set].reverse().join('， ')}}`, wrong: set.slice(1) }
})
property(m.variantCandidateKeys, ({ deps }) => {
  const { keys } = reference(deps)
  return { right: keys.toReversed().map(k => '{' + [...k].reverse().join('， ') + '}').join('；'),
    wrong: [keys.length > 1 ? keys.slice(1).join(';') : attrs, `${keys.join(';')};Z`] }
})
property(m.variantNormalForm, ({ deps }) => {
  const { sets, closure, supers, keys } = reference(deps)
  const depsPlus = sets.flatMap(s => [...closure(s)].filter(c => !s.includes(c)).map(c => ({ s, c })))
  const nonSuper = depsPlus.filter(({ s }) => !supers.includes(s))
  const nonPrime = nonSuper.filter(({ c }) => !keys.some(k => k.includes(c)))
  const partial = nonPrime.some(({ s }) => keys.some(k => contains(k, s)))
  const level = partial ? '第一范式' : nonPrime.length ? '第二范式' : nonSuper.length ? '第三范式' : 'BC 范式'
  return { right: level, wrong: level === '第一范式' ? '2NF' : '1NF' }
})

property(m.variantJournalEntry, ({ scenario, amount, part, tax }) => {
  const yuan = (n: number) => (n / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })
  const price = yuan(amount), paid = yuan(part), vat = yuan(tax), outstanding = yuan(amount + tax - part), total = yuan(amount + part)
  const debit = [
    [`应交税费（进项税额） ${vat}`, `原材料 ${price}`], [`应收账款 ${outstanding}`, `银行存款 ${paid}`],
    [`银行存款 ${price}`], [`银行存款 ${price}`], [`管理费用 ${paid}`, `生产成本 ${price}`], [`应付账款 ${total}`],
  ][scenario]
  const credit = [
    [`应付账款 ${outstanding}`, `银行存款 ${paid}`], [`应交税费—应交增值税（销项税额） ${vat}`, `主营业务收入 ${price}`],
    [`短期借款 ${price}`], [`应收账款 ${price}`], [`应付职工薪酬 ${total}`], [`库存现金 ${paid}`, `银行存款 ${price}`],
  ][scenario]
  const write = (dr: string[], cr: string[]) => ['贷方：', ...cr.map(a => a + ' 元'), '借方：', ...dr.map(a => a + ' 元')].join('\n')
  return { right: write(debit, credit), wrong: [write(credit, debit), write(debit, [...credit, '库存现金 1.00']), write(['管理费用 1.00'], ['银行存款 1.00'])] }
})
const roundRatio = (n: number, d: number) => Math.floor((2 * n + d) / (2 * d))
for (const make of [m.variantDepreciationStraightLine, m.variantDepreciationDoubleDeclining, m.variantDepreciationYearsSum]) {
  property(make, ({ family, life, year, cost, salvage }) => {
    const base = cost - salvage, charges: number[] = []
    for (let t = 1; t <= life; t++) {
      const remaining = base - charges.reduce((s, c) => s + c, 0)
      if (t === life) charges.push(remaining)
      else if (family === 'depreciation_straight_line') charges.push(roundRatio(base, life))
      else if (family === 'depreciation_years_sum') charges.push(roundRatio(2 * base * (life + 1 - t), life * (life + 1)))
      else if (t === life - 1) charges.push(roundRatio(remaining, 2))
      else charges.push(roundRatio(2 * (remaining + salvage), life))
    }
    assert.equal(charges.reduce((s, n) => s + n), base)
    const annual = charges[year - 1]
    return { right: '折旧额 = ' + (annual / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }) + ' 元',
      wrong: [(annual + 1) / 100 + '元', (annual * 12) / 100 + '元'] }
  })
}

test('四级范式、多借多贷以及折旧末两年的切换均有题可练', () => {
  assert.deepEqual(new Set(seeds.map(s => m.variantNormalForm(s).params.answerContent)), new Set(['1NF', '2NF', '3NF', 'BCNF']))
  assert.equal(new Set(seeds.map(s => m.variantJournalEntry(s).params.scenario)).size, 6)
  const cases = seeds.map(s => m.variantDepreciationDoubleDeclining(s).params)
  for (const n of [0, 1, 2]) assert.ok(cases.some(p => p.life - p.year === n))
  const purchase = seeds.map(m.variantJournalEntry).find(v => v.params.scenario === 0)!
  assert.equal(verifyAnswer(purchase.answer, purchase.params.answerContent.replace('进项', '销项')).ok, false)
})
