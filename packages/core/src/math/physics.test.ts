import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRng, exampleSteps, familiesIn, VARIANT_FAMILIES, verifyAnswer } from './index.ts'
import type { VariantFamilyId } from './families.ts'
import type { VariantWithSteps } from './variants.ts'
import { variantCapacitorNetwork, variantGaussField, variantPlateCapacitor, variantPointChargeField } from './physics-electric.ts'
import { variantAmpereField, variantBiotSavart, variantInducedEmf, variantLorentzOrbit, variantMotionalEmf } from './physics-magnetic.ts'
import {
  variantCollisionMomentum, variantImpulseMomentum, variantMechanicalEnergy, variantNewtonConnected, variantNewtonIncline, variantParticleKinematics, variantProjectileMotion, variantWorkKineticEnergy,
} from './physics-mechanics.ts'
import { variantAngularMomentum, variantHarmonicMotion, variantMechanicalWave, variantOscillationEnergy, variantParallelAxis, variantRotationalDynamics } from './physics-rotation-waves.ts'
import { variantCarnotEfficiency, variantIdealGas, variantThermodynamicProcess } from './physics-thermal.ts'
import { physicsFamilies } from './physics-families.ts'

const rng = createRng('大学物理上性质测试')
const seeds = [0, 1, 7, 8, 2 ** 31 - 1, ...Array.from({ length: 195 }, () => rng.int(0, 2 ** 31 - 1))]
assert.equal(new Set(seeds).size, 200)

interface Reference {
  values: number[]
  mistake: number[]
  alternative?: string
  scenario?: string
}

function near(actual: number, expected: number, clue: string): void {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-12 * Math.abs(expected), `${clue}，${actual} 应为 ${expected}`)
}

function property<P extends { family: VariantFamilyId; seed: number; answerContent: string }>(
  name: string, make: (seed: number) => VariantWithSteps<P>, calculate: (p: P) => Reference, scenarios?: string[],
): void {
  test(`${name}，200 个种子复算、单位、符号与漏项`, () => {
    const seen = new Set<string>()
    const stems = new Set<string>()
    for (const seed of seeds) {
      const v = make(seed)
      const { family, answerContent } = v.params
      const clue = `${family}，种子 ${seed}`
      assert.deepEqual(make(seed), v, clue)
      assert.equal(v.params.seed, seed)
      assert.deepEqual(familiesIn(v.stem), [family], v.stem)
      assert.deepEqual(exampleSteps(family, seed), { ...v.explanation, family, seed, stem: v.stem, answer: v.answer, answerContent })
      assert.ok(v.explanation.facts.length >= 2 && v.explanation.steps.length >= 2, clue)
      assert.doesNotMatch(JSON.stringify(v), /NaN|Infinity|undefined/, clue)
      stems.add(v.stem)

      const ref = calculate(v.params)
      if (ref.scenario) seen.add(ref.scenario)
      const spec = structuredClone(v.answer)
      assert.ok(spec.type === 'text')
      const fields = spec.value.split('：')[1].split('；').map((s) => {
        const [number, unit] = s.split('=')[1].split(' ')
        return { number: Number(number), unit }
      })
      assert.equal(fields.length, ref.values.length, clue)
      const entries = ref.values.map((value, i) => {
        if (family === 'lorentz_orbit') {
          const lastPlace = 10 ** (Math.floor(Math.log10(Math.abs(value))) - 1)
          assert.ok(Math.abs(fields[i].number - value) <= 0.500000000001 * lastPlace, clue)
        } else near(fields[i].number, value, clue)
        return `${value} ${fields[i].unit}`
      })
      for (const input of [entries.join('；'), answerContent, spec.value, ...(ref.alternative ? [ref.alternative] : [])]) {
        const result = verifyAnswer(spec, input)
        assert.ok(result.ok, `${clue}，${input}，${result.reason}`)
        assert.equal(result.reason, undefined, clue)
        assert.ok(verifyAnswer(spec, result.normalized).ok, clue)
      }
      const bare = verifyAnswer(spec, ref.values.join('；'))
      assert.ok(bare.ok, clue)
      assert.equal(bare.reason, '记得写单位', clue)
      const i = ref.values.findIndex((n) => n !== 0)
      assert.ok(i >= 0)
      for (const wrong of [
        entries.with(i, `${-ref.values[i]} ${fields[i].unit}`).join('；'),
        entries.with(i, `${ref.values[i] * 1000} ${fields[i].unit}`).join('；'),
        entries.with(i, `${ref.values[i]} kg`).join('；'),
        entries.slice(1).join('；'), ref.mistake.join('；'),
      ]) assert.equal(verifyAnswer(spec, wrong).ok, false, `${clue}，误收 ${wrong}`)
      if ('g' in v.params) assert.ok(v.stem.includes(`g = ${v.params.g} m/s²`), clue)
    }
    assert.ok(stems.size >= 15, `200 个种子只生成 ${stems.size} 种题面`)
    if (scenarios) assert.deepEqual(seen, new Set(scenarios))
  })
}

