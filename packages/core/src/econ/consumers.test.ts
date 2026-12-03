import assert from 'node:assert/strict'
import { test } from 'node:test'
import { variantMrs, variantCobbDemand, variantCobbBundle, variantComplements, variantSubstitutes, variantPriceEffects } from './consumers.ts'
import { property, sample, seeds } from './test-support.ts'

property(variantMrs, ({ form, a, b, x, y }) => {
  const utility = (xx: number, yy: number) => form === 'root' ? Math.sqrt(xx * yy) : form === 'log' ? a * Math.log(xx) + yy : xx ** a * yy ** b
  const delta = 1e-5
  const e = (utility(x + delta, y) - utility(x - delta, y)) / (utility(x, y + delta) - utility(x, y - delta))
  return sample([e.toFixed(6)], 0, (1 / e).toFixed(6))
})

property(variantCobbDemand, ({ a, b }) => {
  // 以价格比和预算式消去 y、x，保留未经整理的两个需求式。
  const x = `I/(P_1+(P_2*(${b}*P_1)/(${a}*P_2)))`
  const y = `I/(P_2+(P_1*(${a}*P_2)/(${b}*P_1)))`
  return sample([x, y], 0, x.replace(/^I/, '2I'))
})

property(variantCobbBundle, ({ a, b, factor, px, py, m }) => {
  // 最优点恰在整数格上。逐个比较预算上可行的整数 x，独立求最大效用。
  let bestX = 0, bestY = 0, bestU = -1
  for (let x = 0; x <= m / px; x++) {
    const y = (m - px * x) / py, u = factor * x ** a * y ** b
    if (u > bestU) { bestX = x; bestY = y; bestU = u }
  }
  return sample([bestX, bestY, bestU], 2, bestU - 1)
})

property(variantComplements, ({ a, b, px, py, m }) => {
  let best = -1, buy = 0
  for (let x = 0; x <= m / px; x++) {
    const u = Math.min(x / a, (m - px * x) / (py * b))
    if (u > best) { best = u; buy = x }
  }
  return sample([buy, (m - px * buy) / py, best], 2, best * 2)
})

property(variantSubstitutes, ({ a, b, px, py, m }) => {
  const left = b * m / py, right = a * m / px, x = right >= left ? m / px : 0
  return sample([x, (m - x * px) / py, Math.max(left, right)], 0, right >= left ? 0 : m / px)
})

property(variantPriceEffects, ({ m, p0, p1, py }) => {
  const initial = m / (2 * p0), final = m / (2 * p1), u0 = initial * m / (2 * py)
  const compensated = Math.sqrt(u0 * py / p1)
  // 按另一补偿口径让学生刚能买原束，有限调价时得到不同替代量。
  const affordable = (m + (p1 - p0) * initial) / (2 * p1)
  assert.ok(compensated !== affordable)
  return sample([final - initial, compensated - initial, final - compensated], 1, affordable - initial)
})

test('边际替代率有四种效用，完全替代包括同价效用，补偿同时覆盖涨价与降价', () => {
  assert.equal(new Set(seeds.map(s => variantMrs(s).params.form)).size, 4)
  assert.equal(new Set(seeds.map(s => {
    const { a, b, px, py } = variantSubstitutes(s).params
    return Math.sign(a / px - b / py)
  })).size, 3)
  assert.equal(new Set(seeds.map(s => { const p = variantPriceEffects(s).params; return Math.sign(p.p1 - p.p0) })).size, 2)
})
