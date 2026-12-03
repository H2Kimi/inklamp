import { fmt, physicsVariant } from './physics-answer.ts'
import { createRng } from './random.ts'

const epsilon = 8.85e-12

export function variantPointChargeField(seed: number) {
  const rng = createRng(`point_charge_field:${seed}`)
  const distanceCm = 5 * rng.int(2, 8)
  const leftNC = rng.int(3, 9) * rng.pick([-1, 1])
  const rightNC = rng.int(1, 2) * rng.pick([-1, 1])
  const distance = distanceCm / 100
  // k 取 9.0×10⁹，乘以纳库对应的 10⁻⁹ 后数值为 9。
  const leftField = 9 * leftNC / distance ** 2
  const rightField = -9 * rightNC / distance ** 2
  const potential = 9 * (leftNC + rightNC) / distance
  return physicsVariant('point_charge_field', seed, { distanceCm, leftNC, rightNC }, {
    stem: `真空中两个点电荷分别位于 x = −${distanceCm} cm 和 x = +${distanceCm} cm，左侧电量 ${leftNC} nC，右侧电量 ${rightNC} nC。取向右为正、无穷远处电势为零，静电力常量 k = 9.0×10⁹ N·m²/C²。用叠加原理计算原点的场强和电势。`,
    quantities: [['电场强度分量', 'Ex', leftField + rightField, 'N/C'], ['电势', 'V', potential, 'V']],
    facts: [['左侧电荷的场强分量', `${fmt(leftField)} N/C`], ['右侧电荷的场强分量', `${fmt(rightField)} N/C`]],
    steps: ['距离化为米、电量化为库仑。正电荷的电场向外，负电荷的电场向内，两个场强按方向相加。',
      '电势是标量，两个电荷分别贡献 $kq/r$，直接按电量的正负相加。'],
  })
}

export function variantGaussField(seed: number) {
  const rng = createRng(`gauss_field:${seed}`)
  const shape = rng.pick(['sphere', 'cylinder', 'plane'] as const)
  const radiusCm = 4 * rng.int(2, 6)
  const distanceCm = radiusCm * rng.pick([0.5, 0.75, 1.5, 2])
  const radius = radiusCm / 100
  const distance = distanceCm / 100
  const density = rng.int(2, 15)
  const inside = Math.min(radius, distance)
  let surface: number
  let charge: number
  let description: string
  let construction: string
  switch (shape) {
    case 'sphere':
      description = `半径 ${radiusCm} cm 的均匀带电实心绝缘球，体电荷密度为 ${density} μC/m³，考察距球心 ${distanceCm} cm 处`
      construction = '取以球心为中心、经过场点的球面，包围的电荷只算到带电球边界。'
      surface = 4 * Math.PI * distance ** 2
      charge = density * 1e-6 * (4 / 3) * Math.PI * inside ** 3
      break
    case 'cylinder':
      description = `半径 ${radiusCm} cm 的无限长均匀带电实心绝缘圆柱，体电荷密度为 ${density} μC/m³，考察距轴 ${distanceCm} cm 处`
      construction = '取长 1 m 的同轴圆柱面，只有侧面有通量，封入电荷按高斯面内实际带电的截面积计算。'
      surface = 2 * Math.PI * distance
      charge = density * 1e-6 * Math.PI * inside ** 2
      break
    case 'plane':
      description = `无限大均匀带电绝缘薄平面，两侧都是真空，面电荷密度为 ${density} nC/m²，考察距平面 ${distanceCm} cm 处`
      construction = '取跨过薄平面的扁圆柱，两端各取 1 m²。电场垂直平面，两端面的通量同号。'
      surface = 2
      charge = density * 1e-9
      break
  }
  return physicsVariant('gauss_field', seed, { shape, radiusCm, distanceCm, density }, {
    stem: `用高斯定理计算真空中的静电场。${description}，取 ε₀ = 8.85×10⁻¹² F/m。`,
    quantities: [['场强大小', 'E', charge / (epsilon * surface), 'N/C']],
    facts: [['有通量的总面积', `${fmt(surface)} m²`], ['高斯面内的电荷', `${fmt(charge * 1e9)} nC`]],
    steps: [construction, '由对称性，有通量的面上场强大小相等。用封入的电荷除以 ε₀ 和这些面的总面积。'],
  })
}

export function variantPlateCapacitor(seed: number) {
  const rng = createRng(`plate_capacitor:${seed}`)
  const areaCm2 = 10 * rng.int(5, 20)
  const gapMm = rng.pick([0.5, 1, 1.5, 2])
  const relative = rng.pick([1, 2, 3, 4])
  const voltage = rng.pick([10, 20, 30, 40, 50])
  const area = areaCm2 * 1e-4
  const gap = gapMm / 1000
  const capacitance = epsilon * relative * area / gap
  return physicsVariant('plate_capacitor', seed, { areaCm2, gapMm, relative, voltage }, {
    stem: `平行板电容器的两板正对面积为 ${areaCm2} cm²，板间距 ${gapMm} mm，板间均匀介质的相对介电常数为 ${relative}，电压为 ${voltage} V。忽略边缘效应，取 ε₀ = 8.85×10⁻¹² F/m。`,
    quantities: [['电容', 'C', capacitance * 1e12, 'pF'], ['储能', 'U', capacitance * voltage ** 2 / 2 * 1e9, 'nJ']],
    facts: [['正对面积', `${fmt(area)} m²`], ['板间距', `${fmt(gap)} m`]],
    steps: ['面积从平方厘米换成平方米要乘 10⁻⁴。按 $C=\\varepsilon_0\\varepsilon_r S/d$ 得到以法拉计的电容。',
      '用法拉和伏特代入 $U=CV^2/2$ 得焦耳，最后把电容换成皮法、储能换成纳焦。'],
  })
}

export function variantCapacitorNetwork(seed: number) {
  const rng = createRng(`capacitor_network:${seed}`)
  const series = rng.chance(0.5)
  const first = rng.pick([2, 3, 4, 6, 8, 12])
  const second = rng.pick([2, 3, 4, 6, 8, 12])
  const voltage = rng.int(2, 12)
  const capacitance = series ? first * second / (first + second) : first + second
  const charge = capacitance * voltage
  return physicsVariant('capacitor_network', seed, { series, first, second, voltage }, {
    stem: `将 ${first} μF 和 ${second} μF 的两个电容器${series ? '串联' : '并联'}，在组合两端加 ${voltage} V 电压，达到稳定状态。`,
    quantities: [['等效电容', 'C', capacitance, 'μF'], ['总储能', 'U', charge * voltage / 2, 'μJ']],
    facts: [['组合两端电压', `${voltage} V`], ['电源送到组合正端的电荷', `${fmt(charge)} μC`]],
    steps: [series ? '串联时两电容器带电量大小相等、电压相加，等效电容是两电容的积除以它们的和。'
      : '并联时两个电容器电压相等、电荷相加，等效电容是两电容之和。',
    '总储能为 $CV^2/2$，这里电压取组合两端电压。电容用微法、电压用伏特时，所得能量单位是微焦。'],
  })
}
