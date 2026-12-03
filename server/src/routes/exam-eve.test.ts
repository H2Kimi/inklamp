import assert from 'node:assert/strict'
import test from 'node:test'
import { math, type ExamPoint, type Paper, type Question } from '@exam/core'
import { examRetests } from '@exam/core/learner/exam-eve.ts'
import { exampleSeed } from '@exam/core/sheets/index.ts'
import { PUBLIC_SOURCE } from '../public-courses/format.ts'
import { addOverride, insertAssignment, insertPoint, savePaper, setMeta } from '../repo.ts'
import { solutionKey, type Solution } from '../solutions.ts'
import { setup } from '../test-helpers.ts'
import { checkedSteps, eveSummary, firstStepExample } from './exam-eve.ts'

const point = (name: string, tier: ExamPoint['tier'] = 'must'): ExamPoint => ({
  id: name, name, tier, aliases: [], origin: 'student', questionIds: [], slideRefs: [],
  stats: { papersHit: 1, papersTotal: 1, totalScore: 6, avgScorePerPaper: 6, responseTypes: ['short_text'] },
})
const q: Question = { id: '自编', paperId: '卷', section: '简答', no: 1, score: 6, displayType: '简答',
  stimulus: 'none', response: 'short_text', stem: '如何判断两张表是否能按学号对应？', srcBlockIds: [], grading: { strategy: 'self' },
  answer: { source: 'teacher', content: '先比较两表的学号。', confidence: 1 } }
const paper: Paper = { id: '卷', sourceId: '资料', kind: 'final', header: {}, questions: [q], scoreCheck: { expected: 6, actual: 6, ok: true } }
const checked: Solution = { by: 'answer', source: 'teacher', steps: [], answer: '可以对应', text: '1. 先找出两张表的学号列。\n2. 再检查学号是否重复。\n答案：可以对应' }

test('三件事按本课统计，去掉已纠正的错题；顽固排在更近的待复测题之前', () => {
  const items = ([
    ['甲', '新', 'pending', '2026-12-04'], ['乙', '别的课', 'stuck', '2026-12-04'], ['甲', '已会', 'fixed', '2026-12-03'],
    ['甲', '旧顽固', 'stuck', '2026-12-01'], ['甲', '新顽固', 'stuck', '2026-12-02'],
  ] as const).map(([courseId, questionId, status, lastAt]) => ({ courseId, questionId, status, lastAt }))
  const points = [point('一'), point('二', 'key'), point('三', 'low'), point('四', 'none')]
  assert.deepEqual(examRetests(items, '甲').map(m => m.questionId), ['新顽固', '旧顽固', '新'])
  assert.deepEqual(eveSummary('甲', items, points, null), {
    retest: { count: 3, stuck: 2, minutes: 9 }, sheet: { kind: 'sheet', count: 2, minutes: 4 }, firstSteps: { count: 1, minutes: 1 },
  })
  for (const form of ['half', 'open'] as const) assert.deepEqual(eveSummary('乙', [], points, form).sheet, { kind: 'onepage', count: 3, minutes: 3 })
  assert.deepEqual(eveSummary('甲', [], [], 'closed').retest, { count: 0, stuck: 0, minutes: 0 })
})

test('认出母题，题干、第一步和其余步骤都来自同一个程序种子', () => {
  const p = point('矩阵方程')
  const res = firstStepExample('课', p, [{ q, paper }], () => assert.fail('不该读取另一道题的步骤'))
  const ex = math.exampleSteps('matrix_equation', exampleSeed('课', p.id, 'matrix_equation'))
  assert.deepEqual(res, { source: 'program', origin: '程序核算', stem: ex.stem, steps: ex.steps, answer: ex.answerContent })
})

test('已核对的往年题逐步取原文，保留公式续行，选项和题干来自同一道题', () => {
  const example = firstStepExample('课', point('对应关系'), [{ q, paper }], () => checked)
  assert.equal(example?.source, 'checked')
  assert.equal(example.stem, q.stem)
  assert.deepEqual(example.steps, ['先找出两张表的学号列。', '再检查学号是否重复。'])
  assert.deepEqual(checkedSteps({ ...checked, text: '第一步：列出\n$$\na+b\n$$\n第二步：代入。' }), ['列出\n$$\na+b\n$$', '代入。'])
})

test('旧答案栏只取明确的解法，保留小数和公式，不把最后答案再当步骤', () => {
  for (const text of ['1.5', '(1) B\n(2) C', '解：B', '解：$x=3$', '用于区分两组观测数据。']) {
    assert.deepEqual(checkedSteps({ ...checked, text, answer: text }), [])
  }
  const text = '解法：先以 $1.5$ 为界分组。再逐一比较。答案：第二组'
  const ex = firstStepExample('课', point('对应关系'), [{ q, paper }], () => ({ ...checked, text, answer: text }))
  assert.deepEqual(ex?.steps, ['先以 $1.5$ 为界分组。', '再逐一比较。'])
  assert.equal(ex.answer, '第二组')
  assert.deepEqual(checkedSteps({ ...checked, text: '第一步：列出样本。第二步：比较。' }), ['列出样本。', '比较。'])
  assert.deepEqual(checkedSteps({ ...checked, text: '1. 先列出样本 2. 再比较。' }), ['先列出样本', '再比较。'])
})

test('单次模型、两次模型一致、只有答案、未核对的题面和已移除的来源均不能当成解法', () => {
  const p = point('对应关系')
  const model: Solution = { by: 'model', text: '1. 一句未经核对的做法', costYuan: 0, createdAt: '' }
  assert.equal(firstStepExample('课', p, [{ q, paper }], () => model), null)
  assert.deepEqual(checkedSteps({ ...checked, answer: 'B', text: 'B' }), [])
  for (const source of ['ai_single', 'ai_consensus'] as const) {
    assert.equal(firstStepExample('课', p, [{ q: { ...q, answer: { ...q.answer!, source } }, paper }], () => checked), null)
  }
  assert.equal(firstStepExample('课', p, [{ q: { ...q, unreviewed: true }, paper }], () => checked), null)
  assert.equal(firstStepExample('课', p, [], () => checked), null)
  assert.equal(firstStepExample('课', p, [{ q, paper: { ...paper, sourceRole: 'exercises' } }], () => checked), null)
})

test('从真实库读核对过的往年题解答，排除后来缓存的模型解答和学生调低的考点', async t => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const c = await s.client.createCourse('自编表格练习')
  const db = s.handle.ctx.db
  const at = s.handle.ctx.now().toISOString()
  const p = point('比较记录')
  const question = { ...q, answer: { source: 'textbook' as const, content: checked.answer, confidence: 1 } }
  savePaper(db, c.id, { ...paper, questions: [question] }, at)
  insertPoint(db, c.id, p, at)
  insertAssignment(db, c.id, q.id, p.id)
  addOverride(db, c.id, { op: 'set_tier', pointId: p.id, tier: 'must' }, at)
  const save = (model: string) => setMeta(db, solutionKey(c.id, q.id),
    JSON.stringify({ v: 1, questionId: q.id, model, text: checked.text, createdAt: at, costYuan: 0 }))
  const read = async () => (await s.client.json('GET', '/api/courses/' + c.id + '/first-steps', 200)).points
  save(PUBLIC_SOURCE)
  const [row] = await read()
  assert.equal(row.example.source, 'checked')
  assert.equal(row.example.steps[0], '先找出两张表的学号列。')
  save('测试写手')
  assert.equal((await read())[0].example, null)
  addOverride(db, c.id, { op: 'set_tier', pointId: p.id, tier: 'low' }, at)
  assert.deepEqual(await read(), [])
})
