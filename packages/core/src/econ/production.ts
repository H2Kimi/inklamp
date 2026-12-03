import { createRng } from '../math/random.ts'
import { econVariant, proportional, ratio, term } from './variant.ts'

export function variantShortRunProduct(seed: number) {
  const family = 'econ_short_run_product', rng = createRng(family + seed)
  const h = rng.int(1, 6), c = rng.int(1, 4), b = 6 * c * h, l = rng.int(1, 4 * h)
  const low = 3 * h, high = 4 * h
  const ap = b * l - c * l ** 2, mp = 2 * b * l - 3 * c * l ** 2
  const apFormula = term(b, 'L') + '-' + term(c, 'L', 2), mpFormula = term(2 * b, 'L') + '-' + term(3 * c, 'L', 2)
  return econVariant(family, seed, { b, c, l }, {
    stem: `固定其他要素，短期总产量为 $TP=${term(b, 'L', 2)}-${term(c, 'L', 3)}$。先写劳动平均产量 AP(L) 和边际产量 MP(L)，再求 $L=${l}$ 时的 TP、AP、MP。最后填短期生产合理投入区间的两个分界投入量，下限取 AP 最大点。`,
    answers: [['apFormula', apFormula], ['mpFormula', mpFormula], ['tp', ap * l], ['ap', ap], ['mp', mp], ['low', low], ['high', high]],
    facts: [['平均产量函数', apFormula], ['边际产量函数', mpFormula], ['平均产量的最大值', String(b * low - c * low ** 2)], ['总产量的最大值', String(b * high ** 2 - c * high ** 3)]],
    steps: [`总产量除以 L 得 $AP=${apFormula}$，对 L 求导得 $MP=${mpFormula}$。`,
      `代入 $L=${l}$，得到 $TP=${ap * l},\\ AP=${ap},\\ MP=${mp}$。`,
      `令 $dAP/dL=${b}-${2 * c}L=0$，得到 $L=${low}$。此时 AP 最大，且 MP=AP。`,
      `令 MP=0，取正根 $L=${high}$，此时 TP 最大。第二阶段由 ${low} 延伸至 ${high}。`],
  })
}

export function variantReturns(seed: number) {
  const family = 'econ_returns', rng = createRng(family + seed)
  const a = rng.int(1, 6), b = rng.int(1, 6), f = rng.int(1, 8), den = 4
  const degree = ratio(a + b, den)
  const direction = (n: number) => n < den ? '递减' : n > den ? '递增' : '不变'
  const scale = direction(a + b), labor = direction(a), capital = direction(b)
  return econVariant(family, seed, { a, b, den, f }, {
    stem: `某厂商生产函数为 $Q=${term(f, 'L')}^{${ratio(a, den)}}K^{${ratio(b, den)}}$，两种投入均为正。求齐次次数，判断规模报酬，再分别判断固定另一要素时劳动、资本的边际报酬是递增、不变还是递减。`,
    answers: [['degree', degree], ['scale', scale], ['laborReturns', labor], ['capitalReturns', capital]],
    facts: [['同比例增加两种投入的产量倍数', `$t^{${degree}}$`], ['劳动边际产量中 L 的指数', ratio(a - den, den)], ['资本边际产量中 K 的指数', ratio(b - den, den)]],
    steps: [`两种要素都乘 t，产量就乘 $t^{${degree}}$。齐次次数为 ${degree}，与 1 比较可得规模报酬${scale}。`,
      `只变劳动时，边际产量与 $L^{${ratio(a - den, den)}}$ 成正比，故劳动边际报酬${labor}。`,
      `只变资本时，边际产量与 $K^{${ratio(b - den, den)}}$ 成正比，故资本边际报酬${capital}。`],
  })
}

function factorChoice(seed: number, family: 'econ_output_max' | 'econ_cost_min') {
  const rng = createRng(family + seed), fixed = rng.chance(0.5)
  const [a, b] = rng.pick([[1, 1], [1, 2], [2, 1]] as const), den = a + b
  const u = rng.int(1, fixed ? 5 : 2), v = rng.int(1, fixed ? 5 : 3), scale = rng.int(1, 3)
  const f = rng.int(1, 4), batches = rng.int(2, 8)
  const laborUnit = fixed ? u : u ** den, capitalUnit = fixed ? v : v ** den
  const l = laborUnit * batches, k = capitalUnit * batches
  const w = fixed ? rng.int(2, 8) : a * capitalUnit * scale, r = fixed ? rng.int(2, 8) : b * laborUnit * scale
  const q = f * batches * (fixed ? 1 : u ** a * v ** b), cost = w * l + r * k
  const line = proportional(capitalUnit, laborUnit, 'L'), max = family === 'econ_output_max'
  const production = fixed ? term(f, `\\min\\{L/${u},K/${v}\\}`) : term(f, `L^{${ratio(a, den)}}K^{${ratio(b, den)}}`)
  const condition = fixed ? `$L/${u}=K/${v}$` : `$MP_L/MP_K=${a}K/(${b}L)=${w}/${r}$`
  return econVariant(family, seed, { fixed, a, b, den, f, u, v, w, r, given: max ? cost : q }, {
    stem: `生产函数为 $Q=${production}$。劳动单价 $w=${w}$，资本单价 $r=${r}$。${max ? `既定成本为 ${cost} 元，求产量最大时` : `既定产量为 ${q}，求成本最小时`}的 L、K 和${max ? '最大产量' : '最小成本'}，最后写两种要素的扩展线 K(L)。`,
    answers: [['labor', l], ['capital', k], [max ? 'quantity' : 'cost', max ? q : cost], ['expansion', line]],
    facts: [['最优要素配合条件', condition], ['资本与劳动之比', ratio(capitalUnit, laborUnit)], ['最优点的两项支出', `${w * l}，${r * k}`]],
    steps: [fixed ? `在固定比例技术的拐点，两种要素都用足，满足${condition}。` : `等产量线与等成本线相切，满足${condition}。`,
      `整理得扩展线 $K=${line}$。`,
      max ? `把它代入 $${w}L+${r}K=${cost}$，解得 $L=${l},\\ K=${k}$。代回生产函数，最大产量为 ${q}。` :
        `把它代入 $${production}=${q}$，解得 $L=${l},\\ K=${k}$。计算 $wL+rK$，最小成本为 ${cost} 元。`],
  })
}
export const variantOutputMax = (seed: number) => factorChoice(seed, 'econ_output_max')
export const variantCostMin = (seed: number) => factorChoice(seed, 'econ_cost_min')

