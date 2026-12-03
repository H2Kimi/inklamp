import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifiedSpans, type TurnEvidence } from './verified.ts'
import { computePlot } from '../plot/compute.ts'
import { reconcile } from '../plot/claims.ts'
import { PlotStream } from '../plot/stream.ts'

const tex = String.raw
const example = (...facts: [string, string][]): TurnEvidence => ({ example: { facts: facts.map(([name, value]) => ({ name, value })), answerContent: '' } })
const marked = (s: string, e: TurnEvidence) => verifiedSpans(s, e).map(r => s.slice(r.start, r.end))

test('同一导数的分式、显式乘号和花括号给出同一棵表达式树', () => {
  const proof = example(['所求导数', tex`f'(x)=\frac{2x}{x^2+3}`])
  const good = tex`$f′(x)=\frac{2\cdot x}{{x}^{2}+3}$`
  assert.deepEqual(marked('先看' + good + '。再算 $g′(x)=2$。', proof), [good])
})

test('有界多项式逐点判同，保留函数定义域、大小写和极小的非零差', () => {
  const proof = example(['f(x)', '(x+1)^2'], ['g(x)', '1'])
  assert.deepEqual(marked("$f(x)=x^2+2x+1$，$f(x)=X^2+2X+1$，$g(x)=x/x$，$g(x)=1.00000000001$。", proof), ['$f(x)=x^2+2x+1$'])
})

test('量名要一致；孤立数字、顺手算的数、文字里的半个等式不标', () => {
  const proof = example(["f'(1)", '2'])
  assert.deepEqual(marked("面积是 2。$S=2$。得 6。$=2$。$2$。$f'(3)=6$。😀$f'(1)=2$。", proof), ["$f'(1)=2$"])
})

test('嵌套事件和并列等式不能串接，也不能跳过连等式中的错误步骤', () => {
  const proof = example(['分布', tex`P(X=2)=\frac{1}{4}`], ['分子、分母', tex`u=x^2,\quad v=3`])
  const good = tex`$P(X=2)=1/4$，$u=x^2,\quad v=3$，$v=3$`
  assert.deepEqual(marked(good + '。$P(X=1)=1/4$。$u=3$。$v=9=3$。', proof), good.split('，'))
})

test('矩阵、行列式和列向量保留行列、定界符和转置', () => {
  const m = tex`\begin{pmatrix}1&3\\0&2\end{pmatrix}`, d = m.replaceAll('pmatrix','vmatrix')
  const proof = example(['M', m], ['换行后的行列式', d + '=2'], ['v', tex`(1,3)^\top`])
  const good = ['$M=' + m.replaceAll('pmatrix','bmatrix') + '$', '$' + d + '=2$', tex`$v=(1,3)^\top$`]
  assert.deepEqual(marked([...good, '$M=' + d + '$', '$' + m + '=2$', '$v=(1,3)$'].join('。'), proof), good)
})

test('物理量同时比对名称、量纲和换算值，不能用裸数代替单位', () => {
  const proof = { example: { facts: [{ name: '水平速度', value: '2 m/s', text: true }], answerContent: '末动能 E=2 J' } }
  const good = ['水平速度为 200 cm/s', tex`$E=2000\,\mathrm{mJ}$`]
  assert.deepEqual(marked([...good, '$E=2$', '$E=2 N$', '竖直速度为 2 m/s', '水平速度为 2 m/s²'].join('。'), proof), good)
})

test('分数支持精确等价和 TeX 的单字符参数，大小接近不能替代等值', () => {
  const proof = example(['P(A)', tex`\frac{1}{8}`])
  assert.deepEqual(marked(tex`\[P(A)=0.125\]，$P(A)=\frac18$，$P(A)=0.12501$。`, proof), [tex`\[P(A)=0.125\]`, tex`$P(A)=\frac18$`])
})

test('仅核对已代入的那道口答，同结果的其他算式和宽容判分的近似别名都不标', () => {
  const proof = { oral: { calculation: '3*4', answers: ['12', '12.00000001'] } }
  assert.deepEqual(marked('$3*4=12$。$2*6=12$。$3*4=12.00000001$。', proof), ['$3*4=12$'])
})

