import { fmt, physicsVariant } from './physics-answer.ts'
import { createRng } from './random.ts'

export function variantParticleKinematics(seed: number) {
  const rng = createRng(`particle_kinematics:${seed}`)
  const cubic = rng.pick([-3, -2, -1, 1, 2, 3])
  const linear = Math.sign(cubic) * rng.int(2, 8)
  const origin = rng.int(1, 9)
  const time = rng.int(1, 4)
  const variablePart = 3 * cubic * time ** 2
  return physicsVariant('particle_kinematics', seed, { cubic, linear, origin, time }, {
    stem: `质点沿 x 轴运动，运动方程为 $x(t)=${cubic}t^3${linear > 0 ? '+' : ''}${linear}t+${origin}$，x 用米，t 用秒。在 t = ${time} s 时，`,
    quantities: [['速度', 'v', variablePart + linear, 'm/s'], ['加速度', 'a', 6 * cubic * time, 'm/s²']],
    facts: [['速度中的变速项', `${variablePart} m/s`], ['速度中的常数项', `${linear} m/s`]],
    steps: [`对位置求一次导数得到 $v=3(${cubic})t^2+(${linear})$，再求一次得到 $a=6(${cubic})t$。`,
      `把 t = ${time} s 代入，速度的两项相加，加速度只由三次项决定。`],
  })
}

export function variantProjectileMotion(seed: number) {
  const rng = createRng(`projectile_motion:${seed}`)
  const g = rng.pick([9.8, 10])
  const horizontal = rng.chance(0.5)
  const vx = rng.int(2, 8)
  const vy = horizontal ? 0 : rng.int(3, 10)
  const heightCm = horizontal ? rng.pick([20, 45, 80, 125, 180]) : 0
  const time = horizontal ? Math.sqrt(2 * heightCm / 100 / g) : 2 * vy / g
  const launch = horizontal ? `小球从高 ${heightCm} cm 的桌沿以 ${vx} m/s 平抛到水平地面。`
    : `小球做斜抛运动，初速度的水平分量为 ${vx} m/s，竖直向上的分量为 ${vy} m/s，落点和抛出点等高。`
  return physicsVariant('projectile_motion', seed, { g, vx, vy, heightCm }, {
    stem: `${launch}忽略空气阻力，取 g = ${g} m/s²。`,
    quantities: [['飞行时间', 't', time, 's'], ['水平射程', 'x', vx * time, 'm']],
    facts: [['竖直位移（向上为正）', `${-heightCm / 100} m`], ['水平速度', `${vx} m/s`]],
    steps: [horizontal ? '将桌高化为米。竖直初速度为零，由 $h=gt^2/2$ 求飞行时间。'
      : '在竖直方向列 $0=v_{y0}t-gt^2/2$，着地时取非零的根。',
    `水平方向匀速，将 ${vx} m/s 乘以飞行时间 ${fmt(time)} s 得到射程。`],
  })
}

export function variantNewtonIncline(seed: number) {
  const rng = createRng(`newton_incline:${seed}`)
  const g = rng.pick([9.8, 10])
  const mass = rng.int(1, 8)
  const [sin, cos] = rng.pick([[0.6, 0.8], [0.8, 0.6]])
  const mu = rng.pick([0.1, 0.2, 0.25, 0.3])
  const normal = mass * g * cos
  const downhill = mass * g * sin
  const friction = mu * normal
  return physicsVariant('newton_incline', seed, { g, mass, sin, cos, mu }, {
    stem: `质量 ${mass} kg 的木块正沿固定粗糙斜面下滑，动摩擦因数为 ${mu}。已知 sin θ = ${sin}，cos θ = ${cos}，取 g = ${g} m/s²，以沿斜面向下为正。`,
    quantities: [['摩擦力大小', 'f', friction, 'N'], ['加速度', 'a', (downhill - friction) / mass, 'm/s²']],
    facts: [['支持力', `${fmt(normal)} N`], ['沿斜面向下的重力分量', `${fmt(downhill)} N`]],
    steps: ['垂直斜面方向没有加速度，由 $N=mg\\cos\\theta$ 得支持力，再用 $f=\\mu N$ 求滑动摩擦力。',
      '摩擦力沿斜面向上。沿下滑方向列 $ma=mg\\sin\\theta-f$。'],
  })
}

export function variantNewtonConnected(seed: number) {
  const rng = createRng(`newton_connected:${seed}`)
  const g = rng.pick([9.8, 10])
  const cart = rng.int(2, 6)
  const hanging = rng.int(2, 5)
  const mu = rng.pick([0.1, 0.2, 0.25])
  const friction = mu * cart * g
  const net = hanging * g - friction
  const acceleration = net / (cart + hanging)
  return physicsVariant('newton_connected', seed, { g, cart, hanging, mu }, {
    stem: `两个物体组成连接体。质量 ${cart} kg 的木块在水平桌上，通过跨过光滑轻定滑轮的轻绳连接 ${hanging} kg 的悬挂物。悬挂物正向下运动，绳绷紧，桌面动摩擦因数为 ${mu}，取 g = ${g} m/s²。`,
    quantities: [['加速度大小', 'a', acceleration, 'm/s²'], ['绳的张力', 'T', hanging * (g - acceleration), 'N']],
    facts: [['桌面摩擦力大小', `${fmt(friction)} N`], ['沿运动方向的系统合外力', `${fmt(net)} N`]],
    steps: ['把两物体看作整体，张力抵消。用悬挂物重力减摩擦力，再除以两物体总质量。',
      '单独看悬挂物，向下为正。由 $m_2 g-T=m_2a$ 求张力。'],
  })
}

