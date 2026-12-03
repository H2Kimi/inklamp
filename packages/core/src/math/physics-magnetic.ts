import { fmt, physicsVariant } from './physics-answer.ts'
import { createRng } from './random.ts'

const mu0 = 4 * Math.PI * 1e-7
const permeability = '取 μ₀ = 4π×10⁻⁷ T·m/A。'

export function variantBiotSavart(seed: number) {
  const rng = createRng(`biot_savart:${seed}`)
  const loop = rng.chance(0.5)
  const turns = loop ? rng.int(1, 8) : 1
  const radiusCm = 2 * rng.int(2, 10)
  const currentMA = 100 * rng.int(2, 15)
  const radius = radiusCm / 100
  const current = currentMA / 1000
  const field = loop ? mu0 * turns * current / (2 * radius) : mu0 * current / (2 * Math.PI * radius)
  const geometry = loop ? `在空气中将导线紧密绕成 ${turns} 匝半径 ${radiusCm} cm 的薄圆环，求圆环中心处的磁场`
    : `在空气中有一根无限长直导线，求距导线 ${radiusCm} cm 处的磁场`
  return physicsVariant('biot_savart', seed, { loop, turns, radiusCm, currentMA }, {
    stem: `${geometry}。电流为 ${currentMA} mA，使用毕奥–萨伐尔定律，空气磁导率近似取真空值。${permeability}`,
    quantities: [['磁感应强度大小', 'B', field * 1e6, 'μT']],
    facts: [['电流', `${fmt(current)} A`], [loop ? '圆环半径' : '场点到导线的距离', `${radius} m`]],
    steps: [loop ? '在圆心，各线元产生的磁场都沿同一轴向。对一圈积分得到 $B_1=\\mu_0 I/(2R)$。'
      : '对无限长直导线的电流元积分，距导线 r 处的场强大小为 $B=\\mu_0 I/(2\\pi r)$。',
    loop ? `将单匝结果乘以 ${turns}，由特斯拉换为微特斯拉。` : '将安培和米代入，再用 1 T = 10⁶ μT 换算结果。'],
  })
}

export function variantAmpereField(seed: number) {
  const rng = createRng(`ampere_field:${seed}`)
  const solenoid = rng.chance(0.5)
  const current = rng.int(1, 5)
  const turnsPerCm = rng.int(3, 12)
  const lengthCm = rng.int(2, 8)
  const wireRadiusMm = 2 * rng.int(2, 6)
  const pathRadiusMm = wireRadiusMm / 2
  const path = solenoid ? lengthCm / 100 : 2 * Math.PI * pathRadiusMm / 1000
  const enclosed = solenoid ? current * turnsPerCm * lengthCm : current * (pathRadiusMm / wireRadiusMm) ** 2
  const circulation = mu0 * enclosed
  const geometry = solenoid ? `理想长直密绕螺线管每厘米 ${turnsPerCm} 匝，通电 ${current} A。取矩形回路，一条长 ${lengthCm} cm 的边在管内沿磁场方向，对边在管外，两短边垂直管轴。忽略外部磁场`
    : `无限长实心圆导线半径 ${wireRadiusMm} mm，电流 ${current} A 均匀分布在截面上。在导线内部取半径 ${pathRadiusMm} mm 的同轴圆形回路，绕向与电流满足右手关系`
  return physicsVariant('ampere_field', seed, { solenoid, current, turnsPerCm, lengthCm, wireRadiusMm, pathRadiusMm }, {
    stem: `用安培环路定理计算。${geometry}，介质均取真空磁导率。${permeability}`,
    quantities: [['磁场环量', 'Γ', circulation * 1e6, 'μT·m'], [solenoid ? '管内磁感应强度' : '回路处磁感应强度', 'B', circulation / path * 1e6, 'μT']],
    facts: [['回路所围总电流', `${fmt(enclosed)} A`], ['有环量贡献的路径长度', `${fmt(path)} m`]],
    steps: [solenoid ? '矩形回路穿过的匝数等于每厘米匝数乘管内边长（厘米），再乘单匝电流得到所围总电流。'
      : '电流密度均匀。回路所围电流占总电流的比例等于回路面积与导线截面积之比。',
    '由 $\\oint \\mathbf B\\cdot d\\mathbf l=\\mu_0 I_{内}$ 得环量，再除以有贡献的路径长度得到磁感应强度。'],
  })
}

