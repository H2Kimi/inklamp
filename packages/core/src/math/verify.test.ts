import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AnswerSpec } from '../types.ts'
import { toQMatrix } from './matrix.ts'
import { extractLatexMatrices } from './parse.ts'
import { qs } from './rational.ts'
import { extractChoiceLetters, formatLinearRelations, normalizeText, parseLinearRelations, verifyAnswer, verifyIndependentSet } from './verify.ts'
import { FIXTURE_SKIP, findStem, loadGoldPapers } from './test-fixtures.ts'

const ok = (spec: AnswerSpec, input: string): boolean => verifyAnswer(spec, input).ok

test('scalar：有理数等价', () => {
  const s: AnswerSpec = { type: 'scalar', value: '-282' }
  for (const x of ['-282', '−282', ' -282 ', 'D=-282', '答：-282。', '$-282$', '-282.0', '-564/2']) assert.ok(ok(s, x), x)
  assert.equal(verifyAnswer(s, '282').reason, '数值不对（符号可能反了）')
  assert.equal(verifyAnswer(s, '-283').reason, '数值不对')
  const half: AnswerSpec = { type: 'scalar', value: '-3/2' }
  for (const x of ['-3/2', '-1.5', '-\\frac{3}{2}', '\\frac{-3}{2}', '−\\dfrac32', '-6/4', '−１．５']) assert.ok(ok(half, x), x)
  assert.equal(verifyAnswer(half, '-6/4').normalized, '-3/2')
  const r = verifyAnswer(half, 'abc')
  assert.equal(r.ok, false)
  assert.match(r.reason!, /看不懂/)
  assert.equal(verifyAnswer(half, '  ').reason, '没有填写答案')
})

test('matrix：逐元素等价比较', () => {
  const s: AnswerSpec = { type: 'matrix', rows: [['1', '7'], ['0', '11'], ['1', '-8']] }
  for (const x of [
    '1,7;0,11;1,-8',
    '1 7\n0 11\n1 -8',
    '1，7；0，11；1，−8',
    'X=\\begin{pmatrix}1&7\\\\0&11\\\\1&-8\\end{pmatrix}',
    '[[1,7],[0,11],[1,-8]]',
    '2/2, 14/2; 0, 11; 1, -8.0',
  ])
    assert.ok(ok(s, x), x)
  const wrong = verifyAnswer(s, '1,7;0,11;1,8')
  assert.equal(wrong.ok, false)
  assert.equal(wrong.reason, '第 3 行第 2 列不对')
  assert.equal(wrong.normalized, '1,7;0,11;1,8')
  assert.equal(verifyAnswer(s, '1,0,1;7,11,-8').reason, '看起来写成了转置')
  assert.match(verifyAnswer(s, '1,7;0,11').reason!, /大小不对/)
  assert.match(verifyAnswer(s, '1,7;0').reason!, /看不懂/)
  const sq: AnswerSpec = { type: 'matrix', rows: [['1', '2'], ['3', '4']] }
  assert.equal(verifyAnswer(sq, '1,3;2,4').reason, '看起来写成了转置')
  assert.match(verifyAnswer(sq, '0,0;0,0').reason!, /等 4 处/)
  const fr: AnswerSpec = { type: 'matrix', rows: [['1/2', '-1/3']] }
  assert.ok(ok(fr, '0.5, -\\frac{1}{3}'))
})