export function variantWorkKineticEnergy(seed: number) {
  const rng = createRng(`work_kinetic_energy:${seed}`)
  const mass = rng.int(1, 6)
  const friction = rng.int(2, 5)
  const pull = friction + rng.int(3, 10)
  const distance = rng.int(2, 8)
  const initial = rng.int(1, 5)
  const work = (pull - friction) * distance
  return physicsVariant('work_kinetic_energy', seed, { mass, friction, pull, distance, initial }, {
    stem: `用动能定理分析木箱的运动。木箱质量 ${mass} kg，初速 ${initial} m/s，沿水平方向前进 ${distance} m。水平拉力 ${pull} N 与位移同向，恒定摩擦力 ${friction} N 与位移反向。`,
    quantities: [['合外力的功', 'W', work, 'J'], ['末速率', 'v', Math.sqrt(initial ** 2 + 2 * work / mass), 'm/s']],
    facts: [['拉力做功', `${pull * distance} J`], ['摩擦力做功', `${-friction * distance} J`]],
    steps: ['重力和支持力都垂直位移，做功为零。把拉力的正功和摩擦力的负功相加。',
      `初动能为 ${fmt(mass * initial ** 2 / 2)} J。加上合外力的功就是末动能，再由 $v=\\sqrt{2E_k/m}$ 求末速率。`],
  })
}

export function variantMechanicalEnergy(seed: number) {
  const rng = createRng(`mechanical_energy:${seed}`)
  const g = rng.pick([9.8, 10])
  const massG = 50 * rng.int(2, 12)
  const heightCm = rng.int(2, 18) * 10
  const initial = rng.int(1, 5)
  const initialKinetic = massG / 1000 * initial ** 2 / 2
  const potential = massG / 1000 * g * heightCm / 100
  const kinetic = initialKinetic + potential
  return physicsVariant('mechanical_energy', seed, { g, massG, heightCm, initial }, {
    stem: `小滑块质量 ${massG} g，以 ${initial} m/s 的初速沿固定光滑轨道下滑，到最低点的高度差为 ${heightCm} cm。取 g = ${g} m/s²，用机械能守恒求解。`,
    quantities: [['最低点动能', 'Ek', kinetic, 'J'], ['最低点速率', 'v', Math.sqrt(2 * kinetic / (massG / 1000)), 'm/s']],
    facts: [['初动能', `${fmt(initialKinetic)} J`], ['重力势能减少量', `${fmt(potential)} J`]],
    steps: ['先把质量化为千克、高度化为米，以轨道最低点为重力势能零点。',
      '支持力不做功。最低点的动能等于初动能与初重力势能之和，由动能反求速率。'],
  })
}

export function variantImpulseMomentum(seed: number) {
  const rng = createRng(`impulse_momentum:${seed}`)
  const massG = 20 * rng.int(2, 12)
  const incoming = rng.int(3, 10)
  const rebound = rng.int(1, incoming - 1)
  const durationMs = rng.int(2, 10) * 5
  const impulse = massG / 1000 * (-rebound - incoming)
  return physicsVariant('impulse_momentum', seed, { massG, incoming, rebound, durationMs }, {
    stem: `用动量定理分析小球反弹。以水平入射方向为正，质量 ${massG} g 的小球以 ${incoming} m/s 撞墙，以 ${rebound} m/s 反向弹回，接触时间为 ${durationMs} ms。只考虑水平方向。`,
    quantities: [['冲量', 'I', impulse, 'N·s'], ['平均作用力', 'F', impulse / (durationMs / 1000), 'N']],
    facts: [['入射动量', `${fmt(massG / 1000 * incoming)} kg·m/s`], ['反弹动量', `${fmt(-massG / 1000 * rebound)} kg·m/s`]],
    steps: ['把克化为千克。末动量指向负方向，冲量等于末动量减初动量。',
      `接触时间为 ${durationMs / 1000} s，用冲量除以接触时间得到平均作用力。`],
  })
}

export function variantCollisionMomentum(seed: number) {
  const rng = createRng(`collision_momentum:${seed}`)
  const elastic = rng.chance(0.5)
  const mass = rng.int(1, 4)
  const other = mass + rng.int(1, 3)
  const speed = rng.int(2, 8)
  const momentum = mass * speed
  const common = momentum / (mass + other)
  const kinetic = mass * speed ** 2 / 2
  return physicsVariant('collision_momentum', seed, { elastic, mass, other, speed }, {
    stem: `水平气垫导轨上，质量 ${mass} kg 的甲车以 ${speed} m/s 沿正方向与静止的乙车（${other} kg）发生一维${elastic ? '弹性碰撞' : '完全非弹性碰撞，碰后粘在一起'}。碰撞期间水平外力的冲量忽略不计。`,
    quantities: elastic ? [['甲车末速度', 'v1', 2 * common - speed, 'm/s'], ['乙车末速度', 'v2', 2 * common, 'm/s']]
      : [['共同速度', 'v', common, 'm/s'], ['损失的动能', 'ΔE', kinetic - (mass + other) * common ** 2 / 2, 'J']],
    facts: [['系统初动量', `${momentum} kg·m/s`], ['系统初动能', `${kinetic} J`]],
    steps: ['水平方向动量守恒。列出 $m_1u=m_1v_1+m_2v_2$。',
      elastic ? '弹性正碰还满足分离速率等于接近速率，即 $v_2-v_1=u$。联立求出两车带符号的末速度。'
        : '粘合后两车同速，先用总动量除以总质量，再用初动能减末动能求损失量。'],
  })
}
