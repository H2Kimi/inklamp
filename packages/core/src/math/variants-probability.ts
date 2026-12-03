import { type Q, ONE, ZERO, factorial, q, qAdd, qDiv, qEq, qMul, qPow, qSub, qToLatex, qs } from './rational.ts'
import { createRng } from './random.ts'
import { variantWithSteps } from './variants.ts'

/** C(n,k)，本模块的抽取次数与样本数均为小整数。 */
function choose(n: number, k: number): Q {
  let value = 1n
  for (let i = 1; i <= k; i++) value = value * BigInt(n - i + 1) / BigInt(i)
  return q(value)
}

function probabilityAnswer(event: string, value: string, poisson = false) {
  const answerContent = `${poisson ? '泊松概率' : '概率'}：$P(${event})=${value}$`
  return { answer: { type: 'text' as const, value: answerContent }, answerContent }
}

export function variantClassicalProbability(seed: number) {
  const rng = createRng(`classical_probability:${seed}`)
  const red = rng.int(3, 6)
  const blue = rng.int(3, 6)
  const draws = rng.int(2, 4)
  const selectedRed = rng.int(1, Math.min(red, draws - 1))
  const selectedBlue = draws - selectedRed
  const total = choose(red + blue, draws)
  const favorable = qMul(choose(red, selectedRed), choose(blue, selectedBlue))
  const value = qDiv(favorable, total)
  const ways = `\\binom{${red}}{${selectedRed}}\\binom{${blue}}{${selectedBlue}}`
  const sample = `\\binom{${red + blue}}{${draws}}`
  return variantWithSteps('classical_probability', seed, { red, blue, draws, selectedRed }, {
    stem: `袋中装有 $${red}$ 个红球和 $${blue}$ 个蓝球，各球除颜色外无区别。从中不放回地任取 $${draws}$ 个球。应用古典概型，求恰好取到 $${selectedRed}$ 个红球的概率．`,
    ...probabilityAnswer('A', qToLatex(value)),
    facts: [
      { name: '等可能的取法总数', value: `${sample}=${qs(total)}` },
      { name: '满足条件的取法数', value: `${ways}=${qs(favorable)}` },
    ],
    steps: [
      `每组 $${draws}$ 个球被取到的机会相同，共有 $${sample}=${qs(total)}$ 种取法。`,
      `设 $A$ 为恰好取到 $${selectedRed}$ 个红球。分别选红球和蓝球，共有 $${ways}=${qs(favorable)}$ 种符合条件的取法。`,
      `所求概率为 $P(A)=\\dfrac{${qs(favorable)}}{${qs(total)}}=${qToLatex(value)}$。`,
    ],
  })
}

export function variantConditionalProbability(seed: number) {
  const rng = createRng(`conditional_probability:${seed}`)
  const both = rng.int(2, 7)
  const onlyA = rng.int(2, 8)
  const onlyB = onlyA + rng.int(1, 4)
  const total = both + onlyA + onlyB + rng.int(3, 9)
  const a = both + onlyA
  const b = both + onlyB
  const pB = qDiv(q(b), q(total))
  const pBoth = qDiv(q(both), q(total))
  const value = qDiv(pBoth, pB)
  return variantWithSteps('conditional_probability', seed, { total, a, b, both }, {
    stem: `某班共有 $${total}$ 名学生，参加甲活动的有 $${a}$ 人，参加乙活动的有 $${b}$ 人，同时参加两项活动的有 $${both}$ 人。随机抽取一人，记 $A$、$B$ 分别为该生参加甲、乙活动。求条件概率 $P(A\\mid B)$．`,
    ...probabilityAnswer('A\\mid B', qToLatex(value)),
    facts: [
      { name: '条件事件概率', value: `P(B)=${qToLatex(pB)}` },
      { name: '交事件概率', value: `P(A\\cap B)=${qToLatex(pBoth)}` },
    ],
    steps: [
      `以全班为样本空间，得 $P(B)=${qToLatex(pB)}$，$P(A\\cap B)=${qToLatex(pBoth)}$。`,
      `由条件概率定义，$P(A\\mid B)=\\dfrac{P(A\\cap B)}{P(B)}=\\dfrac{${both}}{${b}}=${qToLatex(value)}$。`,
    ],
  })
}