property('运动方程', variantParticleKinematics, ({ cubic, linear, time }) => {
  const v = 3 * cubic * time ** 2 + linear
  const a = 6 * cubic * time
  return { values: [v, a], mistake: [v - linear, a], alternative: `a=${100 * a} cm/s²；v=${v * 3.6} km/h` }
})

property('抛体', variantProjectileMotion, ({ vx, vy, heightCm, g }) => {
  const t = (vy + Math.sqrt(vy ** 2 + 2 * g * heightCm / 100)) / g
  return { values: [t, vx * t], mistake: [t / 2, vx * t / 2], scenario: vy ? '斜抛' : '平抛' }
}, ['斜抛', '平抛'])

property('粗糙斜面', variantNewtonIncline, ({ mass, sin, cos, mu, g }) => {
  near(sin ** 2 + cos ** 2, 1, '斜面角')
  const acceleration = g * (sin - mu * cos)
  assert.ok(mass > 0 && acceleration > 0)
  return { values: [mu * mass * g * cos, acceleration], mistake: [mu * mass * g * cos, g * sin] }
})

property('连接体', variantNewtonConnected, ({ cart, hanging, mu, g }) => {
  const acceleration = g * (hanging - mu * cart) / (hanging + cart)
  assert.ok(cart > 0 && hanging > 0 && acceleration > 0 && acceleration < g)
  return { values: [acceleration, cart * (acceleration + mu * g)], mistake: [acceleration, hanging * g] }
})

property('合外力做功', variantWorkKineticEnergy, ({ mass, friction, pull, distance, initial }) => {
  const acceleration = (pull - friction) / mass
  const speed = Math.sqrt(initial ** 2 + 2 * acceleration * distance)
  return { values: [mass / 2 * (speed ** 2 - initial ** 2), speed], mistake: [pull * distance, speed] }
})

property('机械能守恒', variantMechanicalEnergy, ({ g, massG, heightCm, initial }) => {
  const speed = Math.sqrt(initial ** 2 + g * heightCm / 50)
  assert.ok(massG > 0 && speed > initial)
  return { values: [massG * speed ** 2 / 2000, speed], mistake: [massG * speed ** 2 / 2000, Math.sqrt(g * heightCm / 50)] }
})

property('动量定理', variantImpulseMomentum, ({ massG, incoming, rebound, durationMs }) => {
  const force = -massG * (incoming + rebound) / durationMs
  const impulse = force * durationMs / 1000
  return { values: [impulse, force], mistake: [massG * (rebound - incoming) / 1000, force], alternative: `${impulse} kg·m/s, ${force * 1000} mN` }
})

property('一维碰撞', variantCollisionMomentum, ({ elastic, mass, other, speed }) => {
  assert.ok(mass > 0 && other > 0)
  if (elastic) {
    const v1 = (mass - other) * speed / (mass + other)
    const v2 = speed + v1
    near(mass * v1 ** 2 + other * v2 ** 2, mass * speed ** 2, '弹性碰撞机械能')
    return { values: [v1, v2], mistake: [-v1, v2], scenario: '弹性' }
  }
  const reducedMass = mass * other / (mass + other)
  return { values: [mass * speed / (mass + other), reducedMass * speed ** 2 / 2], mistake: [mass * speed / (mass + other), 0], scenario: '粘合' }
}, ['弹性', '粘合'])

property('平行轴定理', variantParallelAxis, ({ disk, mass, sizeCm, offsetCm }) => {
  const central = mass * sizeCm ** 2 / (disk ? 2e4 : 12e4)
  return { values: [central, central + mass * offsetCm ** 2 / 1e4], mistake: [central, central], scenario: disk ? '圆盘' : '细杆' }
}, ['圆盘', '细杆'])

