// 直接读取 M3-M 已入库的公共课题面和原判据，保留当时实际接受的题，避开同题被退回的早期草稿。
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchesKey } from '../../server/src/lessons/gate.ts'
import { checkOralQuiz, type OralQuiz } from '../../server/src/lessons/quiz.ts'
import { oralNumber } from '@exam/core/math/verify-oral.ts'

test('口答中的小整数阶乘和向下取整可计算，仍拒收变量、错误答案和无依据的数', () => {
  assert.equal(oralNumber('2^4/4!'), 2 / 3)
  assert.equal(oralNumber('floor(7/4)+1'), 2)
  for (const bad of ['(-3)!', '2.5!', '19!', '4!!', '4!=5', 'floor(x)', '0/0']) assert.equal(oralNumber(bad), undefined, bad)
  assert.equal(checkOralQuiz({ stem: '求三个不同座位的全排列数。', answers: ['6'], calculation: '3!' }), undefined)
  assert.match(checkOralQuiz({ stem: '求三个不同座位的全排列数。', answers: ['5'], calculation: '3!' })!, /不符/)
  assert.equal(checkOralQuiz({ stem: '判断两个负因数乘积的符号。', answers: ['正', '+'] }), undefined)
})

test('按明确要求舍入，缺条件或相邻的错误数值仍退回', () => {
  const q = { stem: '5 升水平均装入 3 个瓶子，每瓶多少升？保留两位小数。', answers: ['1.67'], calculation: '5/3' }
  assert.equal(checkOralQuiz({ ...q }), undefined)
  for (const bad of [{ ...q, stem: '平均装入瓶子，保留两位小数。' }, { ...q, answers: ['1.66'] }, { ...q, stem: '5 升水平均装入 3 个瓶子，填精确数。' }])
    assert.match(checkOralQuiz(bad)!, /不符/)
  const midpoint = { stem: '计算 201 除以 200，保留 2 位小数。', answers: ['201/200'], calculation: '201/200' }
  assert.equal(checkOralQuiz(midpoint), undefined)
  assert.deepEqual(midpoint.answers, ['201/200', '1.01'])
  assert.match(checkOralQuiz({ ...midpoint, answers: ['1.00'] })!, /不符/)
  assert.equal(checkOralQuiz({ stem: '计算 −2675 除以 1000，保留三位有效数字。', answers: ['-2.68'], calculation: '-2675/1000' }), undefined)
  assert.match(checkOralQuiz({ stem: '把 7 升水均分，保留 3 位小数。', answers: ['2.333'], calculation: '7/3' })!, /不符/)
})

test('分布函数允许端点有跳跃，不能靠列式为一个欠定的系数指定唯一值', () => {
  const stem = '已知随机变量 X 的分布函数为：当 x<0 时 F(x)=0；当 0≤x<8 时 F(x)=kx；当 x≥8 时 F(x)=1。求常数 k。'
  const q = { stem, answers: ['1/8'], calculation: '1/8' }
  assert.match(checkOralQuiz(q)!, /多个可能值/)
  assert.equal(checkOralQuiz({ ...q, stem: stem.replace('求常数', '已知分布函数处处连续，求常数') }), undefined)
  assert.equal(checkOralQuiz({ ...q, stem: stem.replace('求常数 k。', '求 k 的最大值。') }), undefined)
})

test('读一次参数方程只用指定坐标的系数', () => {
  const q = { stem: '直线 x=7-6t，y=2+t，z=3+2t 中，x 这一式里 t 的系数是多少？', answers: ['2'] }
  assert.equal(checkOralQuiz(q), undefined)
  assert.deepEqual(q.answers, ['-6'])
  assert.match(checkOralQuiz({ ...q, stem: q.stem.replace('6t', '6t^2') })!, /缺少/)
})

test('史实日期用同一事件的讲解核对，不把连字符算成减法', () => {
  const q = { stem: '青杉读书会成立的日期是哪一天？', answers: ['2008年2月29日', '2008-02-29'] }
  const evidence = '2008年2月29日，青杉读书会成立。'
  assert.equal(checkOralQuiz(q, '', evidence), undefined)
  for (const body of ['青杉读书会成立。2008年2月29日，另一社团成立。', '2008年2月29日，青杉读书会闭幕。',
    '青杉读书会成立，2008年2月29日另一社团成立。', '青杉读书会成立时另一社团于2008年2月29日闭幕。']) {
    assert.match(checkOralQuiz(q, '', body)!, /同一事件/)
  }
  for (const answers of [['2007年2月29日'], ['2008'], ['2008年2月29日', '2007-02-28']]) assert.ok(checkOralQuiz({ ...q, answers }, '', evidence))
  assert.equal(matchesKey(q.answers, '2008.2.29', q.stem), true)
  assert.equal(matchesKey(q.answers, '1977', q.stem), false)
  const physics = { stem: '沿轨道匀速运动 4500 米，速度为每秒 3 米，运动时间是多少秒？', answers: ['1500'], calculation: '4500/3' }
  assert.equal(checkOralQuiz(physics), undefined)
  assert.equal(matchesKey(physics.answers, '4500/3', physics.stem), true)
})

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

test('学生写题面指定的电场和温度单位也按数值给分，错误单位不能冒充', () => {
  const field = '求电场强度分量，填数值和单位 N/C，向右为正。'
  const q = { stem: field, answers: ['+350 N/C', '350', '350 N'], calculation: '7*50' }
  assert.equal(checkOralQuiz(q), undefined)
  assert.deepEqual(q.answers, ['+350 N/C', '350'])
  assert.ok(matchesKey(['350'], '+350 N/C', field))
  assert.equal(matchesKey(q.answers, '350 N', field), false)
  assert.equal(matchesKey(q.answers, '-350 N/C', field), false)
  const temperature = '经过 5 s 后温度是多少 K？'
  assert.ok(matchesKey(['323.15'], '323.15 K', temperature))
  assert.equal(matchesKey(['323.15'], '323.15 s', temperature), false)
})

test('按单个点电荷的符号和相对位置复核原点处的场方向', () => {
  for (const [charge, position, correct] of [['−8', '右', '右'], ['+2', '右', '左'], ['-3', '左', '左'], ['6', '左', '右']]) {
    const q = { stem: `点电荷 ${charge} nC 位于原点${position}侧 0.80 m 处。原点处它产生的场强指向哪一侧？`, answers: ['待核'] }
    assert.equal(checkOralQuiz(q), undefined)
    assert.deepEqual(q.answers, [correct, '向' + correct])
  }
})