test('vector_set：基础解系换一组基也算对', () => {
  // 基础解系 ξ1=(1,−2,1,0)，ξ2=(2,−3,0,1)
  const s: AnswerSpec = { type: 'vector_set', vectors: [['1', '-2', '1', '0'], ['2', '-3', '0', '1']] }
  assert.ok(ok(s, '(1,-2,1,0)^T,(2,-3,0,1)^T'))
  assert.ok(ok(s, '(2,-3,0,1),(1,-2,1,0)')) // 顺序无关
  assert.ok(ok(s, '(3,-5,1,1),(1,-1,-1,1)')) // 和、差也是一组基
  assert.ok(ok(s, '(-1/2,1,-1/2,0);(2,-3,0,1)')) // 数乘
  assert.match(verifyAnswer(s, '(1,-2,1,0)').reason!, /个数不对/)
  assert.match(verifyAnswer(s, '(1,-2,1,0),(2,-4,2,0)').reason!, /线性相关/)
  assert.match(verifyAnswer(s, '(1,-2,1,0),(1,0,0,0)').reason!, /不在/)
  assert.match(verifyAnswer(s, '(1,-2,1),(2,-3,0)').reason!, /维数/)
  // 满秩时逐个平行匹配（例如不同特征值的特征向量）
  const full: AnswerSpec = { type: 'vector_set', vectors: [['1', '0'], ['1', '1']] }
  assert.ok(ok(full, '(2,2),(-1,0)'))
  assert.match(verifyAnswer(full, '(1,0),(0,1)').reason!, /不成比例/)
})

test('choice：不区分大小写和顺序', () => {
  const single: AnswerSpec = { type: 'choice', keys: ['D'] }
  for (const x of ['D', 'd', ' D ', '选D', '答案：Ｄ', 'D. 等价']) assert.ok(ok(single, x), x)
  assert.equal(verifyAnswer(single, 'A').reason, '选项不对')
  const multi: AnswerSpec = { type: 'choice', keys: ['A', 'C'] }
  for (const x of ['AC', 'ca', 'C,A', 'a c', 'C、A', 'A，C']) assert.ok(ok(multi, x), x)
  assert.equal(verifyAnswer(multi, 'A').reason, '少选了')
  assert.equal(verifyAnswer(multi, 'ABC').reason, '多选了')
  assert.equal(verifyAnswer(multi, 'cA').normalized, 'AC')
  assert.deepEqual(extractChoiceLetters('Answer: B'), ['B'])
  // 判断题
  const tf: AnswerSpec = { type: 'choice', keys: ['对'] }
  for (const x of ['对', '√', '正确', 'T', 'true']) assert.ok(ok(tf, x), x)
  for (const x of ['错', '×', '不对', 'F', '错误']) assert.equal(ok(tf, x), false, x)
  const tfF: AnswerSpec = { type: 'choice', keys: ['F'] }
  assert.ok(ok(tfF, 'f'))
  assert.ok(ok(tfF, '×'))
  // 文字选项
  const words: AnswerSpec = { type: 'choice', keys: ['正定', '半正定'] }
  assert.ok(ok(words, '半正定、正定'))
  assert.equal(ok(words, '正定'), false)
})

test('text：规范化比较，数值答案按数比', () => {
  const s: AnswerSpec = { type: 'text', value: '等价' }
  assert.ok(ok(s, ' 等价。'))
  assert.equal(verifyAnswer(s, '相似').reason, '和标准答案不一致')
  assert.ok(ok({ type: 'text', value: 'R(A)=m' }, 'R(A) = m'))
  assert.ok(ok({ type: 'text', value: '\\alpha_1' }, 'α1'))
  assert.ok(ok({ type: 'text', value: '0.5' }, '1/2'))
  assert.equal(normalizeText('Ｒ（Ａ）＝ｍ．'), 'r(a)=m')
})

test('概率按四位小数核对，百分数也可用，其他标量仍作精确比较', () => {
  const spec: AnswerSpec = { type: 'text', value: '概率：$P(A\\mid B)=\\frac{1}{6}$' }
  for (const value of ['1/6', '0.1667', '16.67%', String.raw`$P(A|B)\approx\frac{2}{12}$`, 'Ｐ（Ａ｜Ｂ）≈０．１６６７']) {
    assert.ok(ok(spec, value), value)
  }
  for (const value of ['0.1666', '1.67%', '0.167', 'P(B|A)=1/6', 'P(A|B)=1/2=1/6']) assert.ok(!ok(spec, value), value)
  const half: AnswerSpec = { type: 'text', value: '概率：$P(A)=1/2$' }
  assert.ok(ok(half, '0.50005'))
  assert.ok(ok(half, '0.49995'))
  assert.ok(!ok(half, '0.50005001'))
  assert.ok(!ok({ type: 'scalar', value: '1/6' }, '0.1667'))
})

