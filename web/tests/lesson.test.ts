// 课堂页的纯函数（components/lesson/labels.ts）。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LessonFinishWritten, MemPayload } from '../src/api/lesson.ts'
import {
  MEMORY_KIND_LABEL, answerOrAsk, legacySessionKey, liveWritten, memoryCounts, sessionKey,
} from '../src/components/lesson/labels.ts'

const tutor = (text: string, options: string[] = []) => ({ text, meta: { refs: [], cites: [], judge: null, advance: false, end: false, check: false, options, openQuestion: null, remember: null } })

test('answerOrAsk：老师在等回答时，「可以，…」是回答', () => {
  const last = tutor('先看第一步。\n\n你能自己先试一下吗？')
  assert.equal(answerOrAsk('可以，第一步先把 A 化成行阶梯形，秩是 3', last), 'answer')
  assert.equal(answerOrAsk('2', last), 'answer')
})

test('answerOrAsk：一开口就是在问的，照样算提问', () => {
  const last = tutor('你能自己先试一下吗？')
  assert.equal(answerOrAsk('能不能再举一个三阶矩阵的例子', last), 'ask')
  assert.equal(answerOrAsk('可不可以先讲秩的定义', last), 'ask')
  assert.equal(answerOrAsk('为什么要化成行阶梯形', last), 'ask')
})

test('answerOrAsk：老师没在提问时打了问号算提问；有快捷回答时算老师在等回答', () => {
  assert.equal(answerOrAsk('那秩和行列式有关系吗？', tutor('这一段讲完了。')), 'ask')
  assert.equal(answerOrAsk('是 3 吗？', tutor('这一段讲完了。', ['是 3', '是 2'])), 'answer')
  assert.equal(answerOrAsk('随便说点', undefined), 'ask')
})

test('会话 id 按「课程 + 课」记', () => {
  assert.equal(sessionKey('crs_a', 'les_1'), 'ecw.lesson.session.crs_a.les_1')
  assert.notEqual(sessionKey('crs_a', 'les_1'), sessionKey('crs_b', 'les_1'))
  assert.equal(legacySessionKey('les_1'), 'ecw.lesson.session.les_1')
})

test('clip_view 有中文标签', () => {
  assert.equal(MEMORY_KIND_LABEL.clip_view, '看过的片段')
  // 界面上不出现「偏好」「记号」「课堂记录」这类分类名
  for (const v of Object.values(MEMORY_KIND_LABEL)) assert.doesNotMatch(v, /偏好|记号|课堂记录|易错点/)
})

const at = '2026-12-01T00:00:00.000Z'
const mem = (over: Partial<MemPayload> = {}): MemPayload => ({ lessonLogs: [], facts: [], questions: [], mastery: [], ...over })
const written: LessonFinishWritten = {
  log: { id: 'log_1', summary: ['要点一', '要点二'], performance: '表现' },
  facts: [
    { id: 'fact_1', kind: 'misconception', text: '写成 3，符号弄反' },
    { id: 'fact_2', kind: 'note', text: '笔记' },
  ],
  questions: [{ id: 'q_1', text: '为什么' }],
  answered: [],
  taughtPointIds: [],
  costYuan: 0.006,
}

test('liveWritten：在「全部记忆」里改过的显示新文字，删掉的不再显示', () => {
  const m = mem({
    lessonLogs: [{ id: 'log_1', lessonId: 'les_6', sessionId: 'ses_1', summary: ['要点一（改过）'], performance: null, createdAt: at, updatedAt: at }],
    facts: [{ id: 'fact_1', kind: 'misconception', text: '加减时要看清符号（我改过）', source: 'student', sourceKind: 'lesson', lessonId: 'les_6', pointIds: [], createdAt: at, updatedAt: at }],
    questions: [],
  })
  const w = liveWritten(written, m)
  assert.deepEqual(w.log, { id: 'log_1', summary: ['要点一（改过）'], performance: null })
  assert.deepEqual(w.facts, [{ id: 'fact_1', kind: 'misconception', text: '加减时要看清符号（我改过）' }])
  assert.deepEqual(w.questions, [])
  assert.equal(w.costYuan, 0.006)
})

test('liveWritten：记忆还没取到时原样显示；整条课堂记录删掉了就没有记录', () => {
  assert.equal(liveWritten(written, undefined), written)
  assert.equal(liveWritten(written, mem()).log, null)
})

test('memoryCounts：只读的做题情况和看过的片段算进总数，不算进能清空的', () => {
  const m = mem({
    mastery: [{ id: 'mastery:kp_1', pointId: 'kp_1', pointName: '秩', total: 2, wrong: 1, lastAt: at, lastCorrect: false, phase: 'learning', text: '…' }],
    clipViews: [{ id: 'clip_view:1', clipId: 'clip_1', lessonId: 'les_4', segmentKey: 's3', upName: 'X', pointIds: ['kp_1'], correct: 2, wrong: 0, at, text: '看了 X 讲的『秩』后，复测做对 2 次' }],
  })
  assert.deepEqual(memoryCounts(m), { editable: 0, total: 2 })
  assert.deepEqual(memoryCounts(mem()), { editable: 0, total: 0 })
})

test('检查题的输入类型：新母题里矩阵、数值类用对应的输入，其余按文字', async () => {
  const { familyAnswerType } = await import('../src/components/lesson/labels.ts')
  assert.equal(familyAnswerType('inverse_matrix'), 'matrix')
  assert.equal(familyAnswerType('determinant'), 'scalar')
  assert.equal(familyAnswerType('matrix_rank'), 'scalar')
  assert.equal(familyAnswerType('bayes'), 'text')
  assert.equal(familyAnswerType('不存在的母题'), 'text')
})

test('文字答案的母题按母题给写法提示（高数、方程组、概率），不认识的退回按类型', async () => {
  const { inputHint } = await import('../src/components/learn/labels.ts')
  assert.match(inputHint('text', 'indefinite_integral').rule, /\+C/)
  assert.match(inputHint('text', 'derivative').placeholder, /e\^x/)
  assert.match(inputHint('text', 'bayes').rule, /概率/)
  assert.deepEqual(inputHint('text', '不存在的母题'), { placeholder: '', rule: '' })
  assert.match(inputHint('matrix', 'inverse_matrix').rule, /分号/)
})

test('高数（下）和大学物理的写法提示', async () => {
  const { inputHint } = await import('../src/components/learn/labels.ts')
  assert.match(inputHint('text', 'power_series_interval').rule, /半径/)
  assert.match(inputHint('text', 'second_order_ode').rule, /C1/)
  assert.match(inputHint('text', 'lorentz_orbit').rule, /单位/)
  assert.match(inputHint('text', 'ideal_gas').placeholder, /mA|V/)
})

test('计算机与会计步骤题的写法提示', async () => {
  const { inputHint } = await import('../src/components/learn/labels.ts')
  assert.match(inputHint('text', 'subnet_address').rule, /广播地址/)
  assert.match(inputHint('text', 'page_lru').placeholder, /^例：/)
  assert.match(inputHint('text', 'banker_sequence').placeholder, /P2/)
})

test('经济学原理母题的写法提示', async () => {
  const { inputHint } = await import('../src/components/learn/labels.ts')
  assert.match(inputHint('text', 'econ_point_elasticity').rule, /弹性/)
  assert.match(inputHint('text', 'econ_arc_elasticity').placeholder, /^例：/)
})