export function variantProductCost(seed: number) {
  const family = 'econ_product_cost', rng = createRng(family + seed)
  const a = rng.int(2, 8), w = rng.int(1, 4) * a, fixedCost = rng.int(2, 12) * rng.int(2, 8)
  const variable = proportional(w, a ** 2, 'Q^2'), average = proportional(w, a ** 2, 'Q')
  const tc = fixedCost + '+' + variable, ac = fixedCost + '/Q+' + average, mc = proportional(2 * w, a ** 2, 'Q')
  return econVariant(family, seed, { a, w, fixedCost }, {
    stem: `某厂商的短期生产函数为 $Q=${a}\\sqrt L$，劳动是唯一可变要素，单价为 ${w} 元，固定成本为 ${fixedCost} 元。由生产函数推算成本，依次写出 $Q>0$ 时的 TVC、TC、AC 和 MC，均用 Q 表示。`,
    answers: [['tvc', variable], ['tc', tc], ['ac', ac], ['mc', mc]],
    facts: [['实现 Q 所需劳动', `$L=Q^2/${a ** 2}$`], ['固定成本', String(fixedCost)], ['单位产量分摊的固定成本', `$${fixedCost}/Q$`]],
    steps: [`把生产函数反解得 $L=Q^2/${a ** 2}$。只有劳动支出随产量变化，故 $TVC=${variable}$。`,
      `加上固定成本得 $TC=${tc}$，再除以产量得 $AC=${ac}$。`,
      `对总成本求导，得边际成本 $MC=${mc}$。`],
  })
}

export function variantShortRunCost(seed: number) {
  const family = 'econ_short_run_cost', rng = createRng(family + seed)
  const a = rng.int(1, 4), h = rng.int(1, 5), k = h + rng.int(1, 5), b = 2 * a * h
  const d = 2 * a * h ** 2 + rng.int(2, 10), fixed = 2 * a * k ** 2 * (k - h)
  const tvc = `${term(a, 'Q', 3)}-${term(b, 'Q', 2)}+${term(d, 'Q')}`
  const avc = `${term(a, 'Q', 2)}-${term(b, 'Q')}+${d}`, ac = avc + '+' + fixed + '/Q'
  const mc = `${term(3 * a, 'Q', 2)}-${term(2 * b, 'Q')}+${d}`
  const stopPrice = d - a * h ** 2, acMin = 3 * a * k ** 2 - 2 * b * k + d
  return econVariant(family, seed, { a, b, d, fixed }, {
    stem: `厂商短期总成本为 $TC=${tvc}+${fixed}$。用 Q 写出 TVC、AVC、AC、MC。再依次填停止营业点的产量和价格，以及 AC 最低时的产量和平均成本。平均数均取 $Q>0$。`,
    answers: [['tvc', tvc], ['avc', avc], ['ac', ac], ['mc', mc], ['shutdownQ', h], ['shutdownP', stopPrice], ['minCostQ', k], ['minCost', acMin]],
    facts: [['固定成本', String(fixed)], ['平均可变成本的导数', `$${2 * a}Q-${b}$`], ['平均成本的导数', `$${2 * a}Q-${b}-${fixed}/Q^2$`], ['两处边际成本', `${stopPrice}，${acMin}`]],
    steps: [`零产量时的成本 ${fixed} 是固定成本，减去它得 $TVC=${tvc}$。`,
      `可变成本和总成本分别除以 Q，得 $AVC=${avc},\\ AC=${ac}$。总成本求导得 $MC=${mc}$。`,
      `令 $dAVC/dQ=0$ 得 $Q=${h}$，最低 AVC 为 ${stopPrice}，即停止营业价格。`,
      `令 $dAC/dQ=0$，即 $(${2 * a}Q-${b})Q^2=${fixed}$，正解为 ${k}。AC 的二阶导数为正，此处 $AC=MC=${acMin}$。`],
  })
}
