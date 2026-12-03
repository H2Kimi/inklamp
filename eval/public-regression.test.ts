import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extract, llm } from '@exam/core'
import { guardCharge, LIMIT } from './live.ts'
import { emptyRecording, Tape, MODEL, MAX_OUTPUT } from './tape.ts'
import { metadata, namedNumber, groundedFrequency, edits, photoText, tutorMode } from './scoring.ts'
import { run } from './run.ts'
import { regressions } from './config.ts'
import { groups, mergePapers, papers, grading } from './datasets/cases.ts'
import questions from './datasets/questions.json' with { type: 'json' }

const request = { step: '试问', promptVersion: 'v1', system: '按题回答', user: '公开题面', validate: Number }

test('现场只保存约定字段，回放用当前校验器处理原始回复，图片按字节辨认', async t => {
  const parent = fileURLToPath(new URL('../.data', import.meta.url))
  await mkdir(parent, { recursive: true })
  const cacheDir = await mkdtemp(join(parent, 'm2r-unit-'))
  t.after(() => rm(cacheDir, { recursive: true, force: true }))
  const credential = '仅供测试的虚构凭证'
  let calls = 0
  const client = llm.createLlmClient({ apiKey: credential, baseUrl: 'https://example.invalid', cacheDir, fetchImpl: async () => {
    calls++
    return Response.json({ id: '无需公开的请求编号', choices: [{ message: { content: '{"n":3}', reasoning_content: '无需公开的思考过程' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 50, completion_tokens: 11 }, model: MODEL })
  } })
  const data = emptyRecording(), recording = new Tape(data, client)
  const image = Buffer.from('排版图的原始字节').toString('base64')
  const req = { ...request, user: [{ type: 'image' as const, mime: 'image/jpeg', base64: image }],
    validate: (x: unknown) => (x as { n: number }).n }
  assert.equal((await recording.forCase('手写').chatJson(req)).data, 3)
  recording.finish()
  const serialized = JSON.stringify(data)
  for (const s of [credential, image, '无需公开', 'Authorization', 'reasoning_content']) assert.ok(!serialized.includes(s))
  const play = new Tape(JSON.parse(serialized))
  const response = await play.forCase('手写').chatJson({ ...req, validate: x => req.validate(x) * 2 })
  assert.equal(response.data, 6)
  assert.equal(response.costYuan, 0)
  play.finish()
  assert.equal(calls, 1)
  const stale = new Tape(data).forCase('手写')
  await assert.rejects(stale.chatJson({ ...req, user: [{ ...req.user[0], base64: Buffer.from('不同图').toString('base64') }] }), /录制过期.*重新录制/)
  for (const patch of [{ promptVersion: 'v2' }, { user: '改了题面' }, { system: '忘升版本也要发现' }, { temperature: 0.6 }]) {
    await assert.rejects(new Tape(data).forCase('手写').chatJson({ ...req, ...patch }), /录制过期/)
  }
  assert.throws(() => new Tape(data).finish(), /没有用完/)
})

test('分类器的默认笔记不会掩盖录制缺失', async () => {
  const tape = new Tape(emptyRecording())
  const role = await extract.classifySource({ kind: 'txt', fileName: '甲.txt', pages: [
    { page: 1, text: '今天才想通', charCount: 5, garbled: false, needsVision: false },
  ] }, tape.forCase('记录'))
  assert.equal(role, 'notes')
  assert.throws(() => tape.finish(), /录制过期/)
})

test('按最坏输入与输出预留，花满、未计价模型、超长输出都不能发送', () => {
  const req = { model: MODEL, messages: ['公开文字'], max_tokens: MAX_OUTPUT }
  assert.doesNotThrow(() => guardCharge(0, JSON.stringify(req)))
  assert.throws(() => guardCharge(LIMIT - 0.001, JSON.stringify(req)), /上限/)
  assert.throws(() => guardCharge(0, JSON.stringify({ ...req, max_tokens: MAX_OUTPUT + 1 })))
  assert.throws(() => guardCharge(0, JSON.stringify({ ...req, model: '未知型号' })))
})

test('门槛兼顾方向、正负偏差、等于边界和缺失数据', () => {
  const baseline = { mae: 0.2, maxError: 1, bias: -0.2, rubricAccuracy: 1, samples: 5, recordedYuan: 0.01, recordedMs: 10000 }
  assert.deepEqual(regressions('grade', { ...baseline, mae: 0.6, bias: 0.6 }, baseline), [])
  assert.equal(regressions('grade', { ...baseline, mae: 0.61, bias: -0.61, samples: 4 }, baseline).length, 3)
  assert.equal(regressions('grade', { ...baseline, maxError: NaN }, baseline).length, 1)
  assert.equal(regressions('grade', { ...baseline, recordedMs: 25001, recordedYuan: 0.026 }, baseline).length, 2)
  assert.ok(regressions('grade', {}, {}).length)
})

test('课堂分开检查宽松解析和严格的最后一行，并核对算式里的错误', () => {
  const meta = '@@META {"judge":null,"refs":[],"cites":[],"options":[],"advance":false,"end":false,"check":false,"remember":null,"openQuestion":null}'
  assert.equal(metadata('正文\n' + meta, true).format, true)
  for (const text of ['正文 ' + meta, '正文\n' + meta + '\n尾注', '正文\n@@META {}', '正文']) assert.equal(metadata(text, true).format, false)
  assert.equal(metadata('正文\n@@META {}', true).parsed, true)
  const values = { p: 8, q: -3, D: 11 }
  const good = '主对角 $p=2\\times4=8$\n副对角 $q=1\\times(-3)=-3$\n行列式 $D=p-q=8-(-3)=11$。'
  assert.ok(Object.keys(values).every(k => namedNumber(good, k, values)))
  assert.ok(Object.keys(values).every(k => namedNumber('- $p=8$\n- $q=-3$\n- $D=11$\n也可写作 **$D=p-q$**。', k, values)))
  assert.equal(namedNumber('D=p-q', 'D', values), false)
  assert.equal(namedNumber('D=11。D=p+q', 'D', values), false)
  for (const s of ['在第 11 页，D=10', 'D=11。再看 D=10', 'D=8-3=11']) assert.equal(namedNumber(s, 'D', values), false)
  assert.equal(groundedFrequency('没有往年卷，无法判断具体考过几次。'), true)
  for (const s of ['往年考过三次', '没有往年卷，不过每年都考。', '没有往年卷，去年出过 2 次。', '我们没有往年卷但历年常出这道题。', '还可以这样算。']) assert.equal(groundedFrequency(s), false)
})

test('助教引导留下下一步，直接讲要在答案行给出正确结论', () => {
  assert.equal(tutorMode('对角线的两项该如何运算？先把式子写出来。', 'guide', -2), true)
  assert.equal(tutorMode('答案是 -2。怎么算？', 'guide', -2), false)
  assert.equal(tutorMode('先想清楚。', 'guide', -2), false)
  assert.equal(tutorMode('两项相减。\n答案：$11$', 'explain', 11), true)
  assert.equal(tutorMode('两项相减。\n答案：5。请翻到第 11 页', 'explain', 11), false)
})

test('照片字符比对保留正负号、漏字和额外文字', () => {
  assert.equal(photoText('已知 $a = −3$'), photoText('已知a=-3'))
  assert.equal(edits(photoText('−3'), photoText('3')), 1)
  assert.equal(edits('一二三', '一二三四五'), 2)
})

test('金标准覆盖全部归并题，判分标注能落到每个要点，卷面分值可对回原题', () => {
  assert.deepEqual(groups.flatMap(g => g.ids).sort(), mergePapers.flat().sort())
  const ids = new Set(questions.map(q => q.id))
  assert.equal(new Set(questions.map(q => q.pack)).size, 5)
  assert.equal(ids.size, questions.length)
  assert.ok(mergePapers.flat().every(id => ids.has(id)))
  for (const p of papers) {
    assert.ok(p.items.every(q => ids.has(q.id)))
    assert.equal(p.items.reduce((s, q) => s + q.score, 0), p.total)
  }
  for (const task of grading) {
    assert.ok(ids.has(task.question))
    for (const a of task.answers) {
      assert.equal(a.human.length, task.rubric.length)
      assert.ok(a.human.every((v, i) => v >= 0 && v <= task.rubric[i].score))
    }
  }
})

test('运行入口对过期、缺录、指标退步返回失败并写报告，回放保护基线', async t => {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const source = fileURLToPath(new URL('./', import.meta.url))
  const parent = join(source, '../.data')
  await mkdir(parent, { recursive: true })
  const work = await mkdtemp(join(parent, 'm2r-gates-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const dir = join(work, 'eval'), recorded = join(dir, 'recordings/classify.json')
  await mkdir(join(dir, 'recordings'), { recursive: true })
  await mkdir(join(dir, 'reports'))
  const basePath = join(dir, 'baseline.json')
  await copyFile(join(source, 'baseline.json'), basePath)
  const baseline = await readFile(basePath, 'utf8')
  const original = await readFile(join(source, 'recordings/classify.json'), 'utf8')
  // 输出使用临时目录；在这里改一份副本验证失败路径。
  const replay = () => run(['replay', '--step', 'classify'], dir)
  const report = async (failed = true) => {
    const [name] = (await readdir(join(dir, 'reports'))).filter(n => n.endsWith('.json') && n.endsWith('.failed.json') === failed)
    return JSON.parse(await readFile(join(dir, 'reports', name), 'utf8'))
  }
  await writeFile(recorded, original)
  const initial = await replay()
  assert.equal(initial, 0, initial ? (await report()).errors.join('；') : undefined)
  assert.equal((await report(false)).spentYuan, 0)
  const changed = JSON.parse(original)
  changed.calls[0].request.version += '-旧版'
  await writeFile(recorded, JSON.stringify(changed))
  assert.equal(await replay(), 1)
  assert.match((await report()).errors.join(' '), /录制过期.*重新录制/)
  const regressed = JSON.parse(original)
  regressed.calls[0].response = { role: 'slides' }
  await writeFile(recorded, JSON.stringify(regressed))
  assert.equal(await replay(), 1)
  assert.match((await report()).errors.join(' '), /类型准确率.*超出容差/)
  await rm(recorded)
  assert.equal(await replay(), 1)
  assert.match((await report()).errors.join(' '), /录制缺失.*重新录制/)
  assert.equal(await readFile(basePath, 'utf8'), baseline)
})
