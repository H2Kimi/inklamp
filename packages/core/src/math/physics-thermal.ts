import { fmt, physicsVariant } from './physics-answer.ts'
import { createRng } from './random.ts'

const gasConstant = 8.31

export function variantIdealGas(seed: number) {
  const rng = createRng(`ideal_gas:${seed}`)
  const findTemperature = rng.chance(0.5)
  const moles = rng.pick([0.25, 0.5, 1, 1.5, 2])
  const volumeL = rng.pick([5, 8, 10, 12, 15, 20])
  const celsius = rng.pick([0, 12, 20, 25, 37, 50, 80])
  const kelvin = celsius + 273.15
  // kPa·L 与 J 数值相等，避免用题干中已经舍入的压强反求另一个温度。
  const idealPressure = moles * gasConstant * kelvin / volumeL
  const pressureKPa = findTemperature ? Number(idealPressure.toFixed(2)) : idealPressure
  const temperature = pressureKPa * volumeL / (moles * gasConstant)
  const condition = findTemperature ? `压强 ${pressureKPa} kPa` : `温度 ${celsius} °C`
  return physicsVariant('ideal_gas', seed, { findTemperature, moles, volumeL, pressureKPa, celsius: findTemperature ? temperature - 273.15 : celsius }, {
    stem: `容器中有 ${moles} mol 理想气体，体积 ${volumeL} L，${condition}。用理想气体状态方程计算，取 R = 8.31 J/(mol·K)，0 °C = 273.15 K。`,
    quantities: findTemperature ? [['热力学温度', 'T', temperature, 'K']] : [['压强', 'p', pressureKPa, 'kPa']],
    facts: [['体积', `${volumeL / 1000} m³`], findTemperature ? ['压强', `${fmt(pressureKPa * 1000)} Pa`] : ['热力学温度', `${kelvin} K`]],
    steps: [findTemperature ? '把千帕换成帕，把升换成立方米。' : '摄氏温度加 273.15 得到开尔文温度，把升换成立方米。',
      findTemperature ? '由 $pV=nRT$ 得 $T=pV/(nR)$。' : '由 $p=nRT/V$ 算出帕，再除以 1000 写成千帕。'],
  })
}

export function variantThermodynamicProcess(seed: number) {
  const rng = createRng(`thermodynamic_process:${seed}`)
  const process = rng.pick(['等温', '等压', '等体', '绝热'] as const)
  const moles = rng.pick([0.25, 0.5, 1, 1.5, 2])
  const initialK = rng.pick([280, 300, 320, 360])
  const initialL = rng.pick([4, 8, 12, 16])
  const increasing = rng.chance(0.5)
  const ratio = process === '绝热' ? (increasing ? 8 : 1 / 8) : (increasing ? 2 : 0.5)
  let finalL = initialL
  let finalK = initialK
  let work = 0
  let relation: string
  let condition: string
  switch (process) {
    case '等温':
      finalL = initialL * ratio
      work = moles * gasConstant * initialK * Math.log(ratio)
      condition = `体积从 ${initialL} L 变到 ${finalL} L`
      relation = '等温时内能不变。沿可逆路径积分 $p=nRT/V$，得到 $W=nRT\\ln(V_2/V_1)$。'
      break
    case '绝热':
      finalL = initialL * ratio
      finalK = initialK * ratio ** (-2 / 3)
      work = 1.5 * moles * gasConstant * (initialK - finalK)
      condition = `体积从 ${initialL} L 变到 ${finalL} L，比热比取 5/3`
      relation = '绝热时 Q = 0。由可逆绝热关系 $TV^{2/3}$ 为常数求末温，对外做功为内能减少量。'
      break
    case '等压':
    case '等体':
      finalK = initialK + (increasing ? 1 : -1) * 10 * rng.int(2, 8)
      condition = `末温为 ${finalK} K`
      if (process === '等压') {
        finalL = initialL * finalK / initialK
        work = moles * gasConstant * (finalK - initialK)
      }
      relation = process === '等压' ? '等压过程的功为 $p(V_2-V_1)=nR(T_2-T_1)$。'
        : '等体过程中，体积始终不变，气体对外做功为零。'
      break
  }
  const deltaU = 1.5 * moles * gasConstant * (finalK - initialK)
  const heat = process === '绝热' ? 0 : deltaU + work
  return physicsVariant('thermodynamic_process', seed, { process, moles, initialK, finalK, initialL, finalL }, {
    stem: `${moles} mol 单原子理想气体经历可逆${process}过程，初温 ${initialK} K，${condition}。取 R = 8.31 J/(mol·K)，只做体积功。按热力学第一定律，以气体对外做功、吸热为正。`,
    quantities: [['对外做功', 'W', work, 'J'], ['吸热量', 'Q', heat, 'J']],
    facts: [['末温', `${fmt(finalK)} K`], ['内能增量', `${fmt(deltaU)} J`]],
    steps: [relation, '单原子理想气体有 $\\Delta U=3nR(T_2-T_1)/2$，按 $Q=\\Delta U+W$ 核对热量的数值和符号。'],
  })
}

export function variantCarnotEfficiency(seed: number) {
  const rng = createRng(`carnot_efficiency:${seed}`)
  const cold = rng.pick([270, 280, 300, 320])
  const hot = cold + rng.pick([80, 120, 160, 200, 300])
  const heat = 100 * rng.int(3, 20)
  const efficiency = 1 - cold / hot
  return physicsVariant('carnot_efficiency', seed, { cold, hot, heat }, {
    stem: `一台卡诺热机在 ${fmt(hot - 273.15)} °C 的高温热源和 ${fmt(cold - 273.15)} °C 的低温热源之间循环，每循环从高温热源吸热 ${heat} J。取 0 °C = 273.15 K。`,
    quantities: [['热效率', 'η', efficiency * 100, '%'], ['每循环净功', 'W', efficiency * heat, 'J']],
    facts: [['高温热源的绝对温度', `${hot} K`], ['低温热源的绝对温度', `${cold} K`]],
    steps: ['两热源温度都先换成开尔文，用 $\\eta=1-T_c/T_h$ 求效率并换成百分数。',
      '用效率的小数值乘每循环吸收的热量，得到热机输出的净功。'],
  })
}