export function variantLorentzOrbit(seed: number) {
  const rng = createRng(`lorentz_orbit:${seed}`)
  const helium = rng.chance(0.5)
  const mass = helium ? 6.64e-27 : 1.67e-27
  const charge = helium ? 3.2e-19 : 1.6e-19
  const speedKmS = 10 * rng.int(3, 20)
  const fieldMT = 10 * rng.int(2, 15)
  const speed = speedKmS * 1000
  const field = fieldMT / 1000
  const radius = mass * speed / (charge * field)
  return physicsVariant('lorentz_orbit', seed, { mass, charge, speedKmS, fieldMT }, {
    stem: `${helium ? '氦核' : '质子'}质量为 ${helium ? '6.64' : '1.67'}×10⁻²⁷ kg，带正电 ${helium ? '3.20' : '1.60'}×10⁻¹⁹ C。它以 ${speedKmS} km/s 垂直进入 ${fieldMT} mT 的匀强磁场，只受洛伦兹力，做匀速圆周运动。`,
    quantities: [['轨道半径', 'r', radius * 100, 'cm'], ['回旋周期', 'T', 2 * Math.PI * mass / (charge * field) * 1e6, 'μs']],
    significantDigits: 2,
    facts: [['速率', `${speed} m/s`], ['磁场力大小', `${fmt(charge * speed * field)} N`]],
    steps: ['磁场力垂直速度，用 $qvB=mv^2/r$ 求半径。速率、磁感应强度分别用米每秒和特斯拉。',
      '周期是圆周长除以速率，即 $T=2\\pi m/(qB)$。最后将半径换为厘米，将周期换为微秒。'],
  })
}

export function variantMotionalEmf(seed: number) {
  const rng = createRng(`motional_emf:${seed}`)
  const field = rng.int(1, 8) / 10
  const lengthCm = 5 * rng.int(2, 12)
  const speed = rng.int(1, 8)
  const resistance = rng.int(2, 12)
  const emf = field * lengthCm / 100 * speed
  return physicsVariant('motional_emf', seed, { field, lengthCm, speed, resistance }, {
    stem: `一根长 ${lengthCm} cm 的导体棒横跨两条平行导轨，与导轨垂直，以 ${speed} m/s 沿导轨滑动。匀强磁场 ${field} T 垂直导轨平面，闭合回路的总电阻为 ${resistance} Ω。忽略自感，结果均取大小。`,
    quantities: [['动生电动势', 'ε', emf, 'V'], ['感应电流', 'I', emf / resistance * 1000, 'mA']],
    facts: [['棒的有效长度', `${lengthCm / 100} m`], ['每秒扫过的面积', `${fmt(lengthCm / 100 * speed)} m²/s`]],
    steps: ['棒长、速度、磁场两两垂直，将棒长化为米，用 $\\varepsilon=BLv$ 求动生电动势。',
      '用电动势除以回路总电阻得到安培数，再换成毫安。'],
  })
}

export function variantInducedEmf(seed: number) {
  const rng = createRng(`induced_emf:${seed}`)
  const turns = rng.int(2, 12) * 10
  const areaCm2 = rng.int(2, 15) * 10
  const initialMT = rng.int(2, 9) * 10
  const finalMT = initialMT + rng.pick([-20, -10, 10, 20, 30])
  const durationMs = rng.int(2, 12) * 10
  const deltaField = (finalMT - initialMT) / 1000
  const deltaFlux = deltaField * areaCm2 * 1e-4
  return physicsVariant('induced_emf', seed, { turns, areaCm2, initialMT, finalMT, durationMs }, {
    stem: `固定的 ${turns} 匝平面线圈，每匝面积 ${areaCm2} cm²，匀强磁场垂直线圈。取初始磁场方向为面法线正向，回路正向按右手法则确定。在 ${durationMs} ms 内，磁感应强度的法向分量由 ${initialMT} mT 均匀变为 ${finalMT} mT。用法拉第电磁感应定律计算。`,
    quantities: [['每匝磁通量变化', 'ΔΦ', deltaFlux * 1e6, 'μWb'], ['平均感生电动势', 'ε', -turns * deltaFlux / (durationMs / 1000), 'V']],
    facts: [['法向磁感应强度变化', `${fmt(deltaField)} T`], ['磁通链变化', `${fmt(turns * deltaFlux)} Wb`]],
    steps: ['把面积化为平方米，磁感应强度化为特斯拉，每匝磁通量变化为面积乘末、初磁场之差。',
      '用 $\\bar\\varepsilon=-N\\Delta\\Phi/\\Delta t$ 求整圈平均电动势。时间用秒，负号由题给绕向和楞次定律确定。'],
  })
}
