import { coefficientTerm as term, withConstant } from './calculus-expression.ts'
import { createRng } from './random.ts'
import { q, qToLatex } from './rational.ts'
import { variantWithSteps } from './variants.ts'
import { calculus2Answer } from './verify-calculus2.ts'

const sum = (body: string, start = 1) => `\\sum_{n=${start}}^{\\infty}${body}`
const exponent = (base: string, power: string) => power === '1' ? base : `${base}^{${power}}`

export function variantPositiveSeries(seed: number) {
  const rng = createRng('positive_series:' + seed)
  const method = rng.pick(['geometric', 'p_series', 'comparison', 'ratio'] as const)
  const converges = rng.chance(0.5)
  const a = rng.int(2, 5)
  const b = rng.int(1, 4)
  const small = rng.int(1, 3)
  const large = small + rng.int(1, 2)
  const ratio = qToLatex(q(converges ? `${small}/${large}` : `${large}/${small}`))
  let body: string
  let key: string
  let criterion: string
  let reasoning: string
  switch (method) {
    case 'geometric':
      body = `${a}\\left(${ratio}\\right)^n`
      key = `r=${ratio}`
      criterion = '0<r<1'
      reasoning = `相邻两项的比恒为 $${ratio}$。${converges ? '公比在零和一之间，可以用等比求和公式得到有限的和。' : '公比大于一，通项不能趋于零。'}`
      break
    case 'p_series': {
      const p = converges ? rng.pick(['2', '3', '\\frac{3}{2}']) : rng.pick(['1', '\\frac{1}{2}', '\\frac{2}{3}'])
      body = `\\frac{${a}}{${exponent('n', p)}}`
      key = `p=${p}`
      criterion = 'p>1'
      reasoning = `提出系数 $${a}$，剩余的是 $p$ 级数。其指数 $${p}$ ${converges ? '大于' : '小于或等于'} $1$。`
      break
    }
    case 'comparison': {
      const power = converges ? 'n^2' : 'n'
      body = `\\frac{${a}}{${power}+${b}}`
      key = `b_n=1/${power}`
      criterion = `\\lim_{n\\to\\infty}a_n/b_n=${a}`
      reasoning = `与 $b_n=1/${power}$ 比较，两项之比趋于正常数 $${a}$，两个级数同敛散。`
      break
    }
    case 'ratio': {
      const k = rng.int(1, 3)
      body = `${a}${exponent('n', String(k))}\\left(${ratio}\\right)^n`
      key = `\\frac{a_{n+1}}{a_n}=${ratio}\\left(1+\\frac{1}{n}\\right)^{${k}}`
      criterion = `\\lim_{n\\to\\infty}\\frac{a_{n+1}}{a_n}=${ratio}`
      reasoning = `相邻两项相除，得到 $${key}$。其极限 $${ratio}$ ${converges ? '小于' : '大于'} $1$，可用比值判别法。`
      break
    }
  }
  const conclusion = converges ? '收敛' : '发散'
  return variantWithSteps('positive_series', seed, { method, body }, {
    stem: `判定正项级数 $${sum(body)}$ 的敛散性。填“收敛”或“发散”。`,
    ...calculus2Answer('正项级数', conclusion),
    facts: [{ name: '通项', value: 'a_n=' + body }, { name: '判别所用的量', value: key }, { name: '判别依据', value: criterion }],
    steps: [reasoning, `由此判定原级数${conclusion}。`],
  })
}

export function variantAlternatingSeries(seed: number) {
  const rng = createRng('alternating_series:' + seed)
  const conclusion = rng.pick(['绝对收敛', '条件收敛', '发散'] as const)
  const a = rng.int(1, 5)
  const shift = rng.int(1, 4)
  const p = conclusion === '绝对收敛' ? rng.pick(['2', '3']) : rng.pick(['1', '\\frac{1}{2}'])
  const n = withConstant('n', shift)
  const magnitude = conclusion === '发散' ? `\\frac{${term(a, 'n')}}{${n}}` : `\\frac{${a}}{${exponent(`(${n})`, p)}}`
  const tends = conclusion === '发散' ? String(a) : '0'
  const test = conclusion === '发散' ? '通项的绝对值趋于非零数，因此原级数发散。'
    : `去掉交错符号后，与 $1/n^{${p}}$ 作极限比较，比值趋于 $${a}$。绝对值级数${conclusion === '绝对收敛' ? '收敛' : '发散'}，因此原级数${conclusion}。`
  return variantWithSteps('alternating_series', seed, { magnitude }, {
    stem: `判定交错级数 $${sum('(-1)^{n-1}' + magnitude)}$ 是绝对收敛、条件收敛还是发散。`,
    ...calculus2Answer('交错级数', conclusion),
    facts: [{ name: '通项的绝对值', value: `b_n=${magnitude}` }, { name: '绝对值的极限', value: `\\lim_{n\\to\\infty}b_n=${tends}` }],
    steps: [conclusion === '发散' ? `分子分母同除以 $n$，得 $b_n\\to ${tends}$。`
      : '通项的绝对值单调下降到零，由莱布尼茨判别法，交错级数收敛。', test],
  })
}

