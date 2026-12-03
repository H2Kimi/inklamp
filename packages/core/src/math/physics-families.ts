import { variantCapacitorNetwork, variantGaussField, variantPlateCapacitor, variantPointChargeField } from './physics-electric.ts'
import { variantAmpereField, variantBiotSavart, variantInducedEmf, variantLorentzOrbit, variantMotionalEmf } from './physics-magnetic.ts'
import {
  variantCollisionMomentum, variantImpulseMomentum, variantMechanicalEnergy, variantNewtonConnected, variantNewtonIncline, variantParticleKinematics, variantProjectileMotion, variantWorkKineticEnergy,
} from './physics-mechanics.ts'
import { variantAngularMomentum, variantHarmonicMotion, variantMechanicalWave, variantOscillationEnergy, variantParallelAxis, variantRotationalDynamics } from './physics-rotation-waves.ts'
import { variantCarnotEfficiency, variantIdealGas, variantThermodynamicProcess } from './physics-thermal.ts'

// 题名和题干共用同一组正则。「求导」「方程」「积分」「高斯」单独出现时不判作物理题。
export const physicsFamilies = [
  {
    family: 'particle_kinematics', label: '质点运动方程与速度、加速度', make: variantParticleKinematics,
    keywords: [/质点运动学|质点[^。；\n]{0,32}运动方程|运动方程[^。；\n]{0,50}(?:速度|加速度)/],
  },
  {
    family: 'projectile_motion', label: '平抛与斜抛运动', make: variantProjectileMotion,
    keywords: [/平抛|斜抛|抛体运动|水平方向抛出|水平抛出/],
  },
  {
    family: 'newton_incline', label: '牛顿定律与斜面摩擦', make: variantNewtonIncline,
    keywords: [/斜面[^。；\n]{0,30}(?:摩擦|下滑|上滑|加速度)|(?:粗糙|光滑)斜面|^牛顿(?:第二|运动)?定律$/m],
  },
  {
    family: 'newton_connected', label: '牛顿定律与连接体', make: variantNewtonConnected,
    keywords: [/连接体|阿特伍德机|阿特伍德实验|(?:轻绳|细绳)[^。；\n]{0,40}(?:滑轮|悬挂物)|^牛顿(?:第二|运动)?定律$/m],
  },
  {
    family: 'work_kinetic_energy', label: '合外力做功与动能定理', make: variantWorkKineticEnergy,
    keywords: [/动能定理|合(?:外)?力(?:所做的?功|的功|做功)|^功[与和]能$/m],
  },
  {
    family: 'mechanical_energy', label: '机械能守恒', make: variantMechanicalEnergy,
    keywords: [/机械能守恒|重力势能[^。；\n]{0,18}(?:转化为|转为)动能/],
  },
  {
    family: 'impulse_momentum', label: '冲量与动量定理', make: variantImpulseMomentum,
    keywords: [/(?<!角)动量定理|^力的冲量$|冲量与动量|求[^。；\n]{0,18}冲量/m],
  },
  {
    family: 'collision_momentum', label: '一维碰撞与动量守恒', make: variantCollisionMomentum,
    keywords: [/(?<!角)动量守恒|(?:非?弹性|一维|正面)碰撞|碰(?:后|撞后)粘在一起/],
  },
  {
    family: 'parallel_axis', label: '转动惯量的平行轴定理', make: variantParallelAxis,
    keywords: [/平行轴定理|转动惯量[^。；\n]{0,20}(?:平移|平行轴)|^转动惯量(?:的计算)?$/m],
  },
  {
    family: 'rotational_dynamics', label: '刚体定轴转动定律', make: variantRotationalDynamics,
    keywords: [/定轴转动(?:定律)?|刚体(?:的)?转动定律|(?:合力矩|阻力矩)[^。；\n]{0,40}角加速度/],
  },
  {
    family: 'angular_momentum', label: '转盘的角动量守恒', make: variantAngularMomentum,
    keywords: [/角动量守恒|动量矩守恒/],
  },
  {
    family: 'harmonic_motion', label: '简谐振动方程与初相', make: variantHarmonicMotion,
    keywords: [/简谐(?:振动|运动)(?!的?(?:能量|机械能))|(?:振子|振动方程)[^。；\n]{0,30}(?:初相|相位)/],
  },
  {
    family: 'oscillation_energy', label: '弹簧振子的能量', make: variantOscillationEnergy,
    keywords: [/(?:简谐振动|简谐运动|弹簧振子|谐振子)的?(?:机械能|能量)|振动动能|振动势能/],
  },
  {
    family: 'mechanical_wave', label: '机械波的波动方程与波速', make: variantMechanicalWave,
    keywords: [/机械波|简谐(?:横波|纵波|行波)|平面简谐波|波速[^。；\n]{0,20}(?:波长|频率)|波长[^。；\n]{0,20}波速/],
  },
  {
    family: 'ideal_gas', label: '理想气体状态方程', make: variantIdealGas,
    keywords: [/理想气体的?(?:状态|物态)方程|克拉珀龙方程|(?<![a-z])p\s*V\s*=\s*n\s*R\s*T\b/i],
  },
  {
    family: 'thermodynamic_process', label: '热力学第一定律与气体过程', make: variantThermodynamicProcess,
    keywords: [/热力学第一定律|(?:等温|等压|等体|等容|绝热)(?:过程|膨胀|压缩)/],
  },
  {
    family: 'carnot_efficiency', label: '卡诺循环与热机效率', make: variantCarnotEfficiency,
    keywords: [/卡诺(?:热机|循环|效率)/],
  },
  {
    family: 'point_charge_field', label: '点电荷的场强与电势叠加', make: variantPointChargeField,
    keywords: [/^(?=[^\n]*点电荷)(?=[^\n]*(?:电场|电势|场强))/m, /(?:静电场|电场强度|场强|电势)的?叠加/],
  },
  {
    family: 'gauss_field', label: '高斯定理与对称电场', make: variantGaussField,
    keywords: [/^高斯定理$/m, /高斯定理[^。；\n]{0,25}(?:电场|电通量|场强|[球柱面]对称)|电场[^。；\n]{0,25}高斯定理|均匀带电(?:实心|无限|球|圆柱|平面|薄平面)/],
  },
  {
    family: 'plate_capacitor', label: '平行板电容器与储能', make: variantPlateCapacitor,
    keywords: [/平行板电容|平板电容器|^电容器(?:的)?储能$/m],
  },
  {
    family: 'capacitor_network', label: '电容器串并联与储能', make: variantCapacitorNetwork,
    keywords: [/电容器?[^。；\n]{0,18}(?:串联|并联|串并联)|(?:串联|并联)[^。；\n]{0,18}电容器/],
  },
  {
    family: 'biot_savart', label: '毕奥–萨伐尔定律与电流的磁场', make: variantBiotSavart,
    keywords: [/毕[奥欧][\s·・—–－-]*(?:萨|沙)伐[尔耳]/,
      /(?:圆形电流|环形电流|圆环)[^。；\n]{0,24}(?:中心|圆心)[^。；\n]{0,15}(?:磁场|磁感应强度)|(?:长直|通电直|载流直)导线[^。；\n]{0,20}(?:磁场|磁感应强度)/],
  },
  {
    family: 'ampere_field', label: '安培环路定理', make: variantAmpereField,
    keywords: [/安培环路定(?:理|律)|螺线管[^。；\n]{0,24}(?:磁场|磁感应强度)|磁场环量/],
  },
  {
    family: 'lorentz_orbit', label: '洛伦兹力与带电粒子的圆周运动', make: variantLorentzOrbit,
    keywords: [/洛[伦仑]兹力|回旋(?:周期|半径)|带电粒子[^。；\n]{0,40}(?:匀强磁场|圆周运动)|磁场中的?带电粒子/],
  },
  {
    family: 'motional_emf', label: '动生电动势', make: variantMotionalEmf,
    keywords: [/动生电动势|切割磁感线|导体棒[^。；\n]{0,40}(?:导轨|磁场)/],
  },
  {
    family: 'induced_emf', label: '法拉第定律与感生电动势', make: variantInducedEmf,
    keywords: [/感生电动势|法拉第(?:电磁感应)?定律|磁通量(?:的)?变化率/],
  },
] as const
