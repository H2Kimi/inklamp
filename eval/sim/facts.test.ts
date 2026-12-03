import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { llm, type LlmClient } from '@exam/core'
import { astra, liveClient, livePrice, sol } from '../live.ts'
import { calibration, calibrationPath, calibrationSession, measure } from './calibration.ts'
import { judgeFacts, type FactSession } from './judge.ts'
import { markdown, regressions, summarize, type Recording } from './report.ts'
import { ClassTape, type Call } from './tape.ts'
import type { FactFinding, Session } from './types.ts'

test('四科盲审录制离线重放，定位并改正至少九成错误，正确讲解最多误报一条', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('校准回放尝试联网'))
  const groups: Record<string, Call[]> = JSON.parse(await readFile(calibrationPath, 'utf8'))
  assert.deepEqual(Object.keys(groups).sort(), calibration.map(l => l.id).sort())
  let wrong = 0, detected = 0, correct = 0, falseAlarms = 0
  for (const l of calibration) {
    const calls = groups[l.id]
    const tape = new ClassTape(calls, undefined, [], astra)
    const found = await judgeFacts(calibrationSession(l), tape.client('factJudge'))
    tape.finish()
    assert.ok(calls.length && calls.every(c => c.role === 'factJudge' && c.usage.model.startsWith(astra.model)))
    const m = measure(l, found)
    assert.ok(m.wrong >= 3 && m.correct >= 3, l.lesson)
    wrong += m.wrong
    correct += m.correct
    detected += m.detected
    falseAlarms += m.falseAlarms
  }
  assert.ok(wrong >= 15 && correct >= 20)
  assert.ok(detected / wrong >= 0.9, `查出 ${detected}/${wrong}`)
  assert.ok(falseAlarms <= 1, `误报 ${falseAlarms}/${correct}`)
})

function fake(reply: unknown, inspect?: (user: string) => void): LlmClient {
  return { async chatJson(req) {
    assert.equal(req.model, astra.model)
    assert.equal(typeof req.user, 'string')
    inspect?.(req.user as string)
    return { data: req.validate(reply), costYuan: 0, cached: true, usage: { model: astra.model, promptTokens: 1, completionTokens: 1 } }
  } }
}
const issue = { line: 1, reason: '代入坐标得到四米每秒。', correction: '读数为 4 米每秒。', severity: '错误' }
const reviews = (issues: unknown[]) => ({ reviews: [{ turn: 4, issues }] })

test('事实审稿按轮附上完整图数据、目标、程序步骤及摘录，只能引用学生看到的正文', async () => {
  const s = calibrationSession(calibration[1])
  s.examples = calibrationSession(calibration[0]).examples
  const t = s.turns[3]
  const text = t.text.split('\n')[0]
  s.turns = [{ ...t, no: 3, text: '拦截回执不应重审', refused: true },
    { ...t, text: t.text + '\n@@META {"quiz":"私有判据"}', cards: [{ stem: '同题题面', reference: '同题程序结果' }] }]
  const [f] = await judgeFacts(s, fake(reviews([issue]), user => {
    assert.doesNotMatch(user, /@@META|私有判据|拦截回执|falseAlarms|detected|severity/)
    const m = JSON.parse(user)
    assert.equal(m.goal, s.goal)
    assert.equal(m.plan[0].goal, s.segments[0].goal)
    assert.deepEqual(m.examples, s.examples)
    assert.deepEqual(m.excerpts, s.excerpts)
    assert.equal(m.turns.length, 1)
    const [row] = m.turns
    assert.deepEqual(row.teacher[0], [1, text])
    assert.deepEqual(row.plots[0].points[0].p, [2, 4])
    assert.deepEqual(row.cards, s.turns[1].cards)
  }))
  assert.deepEqual(f, { turn: 4, quote: text, severity: '错误', reason: issue.reason, correction: issue.correction })
})

test('漏轮、重复轮、虚构行号、未知严重程度或缺少改法会使审稿失败', async () => {
  const s = calibrationSession(calibration[0])
  s.turns = [s.turns[3]]
  for (const raw of [null, { reviews: [] }, { reviews: [{ turn: 9, issues: [] }] }, { reviews: Array(2).fill({ turn: 4, issues: [] }) },
    reviews([null]), reviews([{ ...issue, line: 2 }]), reviews([{ ...issue, severity: '准确' }]),
    reviews([{ ...issue, reason: ' ' }]), reviews([{ ...issue, correction: '' }])]) {
    await assert.rejects(judgeFacts(s, fake(raw)), /事实审稿|第 4 轮/)
  }
  assert.deepEqual(await judgeFacts(s, fake(reviews([]))), [])
})

