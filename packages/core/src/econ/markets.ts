import { createRng } from '../math/random.ts'
import { econVariant, ratio, term } from './variant.ts'

const elasticities = [[1, 3], [1, 2], [2, 3], [1, 1], [3, 2], [2, 1], [3, 1]] as const
const priceType = (n: number, d: number) => n > d ? '富有弹性' : n === d ? '单位弹性' : '缺乏弹性'

export function variantPointElasticity(seed: number) {
  const family = 'econ_point_elasticity', rng = createRng(family + seed)
  const [n, d] = rng.pick(elasticities), h = rng.int(2, 6), b = rng.int(1, 6)
  const power = rng.chance(0.5)
  const price = power ? h ** d : n * h, quantity = power ? b * h : b * d * h
  const intercept = power ? quantity * h ** n : quantity + b * price
  const equation = power ? `${intercept}P^{-${ratio(n, d)}}` : `${intercept}-${term(b, 'P')}`
  const derivative = power ? `-(${ratio(n, d)})${intercept}P^{-${ratio(n + d, d)}}` : String(-b)
  const slope = ratio(-n * quantity, d * price), ed = ratio(n, d), category = priceType(n, d)
  return econVariant(family, seed, { power, n, d, b, price, intercept }, {
    stem: `某商品的需求函数为 $Q_d=${equation}$。求 $P=${price}$ 时的需求价格点弹性，并判断弹性类型。`,
    answers: [['priceElasticity', ed], ['category', category]],
    facts: [['需求曲线斜率', `$dQ_d/dP=${derivative}$，该点斜率为 ${slope}`], ['该点需求量', String(quantity)], ['弹性大小', ed], ['弹性类型', category]],
    steps: [`先对价格求导，得 $dQ_d/dP=${derivative}$。`, `把价格 ${price} 代入需求函数，得到需求量 ${quantity}。`,
      `按教材取正值，$E_d=-(dQ_d/dP)P/Q_d=-(${slope})\\times ${price}/${quantity}=${ed}$。`,
      `弹性绝对值${n === d ? '等于' : n > d ? '大于' : '小于'} 1，属于${category}。`],
  })
}

export function variantArcElasticity(seed: number) {
  const family = 'econ_arc_elasticity', rng = createRng(family + seed)
  const [n, d] = rng.pick(elasticities), h = rng.int(3, 10), slope = rng.int(1, 6)
  const pm = n * h, qm = d * h * slope, delta = rng.int(1, h - 1) * rng.pick([-1, 1])
  const p1 = pm - delta, p2 = pm + delta, q1 = qm + slope * delta, q2 = qm - slope * delta
  const ed = ratio(n, d)
  return econVariant(family, seed, { p1, p2, q1, q2 }, {
    stem: `某商品价格由 ${p1} 元变为 ${p2} 元，需求量由 ${q1} 件变为 ${q2} 件。用中点公式求需求价格弧弹性，并判断弹性类型。`,
    answers: [['priceElasticity', ed], ['category', priceType(n, d)]],
    facts: [['两点平均价格', String(pm)], ['两点平均数量', String(qm)], ['价格、数量变化', `${p2 - p1}，${q2 - q1}`]],
    steps: [`两点取算术平均，$\\bar P=${pm},\\ \\bar Q=${qm}$。`,
      `分别求变动率，数量为 $${ratio(q2 - q1, qm)}$，价格为 $${ratio(p2 - p1, pm)}$。`,
      `两者相除再取绝对值，弧弹性为 ${ed}，属于${priceType(n, d)}。`],
  })
}

function relatedElasticity(seed: number, family: 'econ_income_elasticity' | 'econ_cross_elasticity') {
  const income = family === 'econ_income_elasticity', rng = createRng(family + seed)
  const sign = rng.pick([-1, 1]), base = rng.int(3, 12), slope = sign * rng.int(1, 5)
  const [n, d] = rng.pick([[1, 2], [2, 3], [3, 2], [2, 1], [3, 1]] as const)
  const at = n * base, quantity = Math.abs(slope) * d * base, intercept = quantity - slope * at
  const variable = income ? 'M' : 'P_y', name = income ? '收入' : '另一商品的价格'
  const equation = String(intercept) + (slope > 0 ? '+' : '') + term(slope, variable)
  const category = income ? (sign < 0 ? '低档品' : n < d ? '必需品' : '奢侈品') : (sign > 0 ? '替代品' : '互补品')
  const elasticity = ratio(slope * at, quantity)
  return econVariant(family, seed, { slope, intercept, at }, {
    stem: `在考察点附近，其他条件固定，商品 x 的需求函数为 $Q_x=${equation}$。当 $${variable}=${at}$ 时，求需求${income ? '收入' : '交叉'}弹性，并判断${income ? 'x 属于必需品、奢侈品还是低档品' : 'x 与 y 是替代品还是互补品'}。`,
    answers: [[income ? 'incomeElasticity' : 'crossElasticity', elasticity], ['category', category]],
    facts: [['该点需求量', String(quantity)], [`需求对${name}的斜率`, String(slope)], ['带符号的弹性', elasticity]],
    steps: [`把 ${at} 代入需求函数得 $Q_x=${quantity}$。`, `需求量对${name}的导数为 ${slope}。乘上 $${at}/${quantity}$ 得弹性 ${elasticity}。`,
      income ? `收入弹性${sign < 0 ? '小于 0' : n < d ? '介于 0 和 1 之间' : '大于 1'}，故为${category}。` :
        `y 涨价会使 x 的需求量${sign > 0 ? '增加' : '减少'}，两者为${category}。`],
  })
}
export const variantIncomeElasticity = (seed: number) => relatedElasticity(seed, 'econ_income_elasticity')
export const variantCrossElasticity = (seed: number) => relatedElasticity(seed, 'econ_cross_elasticity')

