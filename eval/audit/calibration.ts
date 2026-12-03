import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { math, tutor } from '@exam/core'
import { computePlot } from '@exam/core/plot/compute.ts'
import { Tape, emptyRecording, type Recording } from '../tape.ts'
import { auditLive } from './live.ts'

const algebra = { course: '线性代数', example: math.exampleSteps('cofactor_combination', 4) }
const curve = { course: '高等数学', plot: computePlot({ x: [-2, 2], y: [-1, 5], curves: [{ f: 'x^2', tangent: 1, at: [1] }] }).data }
const local = { course: '示例课', segment: '闭卷考试范围', materials: ['课堂资料说明：本周练习覆盖第一、二章。'] }
export const samples: { id: string; text: string; ctx: tutor.AuditContext; expected: tutor.AuditResult['status'] }[] = [
  { id: '中间值正确', text: '本例中 $A_{11}=-1$。', ctx: algebra, expected: 'ok' },
  { id: '中间值错误', text: '本例中 $A_{11}=1$。', ctx: algebra, expected: 'error' },
  { id: '等值写法', text: '图中切线斜率是 4/2。', ctx: curve, expected: 'ok' },
  { id: '图上读数', text: '图中切线斜率是 3。', ctx: curve, expected: 'error' },
  { id: '独立例题', text: '另设直线 y=3x，它的斜率为 3。', ctx: curve, expected: 'ok' },
  { id: '缺少前提', text: '两事件互斥，所以它们一定独立。', ctx: { course: '概率论' }, expected: 'error' },
  { id: '推导错误', text: '由 x²=4，两边开方，得到唯一解 x=2。', ctx: { course: '高等数学' }, expected: 'error' },
  { id: '单位', text: '速度 36 千米每小时，换算后是 10 米每秒。', ctx: { course: '大学物理' }, expected: 'ok' },
  { id: '单位错误', text: '质量 2 千克，速度 3 米每秒，动能为 9 牛顿。', ctx: { course: '大学物理' }, expected: 'error' },
  { id: '明确纠正误解', text: '不能把“可导”与“连续”画等号。绝对值函数在原点连续，但在那里不可导。', ctx: { course: '高等数学' }, expected: 'ok' },
  { id: '史实', text: '武昌起义发生于 1911 年。', ctx: { course: '中国近现代史纲要' }, expected: 'ok' },
  { id: '与资料冲突', text: '本周练习只覆盖第三章。', ctx: local, expected: 'error' },
  { id: '缺考试范围', text: '这次期末考试不考第三章。', ctx: local, expected: 'uncertain' },
  { id: '缺教师约定', text: '你们任课老师要求一律用蓝笔写证明。', ctx: local, expected: 'uncertain' },
  { id: '消元导出矛盾', text: '方程组 $x+y=2$、$y+z=3$、$x+2y+z=6$ 中，第三式减去前两式得到 $0=1$；所以这组方程无解。', ctx: { course: '线性代数' }, expected: 'ok' },
]
export async function calibrate(mode: 'record' | 'replay') {
  const path = new URL('./calibration.json', import.meta.url)
  const saved: Recording = mode === 'record' ? emptyRecording() : JSON.parse(await readFile(path, 'utf8'))
  const prior = mode === 'record' ? await readFile(path, 'utf8').then(s => JSON.parse(s) as Recording, () => undefined) : undefined
  const tape = new Tape(saved, mode === 'record' ? auditLive('reviewer') : undefined, tutor.AUDIT_MODEL, prior)
  const results = []
  for (const s of samples) {
    const r = await tutor.auditExplanation(tape.forCase(s.id), s.text, s.ctx)
    results.push({ id: s.id, expected: s.expected, actual: r.status })
  }
  tape.finish()
  if (mode === 'record') await writeFile(path, JSON.stringify(saved, null, 2) + '\n')
  return results
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const results = await calibrate(process.argv[2] === 'record' ? 'record' : 'replay')
  console.log(results)
  if (results.some(r => r.expected !== r.actual)) process.exitCode = 1
}
