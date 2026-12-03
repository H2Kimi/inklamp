import assert from 'node:assert/strict'
import { variantProductivityCost, variantQuasilinearDemand } from './connections.ts'
import { property, sample } from './test-support.ts'

property(variantQuasilinearDemand, ({ root, a, b, price, m }) => {
  const demand = root ? `${a * a}/(4*P_x^2)` : `${a}/${b}-P_x/${b}`
  const substitute = root ? (a / (2 * price)) ** 2 : (a - price) / b
  const y = m - price * substitute
  const gross = (x: number) => root ? a * Math.sqrt(x) : a * x - b * x * x / 2
  const benefit = gross(substitute) - gross(0)
  assert.ok(y > 0)
  const u = (x: number) => gross(x) + m - price * x
  assert.ok(u(substitute) > u(substitute - 0.1) && u(substitute) > u(substitute + 0.1))
  return sample([demand, `I-(${demand})*P_x`, benefit - substitute * price], 2, benefit)
})

property(variantProductivityCost, ({ b, c, d, w }) => {
  const output = `(L*(${d}+L*(${b}-${c}L)))`
  const marginal = `(${d}+L*(2*${b}-3*${c}L))`
  const peak = b / (2 * c), quantity = peak * (d + b * peak - c * peak ** 2)
  return sample([output + '/L', marginal, `${w}*L/${output}`, `${w}/${marginal}`, quantity], 3, `${w}*L/${output}`)
})
