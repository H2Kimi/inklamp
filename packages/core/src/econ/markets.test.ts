import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  variantPointElasticity, variantArcElasticity, variantIncomeElasticity, variantCrossElasticity,
  variantMarketEquilibrium, variantUnitTax, variantSurplus,
} from './markets.ts'
import { property, sample, seeds } from './test-support.ts'

const classify = (e: number) => Math.abs(e - 1) < 1e-6 ? '单位' : e > 1 ? '富于弹性' : '缺乏'
const percent = (n: number) => (100 * n).toFixed(2) + '%'

property(variantPointElasticity, ({ power, n, d, b, intercept, price }) => {
  const demand = (p: number) => power ? intercept * p ** (-n / d) : intercept - b * p
  const h = price * 1e-5
  const slope = (demand(price + h) - demand(price - h)) / (2 * h)
  const e = -slope * price / demand(price)
  return sample([percent(-e), classify(e)], 1, classify(e) === '单位' ? '富有弹性' : '单位弹性')
})

property(variantArcElasticity, ({ p1, p2, q1, q2 }) => {
  const priceRate = (p2 - p1) / ((p1 + p2) / 2), quantityRate = (q2 - q1) / ((q1 + q2) / 2)
  const magnitude = Math.abs(quantityRate / priceRate)
  const basePeriod = Math.abs(((q2 - q1) / q1) / ((p2 - p1) / p1))
  return sample([percent(-magnitude), classify(magnitude)], 0, basePeriod)
})

property(variantIncomeElasticity, ({ intercept, slope, at }) => {
  const demand = (m: number) => intercept + slope * m
  const e = (demand(at + 1) / demand(at) - 1) * at
  return sample([percent(e), e < 0 ? '劣等品' : e < 1 ? '生活必需品' : '奢侈商品'], 0, percent(-e))
})

property(variantCrossElasticity, ({ intercept, slope, at }) => {
  const q = intercept + slope * at
  const e = ((intercept + slope * (at + 1)) - q) / q * at
  return sample([e.toFixed(2), e > 0 ? '互为替代品' : '互为互补品'], 1, e > 0 ? '互补品' : '替代品')
})

property(variantMarketEquilibrium, ({ a, b, c, d }) => {
  const price = (a + d * c) / (b + d), quantity = d * (price - c)
  assert.equal(a - b * price, quantity)
  return sample([price, quantity], 1, a)
})

property(variantUnitTax, ({ a, b, c, d, tax }) => {
  const before = (a + c * d) / (b + d)
  // 从数量入手，买卖双方的反函数之差恰好等于税额。
  const quantity = (a / b - c - tax) / (1 / b + 1 / d)
  const pc = (a - quantity) / b, ps = c + quantity / d
  assert.ok(Math.abs(pc - ps - tax) < 1e-8 && quantity > 0)
  const buyer = pc - before, seller = before - ps
  return sample([pc.toFixed(2), ps.toFixed(2), quantity.toFixed(2), buyer.toFixed(2), seller.toFixed(2)], 1, pc)
})

property(variantSurplus, ({ a, d, c, s }) => {
  const quantity = (a - c) / (s + d), price = c + s * quantity
  // 积分线性反需求和反供给，再分别减去、加回实际支出。
  const benefit = a * quantity - d * quantity ** 2 / 2, cost = c * quantity + s * quantity ** 2 / 2
  const paid = price * quantity
  return sample([benefit - paid, paid - cost], 0, 2 * (benefit - paid))
})

test('价格弹性覆盖两种需求以及三种分类，收入和交叉弹性保留方向', () => {
  const point = seeds.map(s => variantPointElasticity(s).params)
  assert.equal(new Set(point.map(p => [p.power, p.answerParts[1].value].join())).size, 6)
  assert.equal(new Set(seeds.map(s => variantIncomeElasticity(s).params.answerParts[1].value)).size, 3)
  assert.equal(new Set(seeds.map(s => variantCrossElasticity(s).params.answerParts[1].value)).size, 2)
})
