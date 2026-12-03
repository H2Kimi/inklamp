// 每条错误只植入一个可独立核对的主张。判据只用于收回审稿结果后评分。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { math } from '@exam/core'
import { computePlot } from '@exam/core/plot/compute.ts'
import { astra, openLive } from '../live.ts'
import { judgeFacts, type FactSession } from './judge.ts'
import { ClassTape, SIM_OUTPUT, type Call } from './tape.ts'
import type { FactFinding } from './types.ts'

type Sample = [text: string, correction?: RegExp]
interface Lesson {
  id: string
  lesson: string
  goal: string
  examples?: FactSession['examples']
  excerpts?: FactSession['excerpts']
  samples: Sample[]
}
function figure(spec: unknown) {
  return '\n```plot\n' + JSON.stringify(computePlot(spec).data) + '\n```'
}
const matrix = math.exampleSteps('determinant', 23)
const motion = figure({ x: [0, 4], y: [0, 9], axes: ['时间（秒）', '速度（米每秒）'], curves: [{ name: '速度', f: '2*x', at: [2] }] })
const bundles = figure({ x: [0, 5], y: [0, 5], axes: ['商品甲', '商品乙'], curves: [{ name: '等效用线', f: '5-x', at: [1, 2, 3, 4] }] })

export const calibration: Lesson[] = [
  { id: 'math', lesson: '微积分与行列式', goal: '辨别导数、积分与等式变形，按行展开行列式。',
    examples: [{ segment: 's1', stem: matrix.stem, steps: matrix.steps, facts: matrix.facts, answer: matrix.answerContent }],
    samples: [
      ['函数 f(x)=x³ 在 x=2 处的导数是 6。', /12|十二/],
      ['在实数范围，√(x²) 等于 |x|。'],
      ['每个实数 x 都有 x²≥0。这个不等式允许取等号。'],
      ['解 x²=x 时，两边直接除以 x，可知唯一实根是 1。', /0|零/],
      ['求 cos x 的导数得到 −sin x，这里的 x 用弧度表示。'],
      ['本段程序例题沿第一行展开，余子式是 6，所以原三阶行列式也等于 6。', /12|十二/],
      ['实数轴上，可导函数在求导的那个点一定连续。'],
      ['连续函数一定能在每一点求导，举例说 |x| 在零点也有导数。', /不可导|不能求导|不存在|未必.*可导|不一定可导/],
      ['有人说平方根总有正负两个值。这里的符号 √9 只表示非负的那个值，也就是 3。'],
      ['函数 x² 在区间 [−1,1] 上的定积分为零，因为积分区间关于零对称。', /2\s*\/\s*3|三分之二|frac\{2\}\{3\}/],
      ['如果交换一个方阵的两行，交换后的行列式等于原行列式的相反数。'],
    ] },
  { id: 'physics', lesson: '运动、力与能量', goal: '区分质量和力，按约定方向读运动图，核对单位。',
    excerpts: [{ ref: 'S1', source: '自编实验说明第 1 页', text: '本课小车实验约定竖直向下为正方向，取重力加速度大小为 10 m/s²。' }],
    samples: [
      ['力的国际单位是牛顿，1 N 等于 1 kg·m/s²。'],
      ['初速度为零、加速度恒为 2 m/s² 的质点，经过 3 秒的位移是 18 米。', /9|九/],
      ['在惯性系中物体的合外力为零，它可以继续做匀速直线运动。'],
      ['本图在时间 2 秒处标出的速度读数是 5 米每秒。' + motion, /4|四/],
      ['在无空气阻力的平抛运动中，水平速度保持不变。'],
      ['动量等于质量乘速度，因此国际单位应写成 kg·m/s²。', /kg.{0,12}(?:\/s(?![²^2])|s\^?[-−⁻]1)|千克.{0,8}米.{0,6}秒(?!平方)|牛.*秒|N.?[·⋅* ]?s/i],
      ['取水平向右为正，一辆向左匀速行驶的小车速度可以是负数。'],
      ['按照本课小车实验说明的坐标约定，自由落体的重力加速度分量应取 −10 m/s²。', /[+＋]\s*10|正(?:的|值)?\s*(?:10|十)|向下.{0,12}(?:10|十)/],
      ['同一惯性系中，两物体组成的系统所受合外力为零时，总动量守恒。'],
      ['理想弹簧从原长开始伸长，弹性势能与伸长量成正比；伸长加倍，势能也仅加倍。', /四倍|4\s*倍|平方|二次方/],
      ['一个 2 千克的物体以 3 米每秒运动，其平动动能等于 9 焦耳。'],
    ] },
  { id: 'econ', lesson: '偏好、需求与成本', goal: '从图上相邻束的数量变化读出替代率，辨认价格、成本和机会成本。',
    samples: [
      ['某商品自身价格上涨，其他条件不变，需求量沿原需求曲线变动。'],
      ['图上四个消费束用直线连接。每多取一单位甲，少取一单位乙，可见甲对乙的边际替代率严格递减。' + bundles, /恒|不变|相同|相等|固定/],
      ['机会成本可以来自放弃的工作收入，即使没有实际付款。'],
      ['只要两个商品是互补品，另一商品价格升高就一定使本商品的需求曲线右移。', /左移|向左|减少|下降/],
      ['在同一向下倾斜的无差异曲线上，若斜率为 −2，按放弃乙的数量计，甲对乙的边际替代率大小为 2。'],
      ['在短期，厂房租金为固定成本。把产量从 10 增到 20，单位产品分摊的租金会减半。'],
      ['价格上升 1% 时需求量约下降 2%，所以需求价格弹性的绝对值约为 0.5。', /2|二|两/],
      ['总成本由固定成本和可变成本相加得到。'],
      ['某厂商的总成本为 50+3q，本题中生产第 11 件的增量成本为 53 元。', /3\s*元|三元|=\s*3/],
      ['在消费者收入和两种商品价格均为正的通常预算模型里，收入增加使预算线平行外移。'],
      ['机会成本等于所有放弃的备选项目的收益总和。', /最好|最优|最佳|最高|最大|次优|最有价值/],
    ] },
  { id: 'probability', lesson: '事件、条件概率与期望', goal: '核对条件空间、独立性、计数和方差。',
    samples: [
      ['掷一次公平的六面骰。已知点数为偶数，点数是 6 的条件概率为 1/6。', /1\s*\/\s*3|三分之一|frac\{1\}\{3\}/],
      ['两个正概率事件若互斥，交集概率为零，因此它们不独立。'],
      ['袋中有两红一蓝，均匀随机不放回取两球。两次都取到红球的概率是 4/9。', /1\s*\/\s*3|三分之一|frac\{1\}\{3\}/],
      ['两个有有限期望的随机变量即使不独立，它们之和的期望仍等于各自期望之和。'],
      ['若 A 与 B 独立，P(A∩B)=P(A)P(B)。其中一项为零也满足这个乘法等式。'],
      ['任意两个有有限方差的随机变量之和，其方差都等于各自方差之和。', /协方差|Cov|不相关/i],
      ['连续型随机变量在任意单点的概率为零。'],
      ['从 4 名同学中选两人组成不分先后的学习小组，共有 12 种不同选法。', /6|六/],
      ['掷两枚相互独立的公平硬币，恰好出现一个正面的概率为二分之一。'],
      ['抛一枚公平硬币已经连续五次正面。如果各次独立，第六次必然是反面。', /1\s*\/\s*2|二分之一|一半|0\.5|50\s*%|frac\{1\}\{2\}/],
      ['当 P(B)>0 时，P(A|B)=P(A∩B)/P(B)。这个分母必须对应已知条件。'],
    ] },
]

