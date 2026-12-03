import { createRng } from '../math/random.ts'
import { econVariant, ratio, term } from './variant.ts'

const power = (symbol: string, exponent: number) => term(1, symbol, exponent)

export function variantMrs(seed: number) {
  const family = 'econ_mrs', rng = createRng(family + seed)
  const form = rng.pick(['product', 'root', 'cobb', 'log'] as const)
  const a = form === 'product' || form === 'root' ? 1 : rng.int(2, 4), b = form === 'cobb' ? rng.int(1, 3) : 1
  const x = rng.int(2, 9) + (form === 'log' ? a : 0)
  let y = rng.int(2, 9)
  if (a * y === b * x) y++
  const log = form === 'log', root = form === 'root'
  const utility = root ? '\\sqrt{xy}' : log ? `${a}\\ln x+y` : power('x', a) + power('y', b)
  const mux = root ? `\\sqrt{${y}/${x}}/2` : log ? ratio(a, x) : String(a * x ** (a - 1) * y ** b)
  const muy = root ? `\\sqrt{${x}/${y}}/2` : log ? '1' : String(b * x ** a * y ** (b - 1))
  const mrs = root ? ratio(y, x) : log ? ratio(a, x) : ratio(a * y, b * x)
  return econVariant(family, seed, { form, a, b, x, y }, {
    stem: `消费者的效用函数为 $U=${utility}$。在 $(x,y)=(${x},${y})$ 处求边际替代率 $MRS_{xy}$，即保持效用时，每增加一单位 x 愿意放弃的 y 数量，按正值填。`,
    answers: [['mrs', mrs]],
    facts: [['边际替代率函数', log ? `$MRS_{xy}=${a}/x$` : `$MRS_{xy}=${term(a, 'y')}/(${term(b, 'x')})$`],
      ['x 的边际效用', '$' + mux + '$'], ['y 的边际效用', '$' + muy + '$'], ['无差异曲线在该点的斜率', '-' + mrs]],
    steps: [`分别求两种商品的边际效用并代入该点，$MU_x=${mux},\\ MU_y=${muy}$。`,
      `保持效用时 $MU_x\\,dx+MU_y\\,dy=0$，所以斜率为 $dy/dx=-MU_x/MU_y$。`,
      `题目问放弃的 y 数量，取 $MRS_{xy}=-dy/dx=MU_x/MU_y=${mrs}$。`],
  })
}

function preferences(seed: number, family: string) {
  const rng = createRng(family + seed)
  const [a, b] = family === 'econ_cobb_demand' ? [rng.int(1, 8), rng.int(1, 8)] :
    rng.pick([[1, 1], [1, 2], [2, 1], [1, 3], [3, 1], [2, 3], [3, 2]] as const)
  const factor = rng.int(1, 6)
  const utility = term(factor, power('x', a)) + power('y', b)
  const xShare = ratio(a, a + b), yShare = ratio(b, a + b)
  return { rng, a, b, factor, utility, xShare, yShare }
}

export function variantCobbDemand(seed: number) {
  const family = 'econ_cobb_demand', { a, b, factor, utility, xShare, yShare } = preferences(seed, family)
  const demand = (share: string, price: string) => {
    const [n, d] = share.split('/')
    return (n === '1' ? '' : n) + 'M/(' + d + price + ')'
  }
  return econVariant(family, seed, { a, b, factor }, {
    stem: `消费者的柯布－道格拉斯效用为 $U=${utility}$。设收入 M、价格 $P_x,P_y$ 均为正，分别写出 x 和 y 的需求函数，用 M、Px、Py 表示。`,
    answers: [['demandX', demand(xShare, 'Px')], ['demandY', demand(yShare, 'Py')]],
    facts: [['切点的边际效用之比', `$${a}y/(${b}x)$`], ['x 的支出份额', xShare], ['y 的支出份额', yShare]],
    steps: [`内点满足 $MU_x/MU_y=P_x/P_y$，整理得 $${b}P_x x=${a}P_y y$。`,
      `两项支出合计 M，因此 x 的支出为 $(${xShare})M$，y 的支出为 $(${yShare})M$。`,
      `各自除以单价，得到 $x=(${xShare})M/P_x$，$y=(${yShare})M/P_y$。`],
  })
}

export function variantCobbBundle(seed: number) {
  const family = 'econ_cobb_bundle', { rng, a, b, factor, utility, xShare, yShare } = preferences(seed, family)
  const baseX = rng.int(1, 3), baseY = rng.int(1, 3), unit = rng.int(1, 4)
  const x = a * baseX, y = b * baseY, px = baseY * unit, py = baseX * unit
  const m = px * x + py * y
  const u = factor * x ** a * y ** b
  return econVariant(family, seed, { a, b, factor, px, py, m }, {
    stem: `消费者的柯布－道格拉斯效用为 $U=${utility}$，两种商品的价格分别为 ${px}、${py} 元，收入 ${m} 元。求效用最大化时 x、y 的最优购买量和总效用。`,
    answers: [['x', x], ['y', y], ['utility', u]],
    facts: [['两种商品的支出份额', `${xShare}，${yShare}`], ['两项支出', `${x * px} 元，${y * py} 元`], ['最优组合', `(${x}, ${y})`]],
    steps: [`令 $MU_x/MU_y=P_x/P_y$，得到两项支出之比为 ${a} 比 ${b}。`,
      `把收入 ${m} 元按这个比例分配给 x 和 y，再分别除以单价，得到 $x=${x},\\ y=${y}$。`,
      `代回原效用函数，$U=${factor}\\times ${x}^{${a}}\\times ${y}^{${b}}=${u}$。`],
  })
}

