import { createRng } from '../math/random.ts'
import { econVariant, ratio, term } from './variant.ts'

/** 以 y 为计价商品。内点的 x 需求独立于收入，可由反需求积分核对剩余。 */
export function variantQuasilinearDemand(seed: number) {
  const family = 'econ_quasilinear_demand', rng = createRng(family + seed)
  const root = rng.chance(0.5), price = rng.int(2, 8), h = rng.int(2, 6), b = rng.int(1, 4)
  const x = root ? h ** 2 : h, a = root ? 2 * price * h : price + b * x
  const m = price * x + rng.int(4, 20)
  const utility = root ? `${a}\\sqrt x+y` : `${a}x-(${b}/2)x^2+y`
  const inverse = root ? `${a}/(2\\sqrt{x})` : `${a}-${term(b, 'x')}`
  const demand = root ? `(${a}/(2Px))^2` : `(${a}-Px)/${b}`
  const benefit = root ? a * h : a * x - b * x ** 2 / 2
  const surplus = ratio(2 * (benefit - price * x), 2)
  return econVariant(family, seed, { root, a, b, price, m }, {
    stem: `消费者具有拟线性偏好 $U=${utility}$，y 的单价为 1。只考虑两种商品都购买的情形。用 M 和 Px 写出 x、y 的需求式，再求收入 ${m} 元、x 单价 ${price} 元时，购买 x 得到的消费者剩余。`,
    answers: [['demandX', demand], ['demandY', `M-Px*(${demand})`], ['consumerSurplus', surplus]],
    facts: [['内点的反需求', `$P_x=${inverse}$`], ['给定价格下的消费束', `(${x}, ${m - price * x})`], ['总支付意愿与实际支出', `${benefit} 元，${price * x} 元`]],
    steps: [`y 的边际效用和价格均为 1，内点满足 $MU_x=P_x$，即 $P_x=${inverse}$。`,
      `解出 x 的需求 $x=${root ? `(${a}/(2P_x))^2` : `(${a}-P_x)/${b}`}$，再用预算约束写成 $y=M-P_x x$ 并代入 x 的需求式。`,
      `给定价格下购买 ${x} 单位 x。反需求从 0 积到 ${x} 得总支付意愿 ${benefit} 元，减去支出 ${price * x} 元，剩余为 ${surplus} 元。`],
  })
}

export function variantProductivityCost(seed: number) {
  const family = 'econ_productivity_cost', rng = createRng(family + seed)
  const h = rng.int(1, 5), c = rng.int(1, 4), b = 6 * h * c, d = rng.int(2, 12), w = rng.int(3, 12) * 6
  const tp = `${term(d, 'L')}+${term(b, 'L', 2)}-${term(c, 'L', 3)}`
  const ap = `${d}+${term(b, 'L')}-${term(c, 'L', 2)}`
  const mp = `${d}+${term(2 * b, 'L')}-${term(3 * c, 'L', 2)}`
  return econVariant(family, seed, { b, c, d, w }, {
    stem: `用劳动生产率推算短期成本。劳动是唯一可变要素，$Q(L)=${tp}$，工资为 ${w} 元。取产量与边际产量均为正的投入范围。以 L 为自变量，依次写出劳动的平均产量、边际产量、平均可变成本和边际成本，再填平均可变成本最低时的总产量。`,
    answers: [['apFormula', ap], ['mpFormula', mp], ['avcLabor', `${w}/(${ap})`], ['mcLabor', `${w}/(${mp})`], ['quantity', 3 * h * (d + 9 * c * h ** 2)]],
    facts: [['可变成本', `$TVC=${w}L$`], ['平均产量最大的投入量', String(3 * h)], ['最大平均产量', String(d + 9 * c * h ** 2)], ['最低平均可变成本', ratio(w, d + 9 * c * h ** 2)]],
    steps: [`总产量除以 L 得 $AP_L=${ap}$，对 L 求导得 $MP_L=${mp}$。`,
      `把劳动支出除以总产量，$AVC=wL/Q=w/AP_L=${w}/(${ap})$。`,
      `让可变成本和产量都对 L 求导，两导数相除得 $MC=w/MP_L=${w}/(${mp})$。`,
      `平均产量在 $L=${3 * h}$ 时最大，此时平均可变成本最低。代入生产函数得产量 ${3 * h * (d + 9 * c * h ** 2)}，此处 $MC=AVC$。`],
  })
}