property('定轴转动', variantRotationalDynamics, ({ mass, radiusCm, pull, drag, time }) => {
  const radius = radiusCm / 100
  const alpha = 2 * (pull - drag / radius) / (mass * radius)
  return { values: [alpha, alpha * time], mistake: [2 * pull / (mass * radius), alpha * time] }
})

property('角动量守恒', variantAngularMomentum, ({ first, second, speed }) => {
  const omega = speed / (1 + second / first)
  return { values: [(first + second) * omega, omega], mistake: [first * speed, speed] }
})

property('振动方程与初相', variantHarmonicMotion, ({ amplitudeCm, period, movingRight }) => {
  const phase = (movingRight ? -1 : 1) * Math.acos(0.5)
  const omega = 2 * Math.PI / period
  near(amplitudeCm * Math.cos(phase), amplitudeCm / 2, '初位移')
  assert.equal(-Math.sin(phase) > 0, movingRight)
  return { values: [amplitudeCm / 100, omega, phase], mistake: [amplitudeCm / 100, omega, -phase],
    alternative: `${amplitudeCm} cm；${omega} rad/s；${movingRight ? '-' : ''}π/3 rad`, scenario: movingRight ? '向右' : '向左' }
}, ['向左', '向右'])

property('振动能量', variantOscillationEnergy, ({ stiffness, amplitudeCm, displacementCm }) => {
  const potential = stiffness * displacementCm ** 2 / 2e4
  const kinetic = stiffness * (amplitudeCm - displacementCm) * (amplitudeCm + displacementCm) / 2e4
  return { values: [potential, kinetic], mistake: [potential, kinetic + potential] }
})

property('机械波', variantMechanicalWave, ({ readEquation, positive, frequency, lengthCm, amplitudeCm }) => {
  const period = 1 / frequency
  const speed = lengthCm / (100 * period)
  if (readEquation) return { values: [frequency, speed * period, speed], mistake: [period, speed * period, speed], scenario: '读方程' }
  const omega = 2 * Math.PI / period
  const b = (positive ? -1 : 1) * omega / speed
  return { values: [amplitudeCm / 100, omega, b], mistake: [amplitudeCm / 100, omega, -b], scenario: positive ? '正行波' : '负行波' }
}, ['读方程', '正行波', '负行波'])

property('理想气体状态方程', variantIdealGas, ({ findTemperature, moles, volumeL, pressureKPa, celsius }) => {
  if (findTemperature) {
    const kelvin = pressureKPa * 1000 * (volumeL / 1000) / (8.31 * moles)
    return { values: [kelvin], mistake: [kelvin - 273.15], alternative: `${kelvin - 273.15} ℃`, scenario: '温度' }
  }
  const pa = 8.31 * moles * (273.15 + celsius) / (volumeL / 1000)
  return { values: [pa / 1000], mistake: [pa], alternative: `${pa} Pa`, scenario: '压强' }
}, ['温度', '压强'])

property('热力学第一定律', variantThermodynamicProcess, ({ process, moles, initialK, finalK, initialL, finalL }) => {
  const p1 = moles * 8.31 * initialK / initialL
  const p2 = moles * 8.31 * finalK / finalL
  const deltaU = 1.5 * moles * 8.31 * (finalK - initialK)
  assert.ok(Math.min(initialL, finalL, initialK, finalK) > 0)
  let work = 0
  switch (process) {
    case '等温': work = p1 * initialL * Math.log(finalL / initialL); break
    case '等压': near(p1, p2, '等压过程压强'); work = p1 * (finalL - initialL); break
    case '绝热':
      near(p1 * initialL ** (5 / 3), p2 * finalL ** (5 / 3), '可逆绝热关系')
      work = 1.5 * (p1 * initialL - p2 * finalL)
      break
    case '等体': assert.equal(finalL, initialL); break
  }
  const heat = process === '绝热' ? 0 : deltaU + work
  near(deltaU, heat - work, '第一定律')
  return { values: [work, heat], mistake: [work, heat + (deltaU || work)], scenario: process + (work > 0 || heat > 0 ? '正' : '负') }
}, ['等温正', '等温负', '等压正', '等压负', '绝热正', '绝热负', '等体正', '等体负'])

property('卡诺循环', variantCarnotEfficiency, ({ cold, hot, heat }) => {
  const rejected = heat * cold / hot
  const work = heat - rejected
  const percent = 100 * work / heat
  assert.ok(percent > 0 && percent < 100)
  return { values: [percent, work], mistake: [100 * (1 - (cold - 273.15) / (hot - 273.15)), work] }
})

