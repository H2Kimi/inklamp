import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCalculusExpression } from './calculus-expression.ts'

test('高数表达式：普通写法、乘方优先级与省略乘号', () => {
  const x = 0.7
  const entries: [string, number][] = [
    ['x^2*e^x', x ** 2 * Math.exp(x)],
    ['sin(2x)', Math.sin(2 * x)],
    ['ln(x+1)/x', Math.log1p(x) / x],
    ['sqrt(x)', Math.sqrt(x)],
    ['x sin x', x * Math.sin(x)],
    ['2x(1+x) sin x cos x', 2 * x * (1 + x) * Math.sin(x) * Math.cos(x)],
    ['sin 2x', Math.sin(2 * x)],
    ['-x^2+x^-2', -(x ** 2) + x ** -2],
    ['x^(2^3)+(x^2)^3', x ** 8 + x ** 6],
    ['√2+ln2+3π/4+e⁻²', Math.SQRT2 + Math.LN2 + 3 * Math.PI / 4 + Math.exp(-2)],
  ]
  for (const [input, expected] of entries) {
    const parsed = parseCalculusExpression(input)
    assert.ok(Math.abs(parsed.node.evaluate({ x }) - expected) < 1e-12, input)
    assert.equal(parseCalculusExpression(parsed.normalized).node.evaluate({ x }), parsed.node.evaluate({ x }), input)
  }
})

test('高数表达式：LaTeX 嵌套分式、函数和绝对值', () => {
  const x = 0.4
  const entries: [string, number][] = [
    [String.raw`$\dfrac{\sin(2x)}{\frac{\sqrt{x+1}}{e^{x}}}$`, Math.sin(2 * x) * Math.exp(x) / Math.sqrt(x + 1)],
    [String.raw`\ln\left|x-1\right|+\arctan{x}`, Math.log(Math.abs(x - 1)) + Math.atan(x)],
    [String.raw`\ln\lvert x-1\rvert+\tan^{-1}x`, Math.log(Math.abs(x - 1)) + Math.atan(x)],
    [String.raw`\sin^{2} x+\cos^2(x)`, 1],
    [String.raw`\(\operatorname{arctan}(x)+\tfrac{\pi}{4}\)`, Math.atan(x) + Math.PI / 4],
    [String.raw`\mathrm{e}^x\cdot x+\tfrac{1}{2}`, Math.exp(x) * x + 0.5],
  ]
  for (const [input, expected] of entries) {
    assert.ok(Math.abs(parseCalculusExpression(input).node.evaluate({ x }) - expected) < 1e-12, input)
  }
})

test('高数表达式：中文括号、全角符号、结果前缀与任意常数', () => {
  const parsed = parseCalculusExpression('答：ｆ″（Ｘ）＝２×【Ｘ＋１】／（Ｘ－１）．')
  assert.equal(parsed.node.evaluate({ x: 3 }), 4)
  assert.equal(parsed.hasConstant, false)
  for (const input of ['F(x)=x²＋Ｃ₁', String.raw`y=x^2+\mathrm{C}_{1}`, 'x^2+K', 'x^2+a']) {
    const value = parseCalculusExpression(input)
    assert.equal(value.normalized, 'x ^ 2 + C', input)
    assert.equal(value.hasConstant, true, input)
    assert.equal(value.node.evaluate({ x: 2, C: 3 }), 7)
  }
})

test('高数表达式：用中文说明语法错误，并限制输入为算术节点', () => {
  const invalid: [string, RegExp][] = [
    ['', /没有填写式子/],
    ['sin（x+1', /括号没配对/],
    ['1+(x]', /括号没配对/],
    ['ln|x', /括号没配对/],
    ['sin()', /缺少式子/],
    [String.raw`\frac{x}`, /分子.*分母/],
    [String.raw`\sqrt[3]{x}`, /平方根/],
    [String.raw`\unknown{x}`, /不认识记号/],
    ['x^', /没写完整/],
    ['2=sin(x)', /等号右边/],
    ['x=2', /等号右边/],
    ['x.constructor', /写法不对/],
    ['sin(x,2)', /只接受一个参数/],
    ['x+C_1+C_2', /一个任意常数/],
    ['1e500', /数字太大/],
    ['x+'.repeat(81) + '1', /式子太复杂/],
  ]
  for (const [input, reason] of invalid) assert.throws(() => parseCalculusExpression(input), reason, input)
  assert.throws(() => parseCalculusExpression('2+x', []), /不能含 x/)
})