function mixture(seed: number, family: 'total_probability' | 'bayes') {
  const rng = createRng(`${family}:${seed}`)
  const first = q(rng.pick(['1/3', '2/5', '1/2', '3/5', '2/3', '3/4']))
  const shares = [first, qSub(ONE, first)]
  // 次品率按工厂里常见的几个百分点出（1%–8%），不出 1/2、1/5 这种不合常理的
  const percents = rng.shuffle([1, 2, 3, 4, 5, 6, 8]).slice(0, 2)
  const defectRates = percents.map((n) => qDiv(q(n), q(100)))
  const byLine = shares.map((share, i) => qMul(share, defectRates[i]))
  const total = qAdd(byLine[0], byLine[1])
  const posterior = family === 'bayes'
  const target = rng.int(0, 1)
  const index = target + 1
  const event = posterior ? `A_{${index}}\\mid B` : 'B'
  const value = posterior ? qDiv(byLine[target], total) : total
  const sum = byLine.map(qToLatex).join('+')
  const facts = [
    ...byLine.map((p, i) => ({ name: `第 ${i + 1} 条生产线的次品占比`, value: `P(A_{${i + 1}}\\cap B)=${qToLatex(p)}` })),
    { name: '次品的总概率', value: `P(B)=${qToLatex(total)}` },
  ]
  const steps = [
    `对两条生产线分别计算 $P(A_i\\cap B)=P(A_i)P(B\\mid A_i)$，所得结果依次为 ${byLine.map((p) => `$${qToLatex(p)}$`).join('、')}。`,
    `由全概率公式，$P(B)=P(A_1\\cap B)+P(A_2\\cap B)=${sum}=${qToLatex(total)}$。`,
  ]
  if (posterior) {
    facts.push({ name: '所求的后验概率', value: `P(${event})=${qToLatex(value)}` })
    steps.push(`由贝叶斯公式，$P(${event})=\\dfrac{P(A_{${index}}\\cap B)}{P(B)}=${qToLatex(value)}$。`)
  }
  const description = `某厂两条生产线生产同一种零件。第一、第二条生产线的产量分别占总产量的 $${shares.map(qToLatex).join('$、$')}$，次品率分别为 $${percents.map((n) => `${n}\\%`).join('$、$')}$。从全部零件中随机抽取一件，记 $A_i$ 为零件由第 $i$ 条生产线生产，$B$ 为该零件是次品。`
  const question = posterior
    ? `已知抽到次品，试用贝叶斯公式求 $P(${event})$．`
    : '试用全概率公式求抽到次品的概率 $P(B)$．'
  return {
    params: { shares: shares.map(qs), defectRates: defectRates.map(qs), target: posterior ? target : null },
    exercise: { stem: description + question, ...probabilityAnswer(event, qToLatex(value)), facts, steps },
  }
}

export function variantTotalProbability(seed: number) {
  const { params, exercise } = mixture(seed, 'total_probability')
  return variantWithSteps('total_probability', seed, params, exercise)
}

export function variantBayes(seed: number) {
  const { params, exercise } = mixture(seed, 'bayes')
  return variantWithSteps('bayes', seed, params, exercise)
}

export function variantDiscreteDistribution(seed: number) {
  const rng = createRng(`discrete_distribution:${seed}`)
  const values = [rng.int(-3, -1), rng.int(0, 1), rng.int(2, 4)]
  const weights = rng.shuffle([1, 2, 3, 4, 5]).slice(0, 3)
  const sum = weights.reduce((a, b) => a + b, 0)
  const probabilities = weights.map((w) => qDiv(q(w), q(sum)))
  const moment = (power: number): Q => values.reduce((acc, x, i) => qAdd(acc, qMul(qPow(q(x), power), probabilities[i])), ZERO)
  const mean = moment(1)
  const second = moment(2)
  const variance = qSub(second, qPow(mean, 2))
  const entries = values.map((x, i) => `$P(X=${x})=${qToLatex(probabilities[i])}$`).join('，')
  const answerContent = `分布列：${entries}；$E(X)=${qToLatex(mean)}$；$D(X)=${qToLatex(variance)}$。`
  return variantWithSteps('discrete_distribution', seed, { values, weights }, {
    stem: `设离散型随机变量 $X$ 只取 $${values.join(',')}$，取各值的概率依次成 $${weights.join(':')}$ 之比。求 $X$ 的分布列、数学期望 $E(X)$ 和方差 $D(X)$．`,
    answer: { type: 'text', value: answerContent },
    answerContent,
    facts: [
      { name: '权重之和', value: String(sum) },
      { name: '二阶原点矩', value: `E(X^2)=${qToLatex(second)}` },
      { name: '数学期望', value: `E(X)=${qToLatex(mean)}` },
      { name: '方差', value: `D(X)=${qToLatex(variance)}` },
    ],
    steps: [
      `三项概率之和为 $1$，将各权重除以 $${sum}$，得到分布列：${entries}。`,
      `按 $\\sum_i x_iP(X=x_i)$ 与 $\\sum_i x_i^2P(X=x_i)$ 分别计算，得 $E(X)=${qToLatex(mean)}$、$E(X^2)=${qToLatex(second)}$。`,
      `代入 $D(X)=E(X^2)-[E(X)]^2$，得 $D(X)=${qToLatex(variance)}$。`,
    ],
  })
}