property('点电荷叠加', variantPointChargeField, ({ distanceCm, leftNC, rightNC }) => {
  const distance = distanceCm / 100
  const leftV = 9e9 * (leftNC * 1e-9) / distance
  const rightV = 9e9 * (rightNC * 1e-9) / distance
  return { values: [(leftV - rightV) / distance, leftV + rightV], mistake: [(leftV + rightV) / distance, leftV + rightV],
    scenario: Math.sign(leftNC) === Math.sign(rightNC) ? '同号' : '异号' }
}, ['同号', '异号'])

property('高斯面', variantGaussField, ({ shape, radiusCm, distanceCm, density }) => {
  const epsilon = 8.85e-12
  if (shape === 'plane') return { values: [density * 1e-9 / (2 * epsilon)], mistake: [density * 1e-9 / epsilon], scenario: '平面' }
  const r = distanceCm / 100
  const R = radiusCm / 100
  const inside = r < R
  const power = shape === 'sphere' ? 3 : 2
  const field = density * 1e-6 / (power * epsilon) * (inside ? r : R ** power / r ** (power - 1))
  return { values: [field], mistake: [inside ? 0 : density * 1e-6 * r / (power * epsilon)], scenario: shape + (inside ? '内' : '外') }
}, ['平面', 'sphere内', 'sphere外', 'cylinder内', 'cylinder外'])

property('平行板电容器', variantPlateCapacitor, ({ areaCm2, gapMm, relative, voltage }) => {
  const eField = voltage / (gapMm * 1e-3)
  const charge = eField * 8.85e-12 * relative * areaCm2 * 1e-4
  const capacityPF = charge / voltage * 1e12
  const energyNJ = charge * voltage / 2 * 1e9
  return { values: [capacityPF, energyNJ], mistake: [capacityPF, 2 * energyNJ], alternative: `${charge / voltage} F；${energyNJ / 1e9} J` }
})

property('电容器串并联', variantCapacitorNetwork, ({ series, first, second, voltage }) => {
  const c = series ? 1 / (1 / first + 1 / second) : first + second
  const v1 = series ? voltage * c / first : voltage
  const v2 = series ? voltage - v1 : voltage
  const energy = (first * v1 ** 2 + second * v2 ** 2) / 2
  return { values: [c, energy], mistake: [series ? first + second : first * second / (first + second), energy],
    alternative: `${c / 1e6} F；${energy / 1000} mJ`, scenario: series ? '串联' : '并联' }
}, ['串联', '并联'])

property('毕奥–萨伐尔定律', variantBiotSavart, ({ loop, turns, radiusCm, currentMA }) => {
  const straight = 0.02 * currentMA / radiusCm
  const ring = straight * Math.PI * turns
  return { values: [loop ? ring : straight], mistake: [loop ? straight : ring], scenario: loop ? '圆环' : '直线' }
}, ['圆环', '直线'])

property('安培环路定理', variantAmpereField, ({ solenoid, current, turnsPerCm, lengthCm, wireRadiusMm, pathRadiusMm }) => {
  const field = solenoid ? 40 * Math.PI * current * turnsPerCm : 200 * current * pathRadiusMm / wireRadiusMm ** 2
  const length = solenoid ? lengthCm / 100 : 2 * Math.PI * pathRadiusMm / 1000
  return { values: [field * length, field], mistake: [field * length, solenoid ? field / 100 : field * (wireRadiusMm / pathRadiusMm) ** 2],
    scenario: solenoid ? '螺线管' : '导线内部' }
}, ['螺线管', '导线内部'])

property('洛伦兹力', variantLorentzOrbit, ({ mass, charge, speedKmS, fieldMT }) => {
  const speed = speedKmS * 1000
  assert.ok(speed > 0 && speed < 3e5 && mass > 0 && charge > 0)
  const omega = charge * fieldMT / (mass * 1000)
  const radius = speed / omega
  const period = 2 * Math.PI * radius / speed
  return { values: [radius * 100, period * 1e6], mistake: [radius * 100, period * 1e6 / (2 * Math.PI)], alternative: `${radius} m；${period} s` }
})

property('动生电动势', variantMotionalEmf, ({ field, lengthCm, speed, resistance }) => {
  const fluxRate = field * (lengthCm * speed / 100)
  const amps = fluxRate / resistance
  return { values: [fluxRate, 1000 * amps], mistake: [fluxRate, amps], alternative: `${fluxRate * 1000} mV；${amps} A` }
})