function centeredRatio(center: number, radius: number) {
  const numerator = withConstant('x', -center)
  return radius === 1 ? numerator : `\\frac{${numerator}}{${radius}}`
}

export function variantPowerSeriesInterval(seed: number) {
  const rng = createRng('power_series_interval:' + seed)
  const kind = rng.pick(['finite', 'finite', 'finite', 'finite', 'entire', 'singleton'] as const)
  const center = rng.int(-3, 3)
  const a = rng.int(1, 4)
  const radius = rng.int(1, 4)
  const p = rng.int(0, 2)
  const sign = rng.pick([1, -1])
  const shifted = withConstant('x', -center)
  let body: string
  let result: string
  let limit: string
  let domain: string
  let checks: string
  if (kind === 'finite') {
    const base = exponent(`\\left(${centeredRatio(center, radius)}\\right)`, 'n')
    const numerator = term(a, (sign === -1 ? '(-1)^n' : '') + base)
    body = p === 0 ? numerator : `\\frac{${numerator}}{${exponent('n', String(p))}}`
    result = String(radius)
    limit = `\\frac{|${shifted}|}{${radius}}`
    const leftClosed = p === 2 || (p === 1 && sign === 1)
    const rightClosed = p === 2 || (p === 1 && sign === -1)
    domain = `${leftClosed ? '[' : '('}${center - radius},${center + radius}${rightClosed ? ']' : ')'}`
    const endpoint = (alternates: boolean) => {
      if (p === 0) return '通项不趋于零'
      if (p === 2) return '绝对值级数收敛'
      return alternates ? '交错调和级数收敛' : '调和级数发散'
    }
    checks = `左端 $x=${center - radius}$ 时${endpoint(sign === 1)}，右端 $x=${center + radius}$ 时${endpoint(sign === -1)}。`
  } else {
    const power = exponent(`(${shifted})`, 'n')
    const entire = kind === 'entire'
    body = entire ? `\\frac{${term(a, power)}}{n!}` : term(a, 'n!' + power)
    result = entire ? '+\\infty' : '0'
    limit = entire ? '0' : '+\\infty'
    domain = entire ? '(-\\infty,+\\infty)' : `\\{${center}\\}`
    checks = entire ? '对每个实数，比值都趋于零，因此处处收敛。' : `在 $x=${center}$ 处每一项都是零，其余各点发散。`
  }
  return variantWithSteps('power_series_interval', seed, { kind, center, body }, {
    stem: `求幂级数 $${sum(body)}$ 的收敛半径和收敛域。先填半径，再填区间，如“$R=5$，$[0,10)$”。`,
    ...calculus2Answer('幂级数收敛域', `$R=${result}$，$x\\in${domain}$`),
    facts: [{ name: '收敛中心', value: `x_0=${center}` },
      { name: '中心以外的绝对比值极限', value: `\\lim_{n\\to\\infty}\\left|a_{n+1}/a_n\\right|=${limit}` },
      { name: '收敛域', value: `x\\in${domain}` }],
    steps: [`在 $x\\ne ${center}$ 处，相邻两项的绝对比值趋于 $${limit}$。由比值判别法得收敛半径 $R=${result}$。`, checks],
  })
}

export function variantPowerSeriesSum(seed: number) {
  const rng = createRng('power_series_sum:' + seed)
  const method = rng.pick(['geometric', 'differentiate', 'integrate'] as const)
  const center = rng.int(-2, 2)
  const radius = rng.int(1, 4)
  const a = rng.int(1, 4)
  const t = centeredRatio(center, radius)
  const base = `\\left(${t}\\right)`
  const denom = `1-(${t})`
  let series: string
  let formula: string
  let operation: string
  if (method === 'geometric') {
    series = sum(term(a, base + '^n'), 0)
    formula = `\\frac{${a}}{${denom}}`
    operation = '从常数项开始，直接用等比级数的求和公式。'
  } else if (method === 'differentiate') {
    series = sum(term(a, 'n' + base + '^{n-1}'))
    formula = `\\frac{${a}}{(${denom})^2}`
    operation = '在收敛区间内对等比级数逐项求导，得到 $\\sum_{n=1}^{\\infty}nt^{n-1}=1/(1-t)^2$。'
  } else {
    series = sum(`\\frac{${term(a, base + '^n')}}{n}`)
    formula = term(-a, `\\ln(${denom})`)
    operation = '把等比级数从 $0$ 到 $t$ 逐项积分，得到 $\\sum_{n=1}^{\\infty}t^n/n=-\\ln(1-t)$。'
  }
  const bounds = `${center - radius}<x<${center + radius}`
  return variantWithSteps('power_series_sum', seed, { method, center, radius, a }, {
    stem: `在 $${bounds}$ 内求幂级数 $${series}$ 的和函数 $S(x)$，用 $x$ 表示。`,
    ...calculus2Answer('幂级数和函数', `$S(x)=${formula}$`, `$${bounds}$`),
    facts: [{ name: '换元', value: `t=${t},\\quad |t|<1` },
      { name: '等比级数的和', value: '\\sum_{n=0}^{\\infty}t^n=1/(1-t)' }],
    steps: [operation, `再乘以系数 $${a}$，代回 $t=${t}$，得到 $S(x)=${formula}$。`],
  })
}
