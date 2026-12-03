import { fmt, physicsVariant } from './physics-answer.ts'
import { createRng } from './random.ts'

export function variantParallelAxis(seed: number) {
  const rng = createRng(`parallel_axis:${seed}`)
  const disk = rng.chance(0.5)
  const mass = rng.int(1, 5)
  const sizeCm = 10 * rng.int(2, 8)
  const offsetCm = 5 * rng.int(2, 6)
  const central = mass * (sizeCm / 100) ** 2 * (disk ? 1 / 2 : 1 / 12)
  const added = mass * (offsetCm / 100) ** 2
  const body = disk ? `半径 ${sizeCm} cm 的均匀薄圆盘，两轴都垂直盘面` : `长 ${sizeCm} cm 的均匀细杆，两轴都垂直于杆`
  return physicsVariant('parallel_axis', seed, { disk, mass, sizeCm, offsetCm }, {
    stem: `质量 ${mass} kg、${body}。一根轴过质心，另一根轴与它平行，轴间距为 ${offsetCm} cm。用平行轴定理计算。`,
    quantities: [['质心轴转动惯量', 'Ic', central, 'kg·m²'], ['平移后转动惯量', 'I', central + added, 'kg·m²']],
    facts: [['轴间距', `${offsetCm / 100} m`], ['平移增量', `${fmt(added)} kg·m²`]],
    steps: [disk ? '均匀圆盘绕中心法线的转动惯量为 $I_c=mR^2/2$。' : '均匀细杆绕中点横轴的转动惯量为 $I_c=mL^2/12$。',
      '将两轴间距化为米，再按 $I=I_c+md^2$ 加上平移项。'],
  })
}

export function variantRotationalDynamics(seed: number) {
  const rng = createRng(`rotational_dynamics:${seed}`)
  const mass = rng.int(2, 8)
  const radiusCm = rng.pick([20, 25, 40, 50])
  const pull = rng.int(4, 9)
  const drag = rng.pick([0.1, 0.2, 0.3])
  const time = rng.int(1, 4)
  const radius = radiusCm / 100
  const inertia = mass * radius ** 2 / 2
  const torque = pull * radius - drag
  const alpha = torque / inertia
  return physicsVariant('rotational_dynamics', seed, { mass, radiusCm, pull, drag, time }, {
    stem: `用定轴转动定律分析飞轮。均匀圆盘质量 ${mass} kg，半径 ${radiusCm} cm，绕中心法线从静止开始转动。边缘切向恒力为 ${pull} N，反向阻力矩恒为 ${drag} N·m。以拉力矩方向为正，经过 ${time} s，`,
    quantities: [['角加速度', 'α', alpha, 'rad/s²'], ['末角速度', 'ω', alpha * time, 'rad/s']],
    facts: [['圆盘转动惯量', `${fmt(inertia)} kg·m²`], ['合力矩', `${fmt(torque)} N·m`]],
    steps: ['将半径化为米，由 $I=mR^2/2$ 求转动惯量。切向拉力矩为 FR，减去阻力矩得合力矩。',
      '用合力矩除以转动惯量得到角加速度，再用 $\\omega=\\alpha t$ 求末角速度。'],
  })
}

export function variantAngularMomentum(seed: number) {
  const rng = createRng(`angular_momentum:${seed}`)
  const first = rng.int(2, 8) / 10
  const second = rng.int(1, 6) / 10
  const speed = rng.int(2, 12)
  const momentum = first * speed
  return physicsVariant('angular_momentum', seed, { first, second, speed }, {
    stem: `两同轴转盘的转动惯量分别为 ${first} kg·m² 和 ${second} kg·m²，甲盘以 ${speed} rad/s 旋转，乙盘静止。两盘贴合后以同一角速度旋转。绕轴外力矩为零，以甲盘初始转向为正，用角动量守恒求解。`,
    quantities: [['系统角动量', 'L', momentum, 'kg·m²/s'], ['共同角速度', 'ω', momentum / (first + second), 'rad/s']],
    facts: [['甲盘初角动量', `${fmt(momentum)} kg·m²/s`], ['贴合后总转动惯量', `${fmt(first + second)} kg·m²`]],
    steps: ['乙盘初角动量为零，系统初角动量为甲盘转动惯量乘其角速度。',
      '两盘间的摩擦力矩为内力矩。用守恒的总角动量除以两盘转动惯量之和。'],
  })
}