property('感生电动势', variantInducedEmf, ({ turns, areaCm2, initialMT, finalMT, durationMs }) => {
  const initialFlux = areaCm2 * initialMT / 10
  const finalFlux = areaCm2 * finalMT / 10
  const change = finalFlux - initialFlux
  const volts = -turns * change / (1000 * durationMs)
  return { values: [change, volts], mistake: [change, volts / turns], scenario: change > 0 ? '增强' : '减弱' }
}, ['增强', '减弱'])

const physical = (fields: string, digits?: number) => ({
  type: 'text' as const, value: `物理量${digits ? `（${digits}位有效数字）` : ''}：${fields}`,
})

test('单位换算区分前缀、量纲和温标，单位省写时仅按该项指定单位理解', () => {
  const cases: [string, string, string][] = [
    ['长度 x=2 m', '200 cm', '2 cm'], ['长度 x=25 cm', '0.25 m', '25 s'],
    ['质量 m=0.25 kg', '250 克', '250 kg'], ['质量 m=200 g', '0.2 kg', '0.2 N'],
    ['压强 p=100 kPa', '100000 Pa', '100 Pa'], ['压强 p=250000 Pa', '250 kPa', '250 K'],
    ['电流 I=200 mA', '0.2 安培', '200 A'], ['电流 I=0.4 A', '400 mA', '400 mJ'],
    ['电容 C=2 μF', '2×10⁻⁶ F', '2 mF'], ['电容 C=0.000003 F', '3 µF', '3 mF'],
    ['温度 T=300 K', '26.85 ℃', '300 °C'], ['温度 t=20 °C', '293.15 K', '20 K'],
    ['加速度 a=2 m/s²', '200 cm/s^2', '2 m/s'], ['动量 p=3 N·s', '3 kg m/s', '3 N/s'],
    ['转动惯量 I=2 kg·m²', '20000 kg·cm^2', '2 kg·m'], ['初相 φ=1.5707963267949 rad', '90°', '-90°'],
    ['效率 η=40 %', '40％', '0.4'], ['波长 λ=0.5 m', '1/2 米', '50 m'],
  ]
  for (const [field, good, bad] of cases) {
    const spec = physical(field)
    assert.deepEqual(verifyAnswer(spec, good).ok, true, good)
    assert.equal(verifyAnswer(spec, good).reason, undefined)
    assert.equal(verifyAnswer(spec, bad).ok, false, bad)
    assert.equal(verifyAnswer(spec, field.split('=')[1].split(' ')[0]).reason, '记得写单位')
  }
})

test('默认误差以参考值为分母，包含正负 1% 的边界，零值和极小量单独检验', () => {
  for (const value of [100, -100, 1e-12, -1e-12]) {
    const spec = physical(`储能 U=${value} J`)
    for (const factor of [0.99, 1, 1.01]) assert.ok(verifyAnswer(spec, `${value * factor} J`).ok)
    for (const factor of [0, -1, 0.98999, 1.01001]) assert.equal(verifyAnswer(spec, `${value * factor} J`).ok, false)
  }
  assert.ok(verifyAnswer(physical('吸热量 Q=0 J'), '0 kJ').ok)
  assert.equal(verifyAnswer(physical('吸热量 Q=0 J'), '1e-20 J').ok, false)
  assert.equal(verifyAnswer(physical('吸热量 Q=0 J'), '1e-999 J').ok, false)
  assert.equal(verifyAnswer(physical('吸热量 Q=0 J'), '1/1e309 J').ok, false)
  const two = physical('半径 r=1.24 cm', 2)
  assert.ok(verifyAnswer(two, '12 mm').ok)
  assert.ok(verifyAnswer(two, '0.0124 m').ok)
  assert.equal(verifyAnswer(two, '1.3 cm').ok, false)
  assert.equal(verifyAnswer(physical('半径 r=1.24 cm'), '1.2 cm').ok, false)
})

