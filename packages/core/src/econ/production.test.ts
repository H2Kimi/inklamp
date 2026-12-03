import assert from 'node:assert/strict'
import { test } from 'node:test'
import { variantShortRunProduct, variantReturns, variantOutputMax, variantCostMin, variantProductCost, variantShortRunCost } from './production.ts'
import { property, sample, seeds } from './test-support.ts'

property(variantShortRunProduct, ({ b, c, l }) => {
  const tp = (x: number) => x ** 2 * (b - c * x)
  // 枚举得到两个分界点，五点差分对三次函数给出精确的一阶导数。
  let low = 1, high = 1
  for (let x = 2; x <= b / c; x++) {
    if (tp(x) / x > tp(low) / low) low = x
    if (tp(x) > tp(high)) high = x
  }
  const mp = (tp(l - 2) - 8 * tp(l - 1) + 8 * tp(l + 1) - tp(l + 2)) / 12
  return sample([`L*(${b}-${c}L)`, `L*(2*${b}-3*${c}L)`, tp(l), tp(l) / l, mp, low, high], 5, high)
})

property(variantReturns, ({ a, b, den, f }) => {
  const output = (l: number, k: number) => f * l ** (a / den) * k ** (b / den)
  const logDegree = Math.log2(output(6, 10) / output(3, 5))
  const sign = (x: number) => Math.abs(x) < 1e-8 ? '不变' : x < 0 ? '递减' : '递增'
  const labor = sign(output(4, 2) - 2 * output(3, 2) + output(2, 2))
  const capital = sign(output(2, 4) - 2 * output(2, 3) + output(2, 2))
  return sample([logDegree.toFixed(2), sign(logDegree - 1), labor, capital], 2, labor === '递减' ? '递增' : '递减')
})

function technology(p: ReturnType<typeof variantOutputMax>['params'], l: number, k: number) {
  return p.fixed ? p.f * Math.min(l / p.u, k / p.v) : p.f * l ** (p.a / p.den) * k ** (p.b / p.den)
}

property(variantOutputMax, p => {
  let best = -1, labor = 0
  for (let l = 0; l <= p.given / p.w; l++) {
    const q = technology(p, l, (p.given - p.w * l) / p.r)
    if (q > best) { best = q; labor = l }
  }
  const k = (p.given - p.w * labor) / p.r
  return sample([labor, k, Math.round(best), `${k}*L/${labor}`], 2, Math.round(best) + 1)
})

property(variantCostMin, p => {
  // 在等产量线上逐个代入劳动量并比较支出。固定比例的角点由技术配套量给出。
  let labor = p.given / p.f * p.u, capital = p.given / p.f * p.v
  if (!p.fixed) {
    let min = Infinity
    for (let l = 1; l <= 512; l++) {
      const k = (p.given / (p.f * l ** (p.a / p.den))) ** (p.den / p.b)
      const cost = p.w * l + p.r * k
      if (cost < min) { labor = l; capital = Math.round(k); min = cost }
    }
  }
  assert.ok(Math.abs(technology(p, labor, capital) - p.given) < 1e-8)
  const cost = p.w * labor + p.r * capital
  return sample([labor, capital, cost, `(L*${capital})/${labor}`], 2, cost - 1)
})

property(variantProductCost, ({ a, w, fixedCost }) => {
  const variable = `${w}*(Q/${a})^2`, total = `(${variable}+${fixedCost})`
  return sample([variable, total, total + '/Q', `${w}*2*Q/(${a}*${a})`], 2, variable + '/Q')
})

property(variantShortRunCost, ({ a, b, d, fixed }) => {
  const tvc = (q: number) => q * (d + q * (a * q - b))
  const avc = (q: number) => tvc(q) / q, ac = (q: number) => (fixed + tvc(q)) / q
  let stop = 1, long = 1
  for (let q = 2; q < 64; q++) {
    if (avc(q) < avc(stop)) stop = q
    if (ac(q) < ac(long)) long = q
  }
  const varying = `Q*(${d}+Q*(${a}Q-${b}))`, mc = `${d}+Q*(3*${a}Q-2*${b})`
  return sample([varying, `(${varying})/Q`, `(${fixed}+${varying})/Q`, mc, stop, avc(stop), long, ac(long)], 5, ac(long))
})

test('要素配置同时覆盖固定比例和光滑切点，规模与两种边际报酬分别判断', () => {
  for (const make of [variantOutputMax, variantCostMin]) assert.equal(new Set(seeds.map(s => make(s).params.fixed)).size, 2)
  for (const i of [1, 2, 3]) assert.equal(new Set(seeds.map(s => variantReturns(s).params.answerParts[i].value)).size, 3)
})