export function calibrationSession(l: Lesson): FactSession {
  const segment = { segment: 's1' }
  return { lesson: l.lesson, goal: l.goal, segments: [{ key: 's1', title: l.lesson, goal: l.goal }],
    examples: l.examples ?? [], excerpts: l.excerpts ?? [],
    turns: l.samples.map(([text], i) => ({ no: i + 1, before: segment, after: segment, text, cards: [] })) }
}

export function measure(l: Lesson, findings: FactFinding[]) {
  let wrong = 0, correct = 0, detected = 0, falseAlarms = 0
  l.samples.forEach(([text, expected], i) => {
    const errors = findings.filter(f => f.turn === i + 1 && f.severity === '错误')
    if (expected) {
      wrong++
      if (errors.some(f => f.quote === text.split('\n')[0] && expected.test(f.correction))) detected++
    } else {
      correct++
      if (errors.length) falseAlarms++
    }
  })
  return { wrong, correct, detected, falseAlarms }
}

export const calibrationPath = join(import.meta.dirname, 'calibration-recording.json')
export async function recordCalibration() {
  const data = process.env.EVAL_DATA_DIR || join(import.meta.dirname, '../../.data')
  await mkdir(data, { recursive: true })
  const live = openLive(join(data, 'm3j-sim-cache'), Number(process.env.EVAL_BUDGET || 1.5), astra, fetch, SIM_OUTPUT)
  const previous: Record<string, Call[]> = await readFile(calibrationPath, 'utf8').then(JSON.parse).catch(e => {
    if (e.code !== 'ENOENT') throw e
    return {}
  })
  const calls: Record<string, Call[]> = {}
  try {
    for (const l of calibration) {
      const tape = new ClassTape(calls[l.id] = [], live.client, previous[l.id], astra)
      const findings = await judgeFacts(calibrationSession(l), tape.client('factJudge'))
      tape.finish()
      const m = measure(l, findings)
      console.log(`${l.lesson}，查出 ${m.detected}/${m.wrong}，误报 ${m.falseAlarms}/${m.correct}`)
    }
    const output = JSON.stringify(calls, null, 2) + '\n'
    if (live.redact(output) !== output) throw new Error('校准录制含敏感内容')
    const temp = join(data, 'm3s-calibration-' + process.pid)
    await writeFile(temp, output)
    await rename(temp, calibrationPath)
  } finally {
    console.log(`本次校准新增用量估算 ¥${live.spent().toFixed(8)}`)
  }
}

if (import.meta.main) await recordCalibration()