test('分布列接受带行名的数组、重排与等价概率，拒绝重复项或漏填矩', () => {
  const spec: AnswerSpec = { type: 'text', value: '分布列：P(X=0)=1/6，P(X=1)=1/3，P(X=2)=1/2；E(X)=4/3；D(X)=5/9' }
  assert.ok(ok(spec, String.raw`$\operatorname{Var}(X)=5/9$；$\begin{array}{c|ccc}x&2&0&1\\\hline P(X=x)&1/2&1/6&1/3\end{array}$；期望=1.3333`))
  assert.ok(ok(spec, '2:50%，0:16.67%，1:1/3；E(X)=1.3333；D(X)=0.5556'))
  assert.ok(!ok(spec, '2:50%，0:16.67%，0:1/3；E(X)=1.3333；D(X)=0.5556'))
  assert.ok(!ok(spec, '2:50%，0:16.67%，1:1/3；E(X)=1.3333'))
})

test('泊松概率使用同一指数的精确运算，错误指数、错误系数和仅有近似值均判错', () => {
  const spec: AnswerSpec = { type: 'text', value: '泊松概率：$P(X=2)=\\frac{9}{2}e^{-3}$' }
  for (const value of [
    String.raw`\frac{3^2\mathrm{e}^{-3}}{2!}`, '4.5/e^3', '(9/2)*(e^-1)^3', '3e^{-3}+1.5e^{-3}', String.raw`4.5\operatorname{exp}(-3)`,
  ]) assert.ok(ok(spec, value), value)
  for (const value of ['4.5*e^-2', '4.5001/e^3', '0.224', '4.5/e^3+1', '4.5/e^3*(1/0)']) assert.ok(!ok(spec, value), value)
})

test('text：极大无关组按线性关系语义比较', () => {
  const s: AnswerSpec = { type: 'text', value: 'α1,α2,α4；α3=-α1-α2，α5=α1+α2+α4' }
  for (const x of [
    'α1,α2,α4；α3=-α1-α2，α5=α1+α2+α4',
    'a1,a2,a4; a3=-a1-a2, a5=a1+a2+a4',
    '极大无关组为 $\\alpha_1,\\alpha_2,\\alpha_4$，且 $\\alpha_3=-\\alpha_1-\\alpha_2$，$\\alpha_5=\\alpha_1+\\alpha_2+\\alpha_4$',
    'α_{1}，α_{2}，α_{4}是一个极大无关组\nα_{5}=α_{4}+α_{2}+α_{1}\nα_{3}=-α_{2}-α_{1}',
    'alpha1, alpha2, alpha4; alpha3 = (-1)alpha1 + (-1)alpha2; alpha5 = 1alpha1 + alpha2 + alpha4',
  ])
    assert.ok(ok(s, x), x)
  assert.equal(verifyAnswer(s, 'α1,α2,α4；α3=-α1-α2，α5=α1+α2-α4').reason, 'α5 的表示式不对')
  assert.equal(verifyAnswer(s, 'α1,α2,α4；α3=-α1-α2').reason, '缺少 α5 的表示式')
  assert.match(verifyAnswer(s, 'α1,α3,α4；α2=-α1-α3，α5=-α3+α4').reason!, /极大无关组和标准答案不同/)
  assert.match(verifyAnswer(s, '不会').reason!, /没有读到/)
  // 分数系数
  const f: AnswerSpec = { type: 'text', value: 'α1,α2；α3=(1/2)α1-α2' }
  for (const x of ['α1,α2；α3=1/2α1-α2', 'α1,α2；α3=\\frac{1}{2}\\alpha_1-\\alpha_2', 'α1,α2; α3=0.5α1-1α2']) assert.ok(ok(f, x), x)
})