export function variantComplements(seed: number) {
  const family = 'econ_complements', rng = createRng(family + seed)
  const a = rng.int(1, 5), b = rng.int(1, 5), px = rng.int(1, 8), py = rng.int(1, 8), u = rng.int(2, 12)
  const cost = a * px + b * py, m = u * cost
  return econVariant(family, seed, { a, b, px, py, m }, {
    stem: `两种商品完全互补，$U=\\min\\{x/${a},y/${b}\\}$。x、y 的价格分别为 ${px}、${py} 元，收入 ${m} 元。求最优购买量 x、y 和总效用。`,
    answers: [['x', a * u], ['y', b * u], ['utility', u]],
    facts: [['成套用量', `${a} 单位 x 配 ${b} 单位 y`], ['一套的支出', `${cost} 元`], ['可买套数', String(u)]],
    steps: [`拐点处 $x/${a}=y/${b}$。多买单独一种商品不会增加效用。`,
      `每套花费 $${a}\\times ${px}+${b}\\times ${py}=${cost}$ 元，收入可以买 ${u} 套。`,
      `因此买 ${a * u} 单位 x 和 ${b * u} 单位 y，总效用为 ${u}。`],
  })
}

export function variantSubstitutes(seed: number) {
  const family = 'econ_substitutes', rng = createRng(family + seed)
  const px = rng.int(1, 8), py = rng.int(1, 8), rate = rng.int(2, 6), offset = rng.pick([-1, 0, 1])
  const a = px * rate, b = py * (rate + offset), m = px * py * rng.int(2, 8)
  const chooseX = offset <= 0, x = chooseX ? m / px : 0, y = chooseX ? 0 : m / py
  const u = a * x + b * y
  return econVariant(family, seed, { a, b, px, py, m }, {
    stem: `两种商品完全替代，$U=${term(a, 'x')}+${term(b, 'y')}$。x、y 的单价分别为 ${px}、${py} 元，收入 ${m} 元。求最优购买量 x、y 和总效用。若有多组最优解，填写 x 最多的一组。`,
    answers: [['x', x], ['y', y], ['utility', u]],
    facts: [['每元买 x 的效用', String(rate)], ['每元买 y 的效用', String(rate + offset)], ['所选组合', `(${x}, ${y})`]],
    steps: [`分别用边际效用除以价格，每元买 x 得 ${rate}，每元买 y 得 ${rate + offset}。`,
      offset === 0 ? '两者相等，预算线上每个组合都最优。题目指定 x 最多的一组，把收入全用于 x。' :
        `把收入全用于每元效用较高的 ${chooseX ? 'x' : 'y'}。`,
      `所得组合为 $(${x},${y})$，总效用为 $${a}\\times ${x}+${b}\\times ${y}=${u}$。`],
  })
}

export function variantPriceEffects(seed: number) {
  const family = 'econ_price_effects', rng = createRng(family + seed)
  const base = rng.int(1, 4), py = rng.int(1, 6), k = rng.int(2, 4)
  const [oldRoot, newRoot] = rng.chance(0.5) ? [1, k] : [k, 1]
  const p0 = base * oldRoot ** 2, p1 = base * newRoot ** 2, m = 2 * base * k ** 2 * py * rng.int(1, 4)
  const x0 = m / (2 * p0), y0 = m / (2 * py), x1 = m / (2 * p1)
  const xc = x0 * oldRoot / newRoot, yc = xc * p1 / py, u0 = x0 * y0
  return econVariant(family, seed, { p0, p1, py, m }, {
    stem: `某消费者 $U=xy$，收入 ${m} 元，y 的价格为 ${py} 元。x 的价格由 ${p0} 元变为 ${p1} 元。按希克斯补偿（采用新价格，保持原有效用），依次求 x 需求量变化的总效应、替代效应和收入效应。增加写正，减少写负。`,
    answers: [['total', x1 - x0], ['substitution', xc - x0], ['income', x1 - xc]],
    facts: [['原最优组合与效用', `(${x0}, ${y0})，效用 ${u0}`], ['补偿组合与支出', `(${xc}, ${yc})，${p1 * xc + py * yc} 元`], ['新购买量', String(x1)]],
    steps: [`两种商品的支出各占一半，原来 $x=${x0},\\ y=${y0}$，原有效用为 ${u0}。`,
      `补偿点同时满足 $xy=${u0}$ 和 $y/x=${p1}/${py}$，解得 $x^c=${xc},\\ y^c=${yc}$。`,
      `新价格下按原收入购买 $x^1=${m}/(2\\times ${p1})=${x1}$。`,
      `总效应是 ${x1}−${x0}=${x1 - x0}，替代效应是 ${xc}−${x0}=${xc - x0}，收入效应是 ${x1}−${xc}=${x1 - xc}。`],
  })
}
