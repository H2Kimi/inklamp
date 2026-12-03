// 直接读取 M3-M 已入库的公共课题面和原判据，保留当时实际接受的题，避开同题被退回的早期草稿。
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchesKey } from '../../server/src/lessons/gate.ts'
import { checkOralQuiz, type OralQuiz } from '../../server/src/lessons/quiz.ts'

interface WalkIssue { kind: string; question: string; recordedKeys: string[]; lastAnswer: string; repeatedReceipts: number }
const report = JSON.parse(readFileSync(new URL('./summary.json', import.meta.url), 'utf8')) as {
  rounds: { courses: { lessons: { session: string; issues?: WalkIssue[] }[] }[] }[]
}
const cases = new Map(report.rounds[1].courses.flatMap(c => c.lessons.flatMap(l => {
  const issue = l.issues?.find(i => i.kind === '段内卡死')
  return issue ? [[l.session.slice(4), issue] as const] : []
})))
const calculations = {
  '9c100aea28c0': '1*3+2*(-1)+(-1)*2',
  '8e5c2cfde406': '(8-7)/(1-4+3)',
  'b6a0c0faa261': '2*1+3*1^2',
  '5c1c180b9705': 'pi*4^3/3',
  '10c8545fca7b': '(1-1)*pi*2^2',
  'c3bf18d2df2f': '-1/(1*2*3*4*5*6)',
  '87fd2f3d3edc': '3*2+4*1',
  'aaca11a2172e': '1+1',
  '7f8c8f694b05': '(4-1)/(4+3-1)',
  '82fcc692d8e6': '1-4/4',
  '7a302b4b1fe8': 'sqrt(3^2+2*(8-2)*5/2)',
  'f03c10ef6061': '0.5*(0.6+0.4)*(0.6*5/(0.6+0.4))^2',
  '188149d517ee': '6*pi/(3*pi)',
}
for (const [id, calculation] of Object.entries(calculations)) {
  test('走查口答复算 ' + id, () => {
    const i = cases.get(id)!
    assert.equal(i.repeatedReceipts, 10)
    const q: OralQuiz = { stem: i.question, answers: [...i.recordedKeys] }
    const expected = id === '7a302b4b1fe8' ? '√39' : i.lastAnswer
    assert.ok(checkOralQuiz(q) || matchesKey(q.answers, expected), '旧版无算式的错题须退回或纠正')
    q.answers = [...i.recordedKeys]
    q.calculation = calculation
    if (id === '8e5c2cfde406') return assert.match(checkOralQuiz(q)!, /有限实数/)
    const refused = checkOralQuiz(q)
    if (refused) {
      assert.match(refused, /与给定答案.*不符/)
      q.answers = [expected]
      assert.equal(checkOralQuiz(q), undefined, '按题意重出并给出正确判据后可用')
    }
    assert.ok(matchesKey(q.answers, expected))
    for (const wrong of i.recordedKeys) assert.equal(matchesKey(q.answers, wrong), false)
  })
}
for (const id of ['a4946e1ea9ea', 'a04dc58e2c3f']) {
  test('走查口答等价 ' + id, () => {
    const i = cases.get(id)!
    assert.ok(matchesKey(i.recordedKeys, i.lastAnswer))
  })
}
test('去掉括号不能改变并交范围，根式保留符号，术语照旧按文字核对', () => {
  assert.equal(matchesKey(['A∩(B∪C)'], 'A∩B∪C'), false)
  assert.equal(matchesKey(['√(7/3)'], '-√21/3'), false)
  assert.equal(matchesKey(['独立事件'], '不独立事件'), false)
})
test('整式、乘方和调换顺序的交并式可核对，括号范围仍生效', () => {
  assert.ok(matchesKey(['(x+y)^2'], 'x²+2xy+y²'))
  assert.equal(matchesKey(['x²'], 'x*2'), false)
  assert.ok(matchesKey(['2^3'], '4+4'))
  assert.ok(matchesKey(['A∩(B∪C)'], String.raw`(C\cup B)\cap A`))
})

test('本轮高数上第九节：把拐点代回二阶导数验零，零不能覆盖所求横坐标', () => {
  const q = { stem: '设 f(x)=x^3-6x^2+5，曲线 y=f(x) 的拐点横坐标是多少？只填一个数。', answers: ['2'], calculation: '6*2-12' }
  assert.match(checkOralQuiz(q)!, /算得 0.*与给定答案「2」不符/)
  assert.deepEqual(q.answers, ['2'])
  q.calculation = '12/6'
  assert.equal(checkOralQuiz(q), undefined)
})

test('本轮戊戌维新：识记天数有明示的起止日期，按史实所用的起讫口径复算', () => {
  const q = { stem: '光绪帝颁布「明定国是」诏书宣布变法，到慈禧发动政变变法结束，前后共多少天？（只答一个数）', answers: ['103', '103天'] }
  const evidence = '1898 年 6 月 11 日，光绪帝颁布「明定国是」诏书，宣布变法。到 9 月 21 日慈禧发动政变，变法结束，前后 103 天，所以叫「百日维新」。'
  assert.equal(checkOralQuiz(q, '', evidence), undefined)
  q.answers = ['109']
  assert.equal(checkOralQuiz(q, '', evidence), undefined)
  assert.deepEqual(q.answers, ['103'])
  assert.match(checkOralQuiz(q, '', evidence.replace('103 天', '109 天'))!, /缺少/)
})