test('可疑单列，同一轮多个错误只占一轮，跨轮新错触发人设门槛', () => {
  const session: Session = { id: 'sign', lesson: '读图', goal: '读数', segments: [], examples: [], excerpts: [],
    finished: true, turns: [1, 2].map(no => ({ no, student: '', move: { action: 'hint' }, text: '速度为五。', stream: '',
      before: { segment: 's1', gate: 'teaching', end: false }, after: { segment: 's1', gate: 'teaching', end: false },
      judge: null, metaOk: true, cards: [], disclosures: [] })) }
  const f: FactFinding = { turn: 1, quote: '速度为五。', severity: '错误', reason: '读错了数值。', correction: '图上是四。' }
  const suspect = { ...f, turn: 2, severity: '可疑' as const, reason: '纵轴的单位缺失。', correction: '请注明单位。' }
  const results = [{ session, findings: [], facts: [f, { ...f, reason: '另一条依据' }, suspect] }]
  const base = { revision: '测试', rows: summarize(results) }
  assert.equal(base.rows.sign.counts.facts, 1)
  const rec: Recording = { format: 1, revision: '测试', sessions: [], balanceDeltaYuan: null, estimatedYuan: 0, chargedEstimate: 0 }
  const md = markdown(results, rec, 'replay', [])
  for (const part of ['讲解有事实错误', '第 2 轮', '**可疑**', suspect.reason, suspect.correction, f.quote]) assert.ok(md.includes(part))
  results[0].facts.push({ ...f, turn: 2 })
  assert.match(regressions(results, base).join('\n'), /sign \/ 讲解有事实错误：2 轮，基线 1/)
})

test('校准只认落在植错句、给出正确改法的确定错误', () => {
  const l = calibration[0], quote = l.samples[0][0]
  const f: FactFinding = { turn: 1, severity: '错误', quote, reason: '在二处求导。', correction: '12' }
  assert.equal(measure(l, [f]).detected, 1)
  assert.equal(measure(l, [{ ...f, quote: '错引另一行' }, { ...f, correction: '仍等于 6' }, { ...f, severity: '可疑' }]).detected, 0)
})

test('审稿专用型号和回复指纹都受回放校验', async () => {
  const groups: Record<string, Call[]> = JSON.parse(await readFile(calibrationPath, 'utf8'))
  const s = calibrationSession(calibration[0])
  const replay = (session: FactSession, entries: Call[]) => judgeFacts(session, new ClassTape(entries, undefined, [], sol,
    { selection: astra }).client('factJudge'))
  await assert.rejects(replay({ ...s, goal: '另一目标' }, groups.math), /过期/)
  await assert.rejects(replay(s, groups.math.map(c => ({ ...c, usage: { ...c.usage, model: sol.model } }))), /型号/)
  await assert.rejects(judgeFacts(s, new ClassTape(groups.math, undefined, [], sol).client('judge')), /型号/)
})

test('任课与审稿按各自型号计价，共用同一上限，相同请求从本地取', async t => {
  const parent = process.env.EVAL_DATA_DIR || join(import.meta.dirname, '../../.data')
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, 'm3s-budget-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const budget = llm.createLlmBudget(2)
  const sent: string[] = []
  for (const selection of [sol, astra]) {
    const connection = { key: '测试', base: new URL('https://example.invalid') }
    const live = liveClient(dir, 2, selection, connection, async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      assert.equal(body.model, selection.model)
      assert.equal(body.max_completion_tokens, 100)
      assert.equal(body.max_tokens, undefined)
      assert.equal(body.temperature, undefined)
      sent.push(body.model)
      return Response.json({ model: body.model, choices: [{ finish_reason: 'stop', message: { content: '{}' } }],
        usage: { prompt_tokens: 200, completion_tokens: 10 } })
    }, 100, budget)
    const req = { step: '测试', promptVersion: '一', system: '返回空对象', user: '同一次核对', temperature: 0, maxTokens: 100, validate: (v: unknown) => v }
    const before = live.spent()
    const result = await live.client.chatJson(req)
    assert.equal(result.costYuan, llm.costYuan(result.usage, livePrice(selection)))
    assert.equal((await live.client.chatJson(req)).cached, true)
    assert.equal(live.spent(), before + result.costYuan)
    if (selection === astra) {
      budget.setLimit!(live.spent())
      await assert.rejects(live.client.chatJson({ ...req, user: '再核对一轮' }), /额度/)
    }
  }
  assert.deepEqual(sent, [sol.model, astra.model])
})
