import test from 'node:test'
import assert from 'node:assert/strict'
import type { LlmClient, LlmJsonRequest } from '../types.ts'
import { computePlot } from '../plot/compute.ts'
import { exampleSteps } from '../math/steps.ts'
import { AUDIT_MODEL, auditExplanation, programFindings } from './audit.ts'

const ctx = { course: '自编例题', example: exampleSteps('cofactor_combination', 4) }
function fake(review: (input: { sentences: { n: number; body: string }[]; calculated: unknown[] }) => unknown): LlmClient {
  return { async chatJson<T>(req: LlmJsonRequest<T>) {
    assert.equal(req.model, AUDIT_MODEL)
    return { data: req.validate(review(JSON.parse(req.user as string))), cached: false, costYuan: 0, usage: { model: AUDIT_MODEL, promptTokens: 0, completionTokens: 0 } }
  } }
}
const accept = fake(input => ({ ok: input.sentences.map(s => s.n), errors: [], uncertain: [] }))

test('程序先核对具名中间值、最终值和完整的有理数等式，模型误放行也保留错处', async () => {
  const f = await auditExplanation(accept, '本例中 $A_{11}=1$。本例答案为 82。算得 $3×2=7$。', ctx)
  assert.equal(f.status, 'error')
  assert.deepEqual(f.errors.map(e => e.correction), ['A_{11}为 -1。', '本例答案为 83。', '3*2 = 6。'])
  assert.deepEqual(await auditExplanation(accept, '本例答案为 166/2。另设 D=1。方程 $x+2=3$。', ctx), { status: 'ok', errors: [], uncertain: [] })
  assert.equal((await auditExplanation(accept, '第三行减去前两行，得到 $0=1$；因此方程组无解。', ctx)).status, 'ok')
})
test('图边的独立题、分数写法和读数错误分别处理', async () => {
  const plot = computePlot({ x: [-2, 2], y: [-1, 5], curves: [{ f: 'x^2', at: [1], tangent: 1 }] }).data
  assert.equal(programFindings(['图中切线斜率是 4/2。', '另设直线 y=5x，它的斜率是 5。'], undefined, plot).length, 0)
  const body = '图中切线斜率是 4。\n```plot\n' + JSON.stringify(plot) + '\n```'
  const r = await auditExplanation(accept, body, { course: '高数' })
  assert.equal(r.errors.length, 1)
  assert.match(r.errors[0].correction, /2/)
  assert.equal(programFindings(['图中切线斜率为负。'], undefined, plot).length, 1)
})
test('没有完整覆盖、引文不在原句、错误与通过矛盾时必须退回', async () => {
  const error = { n: 2, quote: '乙', reason: '符号相反', correction: '改为甲' }
  for (const review of [{ ok: [1], errors: [], uncertain: [] }, { ok: [1], errors: [{ ...error, quote: '丙' }], uncertain: [] },
    { ok: [1, 2], errors: [error], uncertain: [] }, { ok: [1, 3], errors: [], uncertain: [] }]) {
    await assert.rejects(auditExplanation(fake(() => review), '甲。乙。', ctx), /编号/)
  }
})
test('拿不准保留缺失的依据，错误与待确认点可以共存', async () => {
  const x = { n: 1, quote: '本班免考', reason: '缺少本班考试安排' }
  const a = await auditExplanation(fake(() => ({ ok: [], errors: [], uncertain: [x] })), x.quote, ctx)
  assert.equal(a.status, 'uncertain'); assert.equal(a.uncertain[0].reason, x.reason)
  const b = await auditExplanation(fake(() => ({ ok: [], errors: [{ n: 2, quote: '2=1', reason: '等式错误', correction: '2≠1' }], uncertain: [x] })), '本班免考。2=1。', ctx)
  assert.equal(b.status, 'error'); assert.equal(b.uncertain.length, 1)
})

test('存图不全时保留拿不准，同一原文的不同错误能分别返回', async () => {
  const plot = '```plot\n{"plotVersion":1,"caption":"缺数据"}\n```'
  assert.equal((await auditExplanation(accept, plot, { course: '自编课' })).status, 'uncertain')
  const raw = { ok: [], uncertain: [], errors: ['温度为 0 ℃。', '压力为 1 atm。'].map(correction =>
    ({ n: 1, quote: '两个条件都成立', reason: '条件未满足', correction })) }
  assert.equal((await auditExplanation(fake(() => raw), '两个条件都成立。', { course: '自编课' })).errors.length, 2)
})