test('parseLinearRelations / formatLinearRelations', () => {
  const rel = parseLinearRelations('α1,α2,α4；α3=-α1-α2，α5=α1+2α2+α4')!
  assert.deepEqual(rel.basis, [1, 2, 4])
  assert.deepEqual(
    rel.relations.map((r) => [r.index, r.terms.map((t) => `${qs(t.coeff)}·${t.index}`)]),
    [
      [3, ['-1·1', '-1·2']],
      [5, ['1·1', '2·2', '1·4']],
    ],
  )
  assert.equal(formatLinearRelations(rel), 'α1,α2,α4；α3=-α1-α2，α5=α1+2α2+α4')
  // 只写表示式时从右边推出极大无关组
  assert.deepEqual(parseLinearRelations('α3=α1+α2')!.basis, [1, 2])
  assert.equal(parseLinearRelations('没有向量'), null)
})

test('verifyIndependentSet：任何正确的极大无关组都算对', () => {
  const vs = toQMatrix([
    [3, 1, -2],
    [2, 2, 3],
    [1, -1, -5],
    [1, 0, 6],
    [6, 3, 7],
  ]) // α3 = α1 − α2，α5 = α1 + α2 + α4（合成数据）
  assert.ok(verifyIndependentSet(vs, 'α1,α2,α4；α3=α1-α2，α5=α1+α2+α4').ok)
  assert.ok(verifyIndependentSet(vs, 'α1,α3,α4；α2=α1-α3，α5=2α1-α3+α4').ok)
  assert.match(verifyIndependentSet(vs, 'α1,α2,α3；α4=α1').reason!, /线性相关/)
  assert.match(verifyIndependentSet(vs, 'α1,α2；α3=α1-α2').reason!, /应含 3 个/)
  assert.match(verifyIndependentSet(vs, 'α1,α2,α4；α3=α1-α2').reason!, /缺少 α5/)
  assert.match(verifyIndependentSet(vs, 'α1,α2,α4；α3=α1+α2，α5=α1+α2+α4').reason!, /α3 的表示式不对/)
  assert.match(verifyIndependentSet(vs, 'α1,α2,α4；α3=α1-α2，α5=α1+α2+α4，α6=α1').reason!, /没有 α6/)
})

const gold = loadGoldPapers()

test('2024–25 卷极大无关组：标准答案与另一种取法', { skip: gold ? false : FIXTURE_SKIP }, () => {
  const stem = findStem(gold!, '2024-2025-1B', /极大无关组/)
  const vs = extractLatexMatrices(stem).map((x) => x.rows.map((r) => r[0]))
  const std = 'α1,α2,α4；α3=-α1-α2，α5=α1+α2+α4'
  assert.ok(verifyIndependentSet(vs, std).ok)
  assert.ok(verifyIndependentSet(vs, 'α1,α3,α4；α2=-α1-α3，α5=-α3+α4').ok)
  assert.ok(verifyAnswer({ type: 'text', value: std }, '$\\alpha_1,\\alpha_2,\\alpha_4$；$\\alpha_3=-\\alpha_1-\\alpha_2$，$\\alpha_5=\\alpha_1+\\alpha_2+\\alpha_4$').ok)
})

test('independent_set：任意正确的极大无关组都算对（变式接口返回的就是这种答案）', () => {
  // α3 = −α1 − α2，α5 = α1 + α2 + α4
  const spec = {
    type: 'independent_set' as const,
    vectors: [['1', '0', '0'], ['0', '1', '0'], ['-1', '-1', '0'], ['0', '0', '1'], ['1', '1', '1']],
    value: 'α1,α2,α4；α3=-α1-α2，α5=α1+α2+α4',
  }
  assert.ok(verifyAnswer(spec, spec.value).ok)
  // 换一组同样正确的基：α1,α2,α5，α4 = α5 − α1 − α2
  assert.ok(verifyAnswer(spec, 'α1,α2,α5；α3=-α1-α2，α4=α5-α1-α2').ok)
  // 表示式错了
  const bad = verifyAnswer(spec, 'α1,α2,α5；α3=-α1-α2，α4=α5-α1')
  assert.equal(bad.ok, false)
  assert.match(bad.reason ?? '', /α4/)
})