function market(seed: number, family: string) {
  const rng = createRng(family + seed), b = rng.int(1, 5), d = rng.int(1, 5), c = rng.int(2, 12)
  const unit = rng.int(1, 4), p = c + b * unit + rng.int(2, 9), q = d * (p - c)
  const a = q + b * p, tax = (b + d) * unit
  return { b, d, c, a, p, q, tax, unit, curves: `$Q_d=${a}-${term(b, 'P')}$，$Q_s=${term(d, 'P')}-${d * c}$` }
}

export function variantMarketEquilibrium(seed: number) {
  const family = 'econ_market_equilibrium', { b, d, c, a, p, q, curves } = market(seed, family)
  return econVariant(family, seed, { b, d, c, a }, {
    stem: `某商品市场的供求函数为${curves}。求市场均衡价格和均衡数量。`,
    answers: [['price', p], ['quantity', q]],
    facts: [['供求相等的方程', `$(${b}+${d})P=${a + d * c}$`], ['均衡价格', String(p)], ['供求双方数量', String(q)]],
    steps: [`市场出清时 $Q_d=Q_s$。移项得到 $${b + d}P=${a + d * c}$。`,
      `解得 $P=${p}$。代回供给函数得 $Q=${d}\\times ${p}-${d * c}=${q}$，此时需求量也为 ${q}。`],
  })
}

export function variantUnitTax(seed: number) {
  const family = 'econ_unit_tax', { b, d, c, a, p, q, tax, unit, curves } = market(seed, family)
  const buyer = d * unit, seller = b * unit, pc = p + buyer, ps = p - seller, after = q - b * buyer
  return econVariant(family, seed, { b, d, c, a, tax }, {
    stem: `某市场税前${curves}。现向卖方征收每件 ${tax} 元的从量税。依次求税后买方支付价、卖方实收价、交易量，以及每件税中买方和卖方各承担多少元。`,
    answers: [['buyerPrice', pc], ['sellerPrice', ps], ['quantity', after], ['buyerTax', buyer], ['sellerTax', seller]],
    facts: [['税前价格与数量', `${p}，${q}`], ['税楔', `$P_c-P_s=${tax}$`], ['税后价格与数量', `${pc}，${ps}，${after}`],
      ['买方和卖方的税负比例', `${ratio(buyer, tax)}，${ratio(seller, tax)}`]],
    steps: [`先令税前供求相等，得价格 ${p}、数量 ${q}。`,
      `需求用买方价，供给用卖方价。把 $P_c=P_s+${tax}$ 代入 $${a}-${b}P_c=${d}P_s-${d * c}$，解得卖方价 ${ps}、买方价 ${pc}。`,
      `代回需求函数得交易量 ${after}。买方每件多付 ${pc}−${p}=${buyer} 元，卖方每件少收 ${p}−${ps}=${seller} 元，两者相加为 ${tax} 元。`],
  })
}

export function variantSurplus(seed: number) {
  const family = 'econ_surplus', rng = createRng(family + seed)
  const d = rng.int(1, 5), s = rng.int(1, 5), c = rng.int(1, 10), q = rng.int(3, 16)
  const p = c + s * q, a = p + d * q
  return econVariant(family, seed, { a, d, c, s }, {
    stem: `某市场的反需求函数为 $P=${a}-${term(d, 'Q')}$，反供给函数为 $P=${c}+${term(s, 'Q')}$。在供求相等时，求消费者剩余和生产者剩余。`,
    answers: [['consumerSurplus', ratio(q * (a - p), 2)], ['producerSurplus', ratio(q * (p - c), 2)]],
    facts: [['成交数量与价格', `${q}，${p}`], ['需求与供给的纵轴截距', `${a}，${c}`], ['两个三角形的高', `${a - p}，${p - c}`]],
    steps: [`令两个价格表达式相等，得成交量 ${q}、成交价 ${p}。`,
      `需求线下、成交价以上的三角形面积为 $CS=${q}(${a}-${p})/2=${ratio(q * (a - p), 2)}$。`,
      `成交价以下、供给线以上的三角形面积为 $PS=${q}(${p}-${c})/2=${ratio(q * (p - c), 2)}$。`],
  })
}
