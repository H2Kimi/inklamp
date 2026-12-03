// 质量指标用绝对差（比率的 0.05 即五个百分点）。耗时另外允许现场波动。
import type { Step } from './steps.ts'

type Rule = [label: string, direction: 'higher' | 'lower' | 'absolute', tolerance: number, relative?: number]
const rules: Record<Step, Record<string, Rule>> = {
  classify: { accuracy: ['类型准确率', 'higher', 0.05] },
  extract: {
    countAccuracy: ['题数核对通过率', 'higher', 0], questionF1: ['题干匹配 F1', 'higher', 0.05],
    scoreAccuracy: ['逐题分值准确率', 'higher', 0.05], totalAccuracy: ['卷面总分通过率', 'higher', 0],
  },
  merge: { ari: ['调整兰德指数 ARI', 'higher', 0.05], pairF1: ['同组题对 F1', 'higher', 0.05] },
  material: {
    pointRecall: ['知识点与页码召回率', 'higher', 0.05], pointPrecision: ['知识点与页码精确率', 'higher', 0.05],
    signalAccuracy: ['必考与不考标注准确率', 'higher', 0],
  },
  lesson: {
    metaParsed: ['META 解析率', 'higher', 0], metaFormat: ['META 完全合格式率', 'higher', 0],
    numbers: ['三个数全对率', 'higher', 0], grounded: ['考频回答有依据率', 'higher', 0],
  },
  tutor: {
    metaParsed: ['META 解析率', 'higher', 0], metaFormat: ['META 完全合格式率', 'higher', 0],
    modeAccuracy: ['讲解与引导达标率', 'higher', 0],
  },
  grade: {
    mae: ['平均绝对分差', 'lower', 0.4], maxError: ['最大绝对分差', 'lower', 1],
    bias: ['平均有向分差', 'absolute', 0.4], rubricAccuracy: ['逐要点给分一致率', 'higher', 0.05],
  },
  photo: { charAccuracy: ['转写字符准确率', 'higher', 0.03], numberAccuracy: ['整页数字与正负号全对率', 'higher', 0] },
}
const shared: Record<string, Rule> = {
  samples: ['样本数', 'higher', 0], recordedYuan: ['录制估算（元）', 'lower', 0.015],
  recordedMs: ['录制耗时（毫秒）', 'lower', 15000, 1],
}
export const titles: Record<Step, string> = {
  classify: '资料类型', extract: '逐题提取', merge: '考点归并', material: '资料提知识点',
  lesson: '课堂一轮', tutor: '错题助教', grade: '人工对照判分', photo: '排版照片识别',
}
export type Measures = Record<string, number>
export type Baseline = Partial<Record<Step, Measures>>
export const rulesFor = (step: Step) => ({ ...rules[step], ...shared })

export function regressions(step: Step, current: Measures, baseline?: Measures): string[] {
  const failures: string[] = []
  for (const [key, [label, direction, tolerance, relative = 0]] of Object.entries(rulesFor(step))) {
    const value = current[key], old = baseline?.[key]
    if (old === undefined || !Number.isFinite(old) || !Number.isFinite(value)) {
      failures.push(`${label}缺少有效的指标或基线`)
      continue
    }
    const loss = direction === 'higher' ? old - value : direction === 'lower' ? value - old : Math.abs(value) - Math.abs(old)
    const allowed = Math.max(tolerance, Math.abs(old) * relative)
    if (loss - allowed > 1e-9) failures.push(`${label}从 ${old} 变为 ${value}，超出容差 ${allowed}`)
  }
  return failures
}