test('手机输入、物理量名称、科学记数法与非法答案', () => {
  const spec = physical('电容 C=2 μF；电压 V=5 V')
  for (const input of ['电压＝５ 伏，电容：２ uF', 'V=5V\nC=2e-6 F', '答：2 × 10^{-6} F；5000 mV。', 'C=2\\times10^{-6}\\,\\mathrm{F}；V=5 V']) {
    assert.ok(verifyAnswer(spec, input).ok, input)
  }
  assert.equal(verifyAnswer(spec, '2; 5 V').reason, '记得写单位')
  for (const bad of ['2 F；5 V', '2 μF/s；5 V', '2 UFO；5 V', 'C=2μF；C=5V', 'V=2μF；C=5V', '2 µF；', '2 µF；5V；3', 'NaN；5 V', '1/0 F；5 V', '1e309 F；5 V']) {
    assert.equal(verifyAnswer(spec, bad).ok, false, bad)
  }
  const wrongUnit = verifyAnswer(spec, '2 m；5 V')
  assert.match(wrongUnit.reason ?? '', /电容的单位/)
  assert.equal(wrongUnit.unreadable, undefined)
  assert.match(verifyAnswer(spec, '-2 μF；5 V').reason ?? '', /符号/)
  assert.ok(verifyAnswer(physical('电容 C=1 μF'), '10^-6 F').ok)
  assert.ok(verifyAnswer(physical('频率 f=2 Hz'), '2 s⁻¹').ok)
  assert.equal(verifyAnswer({ type: 'scalar', value: '1/2' }, '0.501').ok, false)
  assert.equal(verifyAnswer({ type: 'text', value: '质量守恒' }, '物理量：质量守恒').ok, false)
  assert.ok(verifyAnswer({ type: 'text', value: '物理量：速度和加速度' }, '物理量：速度和加速度').ok)
})

test('26 类物理术语的正反例与数学母题双向排查', () => {
  const examples: [string, string][] = [
    ['质点运动学', '多项式函数求导'], ['把小球水平抛出', '抛物线的切线方程'],
    ['木块在粗糙斜面上的加速度', '牛顿－莱布尼茨公式'], ['轻绳跨过滑轮拖动木块', '线性方程组的求解'],
    ['由动能定理求末速度', '对功率函数求导'], ['机械能守恒', '守恒型微分方程的通解'],
    ['由动量定理求冲量', '随机梯度的动量法'], ['两车弹性碰撞后的速度', '随机散列碰撞概率'],
    ['利用平行轴定理求转动惯量', '平行向量的线性相关性'], ['刚体绕定轴转动', '旋转矩阵的特征值'],
    ['动量矩守恒', '矩阵方程'], ['振动方程的初相', '求三角函数导数'],
    ['简谐振动的能量', '函数的周期与相位'], ['波长与波速的关系', '波动方程的特征线法'],
    ['克拉珀龙方程', '特征方程的根'], ['等体过程的吸热量', '等体积的旋转体'],
    ['卡诺热机的循环效率', '卡诺图化简'], ['点电荷的电场强度', '点积与向量叠加'],
    ['高斯定理求电通量', '用高斯定理计算曲面积分'], ['平行板电容器', '矩阵的行平行'],
    ['电容器串联的等效电容', '串并联网络的可靠性概率'], ['毕奥-萨伐尔定律', '贝叶斯定理'],
    ['安培环路定理求磁场', '环路积分求留数'], ['洛伦兹力与回旋周期', '洛伦兹曲线的定积分'],
    ['导体棒切割磁感线', '求曲线的切向量'], ['磁通量的变化率', '复合函数变化率'],
  ]
  assert.equal(examples.length, physicsFamilies.length)
  const ids = new Set<VariantFamilyId>(physicsFamilies.map((f) => f.family))
  for (const [i, f] of physicsFamilies.entries()) {
    const [positive, negative] = examples[i]
    assert.deepEqual(familiesIn(positive), [f.family], positive)
    assert.deepEqual(familiesIn(f.label), [f.family], f.label)
    assert.ok(!familiesIn(negative).some((id) => ids.has(id)), negative)
  }
  for (const f of VARIANT_FAMILIES.filter((item) => !ids.has(item.family))) {
    for (const clue of [f.label, f.make(7).stem, f.make(8).stem]) assert.ok(!familiesIn(clue).some((id) => ids.has(id)), clue)
  }
  for (const [clue, id] of [
    ['振动方程与相位', 'harmonic_motion'], ['简谐运动的机械能', 'oscillation_energy'], ['理想气体物态方程', 'ideal_gas'],
    ['电场强度的叠加', 'point_charge_field'], ['在两点各放置一个点电荷。求中点的场强。', 'point_charge_field'],
    ['通电直导线产生的磁感应强度', 'biot_savart'], ['求环形电流在圆心产生的磁场', 'biot_savart'], ['回旋半径', 'lorentz_orbit'],
  ]) assert.deepEqual(familiesIn(clue), [id], clue)
})