export function variantHarmonicMotion(seed: number) {
  const rng = createRng(`harmonic_motion:${seed}`)
  const amplitudeCm = 2 * rng.int(2, 8)
  const period = rng.pick([0.4, 0.5, 0.8, 1, 1.2, 1.5, 2])
  const movingRight = rng.chance(0.5)
  const omega = 2 * Math.PI / period
  const phase = movingRight ? -Math.PI / 3 : Math.PI / 3
  return physicsVariant('harmonic_motion', seed, { amplitudeCm, period, movingRight }, {
    stem: `弹簧振子沿 x 轴做简谐振动，两个端点相距 ${2 * amplitudeCm} cm，周期 ${period} s。以平衡位置为原点，t = 0 时位移为 +${amplitudeCm / 2} cm，正在向${movingRight ? '正' : '负'}方向运动。把振动方程写成 $x=A\\cos(\\omega t+\\varphi)$，初相取 $-\\pi<\\varphi\\leq\\pi$。`,
    quantities: [['振幅', 'A', amplitudeCm / 100, 'm'], ['角频率', 'ω', omega, 'rad/s'], ['初相', 'φ', phase, 'rad']],
    facts: [['初位移与振幅之比', '0.5'], ['初相正弦的符号', movingRight ? '负' : '正'],
      ['振动方程（米、秒）', `$x(t)=${amplitudeCm / 100}\\cos(2\\pi t/${period}${movingRight ? '-' : '+'}\\pi/3)$`]],
    steps: ['端点间距的一半是振幅。将振幅化为米，周期代入 $\\omega=2\\pi/T$。',
      `初始时 $\\cos\\varphi=1/2$。由 $v=-A\\omega\\sin\\varphi$ 和初速度方向选出 ${movingRight ? '−π/3' : 'π/3'}，代回即得振动方程。`],
  })
}

export function variantOscillationEnergy(seed: number) {
  const rng = createRng(`oscillation_energy:${seed}`)
  const stiffness = 10 * rng.int(3, 20)
  const amplitudeCm = 4 * rng.int(1, 5)
  const displacementCm = rng.pick([-3, -2, -1, 1, 2, 3]) * amplitudeCm / 4
  const total = stiffness * (amplitudeCm / 100) ** 2 / 2
  const potential = stiffness * (displacementCm / 100) ** 2 / 2
  return physicsVariant('oscillation_energy', seed, { stiffness, amplitudeCm, displacementCm }, {
    stem: `求弹簧振子的能量。水平轻弹簧劲度系数为 ${stiffness} N/m，振幅 ${amplitudeCm} cm，无摩擦。取平衡位置为弹性势能零点，当位移为 ${displacementCm} cm 时，`,
    quantities: [['弹性势能', 'Ep', potential, 'J'], ['动能', 'Ek', total - potential, 'J']],
    facts: [['振动总能量', `${fmt(total)} J`], ['位移与振幅之比', fmt(displacementCm / amplitudeCm)]],
    steps: ['振幅和位移都化为米。端点的势能就是总能量 $E=kA^2/2$。',
      '在给定位移处，弹性势能为 $E_p=kx^2/2$，动能为总能量减去该处的势能。'],
  })
}

export function variantMechanicalWave(seed: number) {
  const rng = createRng(`mechanical_wave:${seed}`)
  const readEquation = rng.chance(0.5)
  const positive = rng.chance(0.5)
  const frequency = rng.int(2, 10)
  const lengthCm = 10 * rng.int(2, 12)
  const amplitudeCm = rng.int(1, 4)
  const wavelength = lengthCm / 100
  const speed = frequency * wavelength
  const omega = 2 * Math.PI * frequency
  const coefficient = (positive ? -1 : 1) * 2 * Math.PI / wavelength
  const equation = `$y=${amplitudeCm / 100}\\cos(${2 * frequency}\\pi t${positive ? '-' : '+'}2\\pi x/${wavelength})$`
  const knownWave = `一列沿 x 轴传播的简谐横波，其波动方程为 ${equation}，x、y 用米，t 用秒。`
  const source = `一列简谐横波沿 x 轴${positive ? '正' : '负'}方向以 ${fmt(speed)} m/s 传播。原点处振幅为 ${amplitudeCm} cm，频率为 ${frequency} Hz，t = 0 时原点处于正的最大位移。将波动方程写成 $y=A\\cos(\\omega t+bx)$，x、y 用米，t 用秒。`
  return physicsVariant('mechanical_wave', seed, { readEquation, positive, frequency, lengthCm, amplitudeCm }, {
    stem: readEquation ? knownWave : source,
    quantities: readEquation ? [['频率', 'f', frequency, 'Hz'], ['波长', 'λ', wavelength, 'm'], ['波速大小', 'u', speed, 'm/s']]
      : [['振幅', 'A', amplitudeCm / 100, 'm'], ['角频率', 'ω', omega, 'rad/s'], ['空间项系数', 'b', coefficient, 'rad/m']],
    facts: [['振动周期', `${fmt(1 / frequency)} s`], ['波数大小', `${fmt(Math.abs(coefficient))} rad/m`], ['波动方程（米、秒）', equation]],
    steps: readEquation ? ['读出时间项系数，除以 2π 得频率。空间项系数取绝对值，用 2π 除以它得到波长。',
      '同一波峰在一个周期内前进一个波长，波速大小等于频率乘波长。'] :
      ['振幅化为米。角频率等于 2π 乘频率，波长等于波速除以频率。',
        `令相位保持不变，得到 $dx/dt=-\\omega/b$。本题沿${positive ? '正' : '负'}方向传播，所以 b 取${positive ? '负' : '正'}号。`],
  })
}
