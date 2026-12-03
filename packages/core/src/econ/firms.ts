import { createRng } from '../math/random.ts'
import { econVariant, term } from './variant.ts'

export function variantCompetitiveFirm(seed: number) {
  const family = 'econ_competitive_firm', rng = createRng(family + seed)
  const g = rng.int(1, 3), h = rng.int(2, 9), d = rng.int(1, 3), capacity = rng.int(2, 8), c = rng.int(3, 12)
  // 短期总成本比长期总成本多 d(Q-capacity)^2，在既有规模的切点处两者相等。
  const b = c + 2 * d * capacity, a = g + d, fixed = g * h ** 2 + d * capacity ** 2
  const shutdown = rng.chance(0.2), q = shutdown ? 0 : rng.int(1, 12)
  const p = shutdown ? c - rng.int(1, c - 1) : c + 2 * a * q
  const cost = fixed + c * q + a * q ** 2, profit = p * q - cost
  const longPrice = b + 2 * g * h
  return econVariant(family, seed, { g, h, b, a, c, fixed, p }, {
    stem: `完全竞争厂商面对市价 ${p} 元，短期总成本 $STC=${fixed}+${term(c, 'Q')}+${term(a, 'Q', 2)}$，停产仍须付固定成本。求短期最优产量和利润。行业可自由进出，厂商相同，长期平均成本 $LAC=${g * h ** 2}/Q+${b}+${term(g, 'Q')}$，再求长期均衡价格。`,
    answers: [['quantity', q], ['profit', profit], ['longPrice', longPrice]],
    facts: [['短期边际成本', `$MC=${c}+${term(2 * a, 'Q')}$`], ['短期收入与成本', `${p * q}，${cost}`], ['长期平均成本最低的产量', String(h)]],
    steps: [shutdown ? `对每个正产量都有 $AVC=${c}+${term(a, 'Q')}>${p}$，继续生产会扩大损失，取 Q=0。` :
      `在边际成本上升段令 $P=MC$，即 $${p}=${c}+${term(2 * a, 'Q')}$，得 Q=${q}。此时价格高于 AVC，可以生产。`,
      `用总收入减短期总成本，利润为 ${p * q}−${cost}=${profit} 元。`,
      `长期自由进出使价格等于最低 LAC。令 $dLAC/dQ=${g}-${g * h ** 2}/Q^2=0$ 得 $Q=${h}$，代回得到价格 ${longPrice} 元。`],
  })
}

export function variantMonopoly(seed: number) {
  const family = 'econ_monopoly', rng = createRng(family + seed)
  const b = rng.int(1, 6), c = rng.int(2, 12), k = rng.int(1, 4), q = rng.int(2, 12), fixed = rng.int(4, 30)
  const a = c + 2 * (b + k) * q, p = a - b * q, tr = p * q, tc = fixed + c * q + k * q ** 2
  return econVariant(family, seed, { a, b, c, k, fixed }, {
    stem: `单一定价的垄断厂商面临反需求 $P=${a}-${term(b, 'Q')}$，短期成本 $TC=${fixed}+${term(c, 'Q')}+${term(k, 'Q', 2)}$。求利润最大时的产量、价格和利润。`,
    answers: [['quantity', q], ['price', p], ['profit', tr - tc]],
    facts: [['边际收益', `$MR=${a}-${term(2 * b, 'Q')}$`], ['边际成本', `$MC=${c}+${term(2 * k, 'Q')}$`], ['总收益与成本', `${tr}，${tc}`]],
    steps: [`写出 $TR=PQ$ 后求导，得 $MR=${a}-${term(2 * b, 'Q')}$。`,
      `令边际收益等于边际成本，解得 $Q=${q}$。边际收益递减且边际成本递增，此处利润最大。`,
      `回到需求曲线读出价格 $P=${p}$，利润为 $PQ-TC=${tr}-${tc}=${tr - tc}$。`],
  })
}

export function variantPriceDiscrimination(seed: number) {
  const family = 'econ_price_discrimination', rng = createRng(family + seed)
  const c = rng.int(2, 9), fixed = rng.int(3, 20), b1 = rng.int(1, 4), b2 = rng.int(1, 4), q1 = rng.int(3, 9)
  let q2 = rng.int(2, 10)
  if (b1 * q1 === b2 * q2) q2++
  const a1 = c + 2 * b1 * q1, a2 = c + 2 * b2 * q2, p1 = a1 - b1 * q1, p2 = a2 - b2 * q2
  const tr = p1 * q1 + p2 * q2, tc = fixed + c * (q1 + q2)
  return econVariant(family, seed, { a1, a2, b1, b2, c, fixed }, {
    stem: `某厂商对两个不能转售的市场实行三级价格歧视。反需求分别为 $P_1=${a1}-${term(b1, 'Q_1')}$、$P_2=${a2}-${term(b2, 'Q_2')}$，总成本 $TC=${fixed}+${c}(Q_1+Q_2)$。依次求最优销量 Q1、Q2，各自价格 P1、P2 和总利润。`,
    answers: [['qOne', q1], ['qTwo', q2], ['pOne', p1], ['pTwo', p2], ['profit', tr - tc]],
    facts: [['两市场的边际收益', `$${a1}-${term(2 * b1, 'Q_1')}$，$${a2}-${term(2 * b2, 'Q_2')}$`], ['共同边际成本', String(c)], ['两市场收入', `${p1 * q1}，${p2 * q2}`]],
    steps: [`分别对两个市场的销售收入求导，再令各自的边际收益等于共同边际成本 ${c}。`,
      `解出 $Q_1=${q1},\\ Q_2=${q2}$。代回各自的反需求函数得 $P_1=${p1},\\ P_2=${p2}$。`,
      `两个市场的收入合计 ${tr}，总成本 ${tc}，利润为 ${tr - tc} 元。`],
  })
}

export function variantCournot(seed: number) {
  const family = 'econ_cournot', rng = createRng(family + seed)
  const b = rng.int(1, 5), q1 = rng.int(2, 10), q2 = rng.int(2, 10)
  const a = rng.int(2, 10) + b * (q1 + q2 + Math.max(q1, q2))
  const c1 = a - b * (2 * q1 + q2), c2 = a - b * (q1 + 2 * q2), p = a - b * (q1 + q2)
  return econVariant(family, seed, { a, b, c1, c2 }, {
    stem: `在古诺双寡头市场，两厂商同时选择产量。反需求为 $P=${a}-${b}(Q_1+Q_2)$，成本为 $C_1=${term(c1, 'Q_1')}$、$C_2=${term(c2, 'Q_2')}$。求均衡产量 Q1、Q2，市场价格和两厂商各自的利润。`,
    answers: [['qOne', q1], ['qTwo', q2], ['price', p], ['profitOne', (p - c1) * q1], ['profitTwo', (p - c2) * q2]],
    facts: [['厂商一的一阶条件', `$2Q_1+Q_2=${(a - c1) / b}$`], ['厂商二的一阶条件', `$Q_1+2Q_2=${(a - c2) / b}$`], ['市场总产量', String(q1 + q2)]],
    steps: [`把另一家产量看作给定，对各自利润求本厂产量的一阶导数。得到 $2Q_1+Q_2=${(a - c1) / b}$ 和 $Q_1+2Q_2=${(a - c2) / b}$。`,
      `联立反应方程得 $Q_1=${q1},\\ Q_2=${q2}$。把总产量 ${q1 + q2} 代回反需求，价格为 ${p}。`,
      `用每单位价格减本厂单位成本，再乘本厂产量，两厂商利润分别为 ${(p - c1) * q1}、${(p - c2) * q2}。`],
  })
}