test('图上明确读数与围栏隔开；同数独立题、模型自造的成品和流中的完整公式都不标', () => {
  const plot = computePlot({ x: [-2, 3], y: [-1, 5], curves: [{ f: 'x^2', tangent: 1 }] }).data
  const body = '图上标出的点是 $(1,1)$。另一道练习 $(1,1)$。斜率是 2。面积是 2。\n```plot\n{"label":"$v=2$"}\n```\n`$v=2$`'
  const e = { ...example(['v', '2']), plot }
  assert.deepEqual(marked(body, e), ['$(1,1)$', '斜率是 2'])
  assert.deepEqual(marked('图中另一个物体的坐标是 $(1,1)$。', e), [])
  const ranges: { start: number; end: number }[] = []
  const mixed = '图中这辆车的斜率是 7。'
  assert.match(reconcile(mixed, plot, r => ranges.push(r)), /斜率是 2/)
  assert.deepEqual(ranges, [])
  assert.deepEqual(marked(body, { ...e, streaming: true, rewritten: [{ start: 0, end: 3 }] }), [])
})

test('画图时记录区间，原样复述的同句、表情和空白不会使它指向另一处', () => {
  const state = new PlotStream(() => {}, () => {})
  const sentence = '此处切线的斜率为 2。'
  const source = '😀' + sentence + '\n\n切线斜率是负的。\n```plot\n' + JSON.stringify({ x: [-2, 3], y: [-1, 5], curves: [{ f: 'x^2', tangent: 1 }] }) + '\n```'
  for (let n = 0; n < source.length; n += 3) state.push(source.slice(n, n + 3))
  const text = state.end()
  assert.deepEqual(state.rewritten, [{ start: text.lastIndexOf(sentence), end: text.lastIndexOf(sentence) + sentence.length }])
  assert.deepEqual(marked(text, { rewritten: state.rewritten }), [sentence])
})

test('单点导数可以核对同一处的斜率，换了横坐标不能沿用', () => {
  const e = example(["f'(1)", '2'])
  assert.deepEqual(marked('斜率是 2。', e), ['斜率是 2'])
  assert.deepEqual(marked('在 x=1 处的斜率是 2。在 x=3 处的斜率是 2。面积是 2。', e), ['在 x=1 处的斜率是 2'])
})

test('行列式链依次使用同一题的两个对角乘积，不能拼另一道题的结果', () => {
  const proof = example(['D', '11'], ['p', '8'], ['q', '-3'])
  const good = '$D=p-q=8-(-3)=11$'
  assert.deepEqual(marked(good + '。$D=p-q=8-3=11$。$D=p+q=11$。', proof), [good])
  assert.deepEqual(marked(good, { example: example(['D', '11'], ['p', '8']).example, check: example(['q', '-3']).example }), [])
})

test('只取程序连等式中确实出现的算式，静态教学公式和强行拼接的数字不标', () => {
  assert.deepEqual(marked('$g(x)=x^12$。$g(x)=x^{12}$。', example(['g(x)', 'x^{12}'])), ['$g(x)=x^{12}$'])
  assert.deepEqual(marked('$p=2$ cm。$p=2$。', example(['p', '2'])), ['$p=2$'])
  const e = example(['P(B)', '3/8'], ['求导公式', "y'=1"], ['a', '12'], ['f(x)', 'x+99999999999.9999'])
  e.example!.steps = ['合计 $P(B)=1/8+1/4=3/8$。']
  const good = '$1/8+1/4=0.375$'
  assert.deepEqual(marked(good + "。$3/16+3/16=3/8$。$y'=1$。$a=1\\,2$。$f(x)=x+99999999999.99991$。", e), [good])
})

test('生产线例题的特定事件和代数余子式的原权数均可追溯；其他名称、同值算式不标', () => {
  const e = example(['次品的总概率', 'P(B)=1/4'])
  e.example!.family = 'total_probability'
  assert.deepEqual(marked(tex`$P(\text{抽到次品})=1/4$。$P(\text{合格品})=1/4$。`, e), [tex`$P(\text{抽到次品})=1/4$`])
  assert.deepEqual(marked(tex`$P(\text{抽到次品})=\frac1{10}+\frac3{20}=\frac14$`, e).length, 1)
  const c = example(['A_{41}', '-2'], ['A_{43}', '4'], ['-3A_{41}+2A_{43}', '14'])
  c.example!.family = 'cofactor_combination'
  const good = tex`$(-3)\times(-2)+2\times4=14$`
  assert.deepEqual(marked(good + tex`。$3\times2+2\times4=14$。`, c), [good])
})
