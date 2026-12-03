import assert from 'node:assert/strict'
import { test } from 'node:test'
import { variantCompetitiveFirm, variantMonopoly, variantCournot, variantPriceDiscrimination } from './firms.ts'
import { property, sample, seeds } from './test-support.ts'

function argMax(fn: (q: number) => number, max: number): number {
  let best = 0
  for (let q = 1; q <= max; q++) if (fn(q) > fn(best)) best = q
  return best
}

property(variantCompetitiveFirm, ({ a, b, c, g, h, fixed, p }) => {
  const profit = (q: number) => (p - c - a * q) * q - fixed
  const q = argMax(profit, Math.max(1, p))
  const lac = (x: number) => g * h ** 2 / x + b + g * x
  const long = Math.min(...Array.from({ length: 40 }, (_, i) => lac(i + 1)))
  return sample([q, profit(q), long], 1, profit(q) + fixed)
})

property(variantMonopoly, ({ a, b, c, k, fixed }) => {
  const profit = (q: number) => (a - b * q) * q - (fixed + c * q + k * q ** 2)
  const q = argMax(profit, Math.ceil(a / b))
  return sample([q, a - b * q, profit(q)], 1, a - 2 * b * q)
})

property(variantPriceDiscrimination, ({ a1, a2, b1, b2, c, fixed }) => {
  const contribution = (a: number, b: number, q: number) => (a - b * q - c) * q
  const q1 = argMax(q => contribution(a1, b1, q), a1), q2 = argMax(q => contribution(a2, b2, q), a2)
  const p1 = a1 - b1 * q1, p2 = a2 - b2 * q2
  assert.notEqual(p1, p2)
  return sample([q1, q2, p1, p2, contribution(a1, b1, q1) + contribution(a2, b2, q2) - fixed], 2, p2)
})

property(variantCournot, ({ a, b, c1, c2 }) => {
  // 联立两厂商边际收益与各自边际成本的条件，再检验任意单方偏离。
  const q1 = (a - 2 * c1 + c2) / (3 * b), q2 = (a - 2 * c2 + c1) / (3 * b)
  const p = a - b * (q1 + q2), first = (p - c1) * q1, second = (p - c2) * q2
  assert.equal(argMax(q => (a - b * (q + q2) - c1) * q, a), q1)
  assert.equal(argMax(q => (a - b * (q + q1) - c2) * q, a), q2)
  return sample([q1, q2, p, first, second], 0, (a - c1) / (2 * b))
})

test('完全竞争覆盖停产、亏损生产、保本和盈利', () => {
  const cases = new Set(seeds.map(s => {
    const [q, profit] = variantCompetitiveFirm(s).params.answerParts.map(part => Number(part.value))
    return q === 0 ? '停产' : Math.sign(profit)
  }))
  assert.deepEqual(cases, new Set(['停产', -1, 0, 1]))
})