export function variantBinomialDistribution(seed: number) {
  const rng = createRng(`binomial_distribution:${seed}`)
  const n = rng.int(3, 5)
  const k = rng.int(1, n - 1)
  const p = q(rng.pick(n === 5 ? ['1/2', '1/3', '2/3'] : ['1/2', '1/3', '2/3', '1/4', '3/4']))
  const complement = qSub(ONE, p)
  const count = choose(n, k)
  const value = qMul(count, qMul(qPow(p, k), qPow(complement, n - k)))
  const formula = `\\binom{${n}}{${k}}\\left(${qToLatex(p)}\\right)^{${k}}\\left(${qToLatex(complement)}\\right)^{${n - k}}`
  return variantWithSteps('binomial_distribution', seed, { n, k, p: qs(p) }, {
    stem: `设随机变量 $X$ 服从二项分布 $B\\left(${n},${qToLatex(p)}\\right)$，求 $P(X=${k})$．`,
    ...probabilityAnswer(`X=${k}`, qToLatex(value)),
    facts: [
      { name: '恰有指定次数成功的位置选法', value: `\\binom{${n}}{${k}}=${qs(count)}` },
      { name: '单次试验失败的概率', value: `1-p=${qToLatex(complement)}` },
      { name: '所求概率', value: `P(X=${k})=${formula}=${qToLatex(value)}` },
    ],
    steps: [
      `从 $${n}$ 次试验中选出成功的 $${k}$ 次，有 $\\binom{${n}}{${k}}=${qs(count)}$ 种选法。`,
      `每种选法的概率等于 $p^{${k}}(1-p)^{${n - k}}$。代入二项分布的概率公式，得 $P(X=${k})=${formula}=${qToLatex(value)}$。`,
    ],
  })
}

export function variantPoissonDistribution(seed: number) {
  const rng = createRng(`poisson_distribution:${seed}`)
  const lambda = rng.int(1, 5)
  const k = rng.int(0, 4)
  const power = qPow(q(lambda), k)
  const divisor = factorial(k)
  const coefficient = qDiv(power, divisor)
  const result = `${qEq(coefficient, ONE) ? '' : qToLatex(coefficient)}e^{-${lambda}}`
  return variantWithSteps('poisson_distribution', seed, { lambda, k }, {
    stem: `设随机变量 $X$ 服从参数为 $\\lambda=${lambda}$ 的泊松分布，求 $P(X=${k})$（结果保留 $e$）．`,
    ...probabilityAnswer(`X=${k}`, result, true),
    facts: [
      { name: '系数的分子', value: `${lambda}^{${k}}=${qs(power)}` },
      { name: '系数的分母', value: `${k}!=${qs(divisor)}` },
      { name: '所求概率', value: `P(X=${k})=${result}` },
    ],
    steps: [
      `由泊松分布的概率公式 $P(X=k)=e^{-\\lambda}\\lambda^k/k!$，代入 $\\lambda=${lambda}$ 和 $k=${k}$。`,
      `计算 $${lambda}^{${k}}=${qs(power)}$、$${k}!=${qs(divisor)}$，得 $P(X=${k})=${result}$。`,
    ],
  })
}
