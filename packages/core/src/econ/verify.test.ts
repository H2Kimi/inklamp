import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyEconText } from './verify.ts'
import { econPrefix } from './answers.ts'

function grade(solution: string, input: string) {
  return verifyEconText(econPrefix + solution, input)!
}

test('按项名或题干顺序核对，空项、错位、重复和多填分别处理', () => {
  const solution = 'Pc=12；Ps=9；Q=50；买方每件税负=1；卖方每件税负=2'
  for (const input of [solution, econPrefix + solution, '12；9；50；1；2', '(12,9,50,1,2)',
    'Q=５０；买方税负=1;\n卖方税负=2\nPs=9\nPc=12', 'Q=50,12,9,1,2']) assert.ok(grade(solution, input).ok, input)
  for (const input of ['12;;50;1;2', '12;8;50;1;2', 'Q=50;买方税负=1;卖方税负=2;Pc=12']) {
    assert.deepEqual(grade(solution, input).parts.map(p => p.ok), [true, false, true, true, true], input)
  }
  assert.ok(!grade(solution, solution + ';Q=50').parts[2].ok)
  assert.match(grade(solution, '12；9；50；1').reason!, /^没有填写卖方每件税负/)
  for (const extra of ['其他=0', '0']) assert.ok(!grade(solution, solution + ';' + extra).ok)
  assert.equal(verifyEconText('普通文字答案', '12'), null)
})

test('弹性类型看绝对值，收入与交叉弹性、效应和利润的符号保留', () => {
  const solution = 'Ed=2/3；类型=缺乏弹性'
  for (const other of ['2/3', '−2/3', '\\frac{2}{3}', '0.67', '-66.67%', '+0.667']) assert.ok(grade(solution, other + '；缺乏').ok, other)
  for (const other of ['0.66', '0.6', '2/0', '0.67元', '未知']) assert.ok(!grade(solution, other + '；缺乏').parts[0].ok)
  assert.ok(!grade('Ed=1；类型=单位弹性', '-100%；富有弹性').parts[1].ok)
  for (const key of ['Em', 'Exy', '总效应', '替代效应', '收入效应', '利润']) {
    assert.ok(grade(key + '=-1/3', '−0.33').ok)
    assert.ok(!grade(key + '=-1/3', '0.33').ok)
  }
  assert.ok(!grade('规模报酬=递增；劳动边际报酬=递减', '递增；规模报酬递减').ok)
})

test('需求式按代数恒等比较，收入和两个价格可独立变化', () => {
  const solution = 'x需求=M/3/Px；y需求=2M/3/Py'
  for (const input of [
    'y(Px,Py,M)=2I/(3P_{y})；x(Px,Py,M)=I/(3P_{x})',
    'x=\\frac{M}{3P_1}；y=(M-M/3)/P_2',
    'x=Px^(-1)*M/3；y=(M/3+M/3)/Py',
    'M*(Px+Py)/(3Px*(Py+Px))；2M/(3Py)',
  ]) assert.ok(grade(solution, input).ok, input)
  for (const x of ['20', 'M/(3Py)', 'M/(3Px)+(M-1)*(Px-2)', 'M/0', 'M/(Px-Px)', 'Px=M/3/Px', 'M/3/Pz']) {
    assert.deepEqual(grade(solution, x + '；2M/(3Py)').parts.map(p => p.ok), [false, true], x)
  }
})

test('扩展线可以交换自变量，投入量和扩展线可在同一答案中填写', () => {
  const solution = 'L=6；K=4；C=20；K(L)=2L/3'
  for (const line of ['K=2/3*L', 'L=3K/2', 'L(K)=K+K/2', 'K/L=2/3', 'L/K=3/2', '2L/3']) {
    assert.ok(grade(solution, 'L=6；K=4；20；' + line).ok, line)
  }
  for (const line of ['L=2K/3', 'K=3L/2', 'K=2L/3+1', 'L=L']) assert.ok(!grade(solution, '6；4；20；' + line).ok)
})

test('投入区间可写为两端或不等式，平均产量与边际产量的标签各自核对', () => {
  const solution = 'AP(L)=2L；MP(L)=4L；L下=3；L上=4'
  for (const bounds of ['3；4', 'L∈[3,4]', '3≤L≤4', '3 <= L <= 4']) assert.ok(grade(solution, 'AP=2L；MP=4L；' + bounds).ok)
  assert.ok(!grade(solution, 'MP=2L；AP=4L；3;4').ok)
})
