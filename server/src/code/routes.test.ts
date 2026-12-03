import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { setup } from '../test-helpers.ts'
import { insertPoint } from '../repo.ts'

test('按题号试跑和判分覆盖读输出、填空、函数和完整程序', async t => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const post = (path: string, body: unknown, status = 200) => s.client.json('POST', '/api/code/' + path, status, { json: body })
  const families = await s.client.json('GET', '/api/code/families', 200)
  assert.equal(families.families.length, 8)
  const read = await post('variant', { family: 'series_sum', language: 'c', seed: 14 })
  assert.equal(read.kind, 'output')
  assert.ok(!('reference' in read) && !('inputs' in read))
  const [n, a, d] = read.sampleInput.trim().split(/\s+/).map(Number)
  const expected = [n * (2 * a + d * (n - 1)) / 2, a + n * d]
  assert.equal((await post('run', { questionId: read.questionId })).stdout.trim(), expected.join('\n'))
  assert.equal((await post('grade', { questionId: read.questionId, answer: expected.join(' \r\n\t') })).passed, 1)
  assert.equal((await post('grade', { questionId: read.questionId, answer: expected.join(' ') })).correct, false)
  const fill = { questionId: 'code:python:factorial:5', answer: ['1', 'i'] }
  assert.equal((await post('grade', fill)).passed, 4)
  assert.equal((await post('run', { ...fill, input: '5' })).stdout, '120\n')
  const bad = await post('grade', { ...fill, answer: ['1', '1'] })
  assert.equal(bad.passed, 2)
  assert.equal(bad.firstFailure.index, 1)
  assert.ok(Number(bad.firstFailure.expected.trim()) > 1)
  assert.equal(bad.firstFailure.stdout, '1\n')
  await post('grade', { ...fill, answer: ['1'] }, 400)
  const fn = { questionId: 'code:c:digit_sum:4', answer: 'int digit_sum(int n){return n<10?n:n%10+digit_sum(n/10);}' }
  assert.equal((await post('grade', fn)).passed, 5)
  assert.equal((await post('run', { ...fn, input: '1212' })).stdout, '6\n')
  const program = await post('grade', { questionId: 'code:python:bubble_sort:13',
    answer: 'input()\nprint(*sorted(map(int, input().split())))' })
  assert.equal(program.correct, true)
  assert.equal(program.firstFailure, null)
  const syntax = await post('grade', { ...fn, answer: 'int digit_sum(int n){\nreturn + ;\n}' })
  assert.equal(syntax.firstFailure.status, 'syntax')
  assert.equal(syntax.firstFailure.line, 2)
})

test('自带用例报告首个失败，错误、空用例、超大输入、伪造答案和未登录请求有明确结果', async t => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const post = (path: string, body: unknown, status = 200) => s.client.json('POST', '/api/code/' + path, status, { json: body })
  const custom = { language: 'python', code: 'print(int(input()) ** 2)', cases: [
    { input: '-3', expected: '9' }, { input: '2', expected: '5' }, { input: '3', expected: '9' }] }
  const grade = await post('grade', custom)
  assert.equal(grade.passed, 2)
  assert.deepEqual([grade.firstFailure.index, grade.firstFailure.input, grade.firstFailure.expected, grade.firstFailure.stdout], [2, '2', '5', '4\n'])
  await post('grade', { ...custom, cases: [] }, 400)
  await post('grade', { ...custom, cases: Array(9).fill(custom.cases[0]) }, 400)
  await post('grade', { ...custom, record: {} }, 400)
  await post('grade', { questionId: 'code:c:prime:2', answer: '', cases: custom.cases }, 400)
  await post('run', { language: 'python', code: 'print(1)', input: '汉'.repeat(3000) }, 400)
  await post('run', { language: 'js', code: '1' }, 400)
  await post('run', { language: 'python', code: 'a'.repeat(24577) }, 400)
  await post('grade', { questionId: 'code:c:unknown:0', answer: '0' }, 404)
  assert.equal((await s.client.post('/api/code/run', { language: 'c', code: 'int main(){}' }, { noCookie: true })).status, 401)
  const runtime = await post('grade', { language: 'python', code: 'n = 0\nprint(3/n)', cases: [{ input: '', expected: '' }] })
  assert.equal(runtime.correct, false)
  assert.equal(runtime.firstFailure.line, 2)
  assert.match(runtime.firstFailure.message, /除数/)
})

test('只有正式判分写入当前课程，重发或同时重发一次提交只更新一次掌握度', async t => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const c = await s.client.createCourse('Python 程序设计')
  const pid = 'loops'
  insertPoint(s.handle.ctx.db, c.id, { id: pid, name: '循环结构', tier: 'key', origin: 'student', aliases: [], questionIds: [], slideRefs: [],
    stats: { papersHit: 0, papersTotal: 0, totalScore: 0, avgScorePerPaper: 0, responseTypes: [] } }, new Date().toISOString())
  const post = (path: string, body: unknown, status = 200) => s.client.json('POST', '/api/code/' + path, status, { json: body })
  const history = async () => (await s.client.json('GET', '/api/courses/' + c.id + '/attempts', 200)).attempts
  const base = { questionId: 'code:python:factorial:17', answer: ['1', 'i'] }
  await post('run', base)
  await post('grade', base)
  assert.deepEqual(await history(), [])
  const record = { courseId: c.id, pointId: pid, submissionId: randomUUID(), seconds: 12 }
  const saved = await Promise.all([post('grade', { ...base, record }), post('grade', { ...base, record })])
  assert.deepEqual(saved.map(r => r.recorded).sort(), [false, true])
  const rows = await history()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].grader, 'cas')
  assert.equal(rows[0].correct, true)
  assert.equal(rows[0].novel, true)
  assert.equal(rows[0].input, '1\ni')
  assert.equal(rows[0].confidenceDefault, true)
  const state = await s.client.json('GET', '/api/courses/' + c.id + '/mastery', 200)
  assert.equal(state.states[0].pointId, pid)
  await post('grade', { ...base, answer: ['1', '2'], record }, 409)
  const wrong = await post('grade', { ...base, answer: ['1', '2'], record: { ...record, submissionId: randomUUID() } })
  assert.equal(wrong.correct, false)
  assert.equal((await history())[0].novel, false)
  const unsupported = await post('grade', { ...base, answer: ['int("21"[::-1])', 'i'], record: { ...record, submissionId: randomUUID() } })
  assert.equal(unsupported.recorded, false)
  await post('grade', { ...base, record: { ...record, pointId: 'missing' } }, 404)
  assert.equal((await history()).length, 2)
})

test('第三份同时运行的程序得到稍后重试提示，两个位置运行完会释放', async t => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const run = () => s.client.post('/api/code/run', { language: 'python', code: 'print(7)' })
  const responses = await Promise.all([run(), run(), run()])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 200, 429])
  assert.equal((await run()).status, 200)
})
