import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mtefToLatex } from './latex.ts'

type Bytes = number[]
const word = (n: number) => [n & 255, n >> 8]
const header = (v: number) => [v, 1, v === 3 ? 1 : 0, v === 3 ? 3 : 6, 0, ...(v === 5 ? [68, 83, 77, 84, 54, 0, 1] : [])]

/** 直接写两版的标记、空槽、字体与结束记录，不经过转换器生成输入。 */
for (const v of [3, 5]) {
  const old = v === 3
  const tag = (n: number, flags = 0) => old ? [n | flags << 4] : [n, flags]
  const char = (code: number, face = 3, accents: Bytes = []) => [
    ...tag(2, accents.length ? old ? 2 : 1 : 0), 128 + face, ...word(code),
    ...(accents.length ? [...(old ? [6, ...accents, 0] : accents.flatMap((a) => [6, 0, a])), 0] : []),
  ]
  const chars = (s: string, face = 3) => Array.from(s).flatMap((c) => char(c.charCodeAt(0), face))
  const line = (...records: Bytes[]) => [...tag(1), ...records.flat(), 0]
  const blank = tag(1, 1)
  const tmpl = (id: number, variation: number, ...slots: Bytes[]) => [
    ...tag(3), id, ...(variation > 127 ? [(variation & 127) | 128, variation >> 8] : [variation]), 0, ...slots.flat(), 0,
  ]
  const pile = (align: number, ...lines: Bytes[]) => [...tag(4), align, 1, ...lines.flat(), 0]
  const matrix = (cols: number, colPart = 0) => [
    ...tag(5), 1, 2, 1, 2, cols, 0, colPart,
    ...Array.from({ length: 2 * cols }, (_, i) => line(chars(String(i + 1)))).flat(), 0,
  ]
  const equation = (...records: Bytes[]) => Uint8Array.from([...header(v), 10, ...line(...records), 0])
  const one = (s: string) => line(chars(s))
  const testFormula = (name: string, bytes: Bytes, expected: string) => {
    test(`MTEF ${v} · ${name}`, () => {
      assert.deepEqual(mtefToLatex(equation(bytes)), { latex: expected, partial: false })
    })
  }

  testFormula('分式', tmpl(old ? 14 : 11, 0, one('u'), one('v')), '\\frac{u}{v}')
  testFormula('平方根', tmpl(old ? 13 : 10, 0, one('q'), blank), '\\sqrt{q}')
  testFormula('三次根', tmpl(old ? 13 : 10, 1, one('q'), one('3')), '\\sqrt[{3}]{q}')
  testFormula('下标', [...chars('a'), ...tmpl(old ? 15 : 27, old ? 1 : 0, one('j'), blank)], 'a_{j}')
  testFormula('上标', [...chars('u'), ...tmpl(old ? 15 : 28, 0, blank, one('2'))], 'u^{2}')
  testFormula('同时带上下标', [...chars('t'), ...tmpl(old ? 15 : 29, old ? 2 : 0, one('j'), one('n'))], 't_{j}^{n}')
  testFormula('带两个限的积分', tmpl(old ? 21 : 15, old ? 2 : 0x131, one('f'), one('0'), one('1'), chars('∫')), '\\int\\nolimits_{0}^{1}f')
  testFormula('二重积分', tmpl(old ? 22 : 15, old ? 0 : 2, one('g'), blank, blank, chars('∫∫')), '\\iint g')
  testFormula('求和', tmpl(old ? 29 : 16, old ? 1 : 0x70, one('j'), one('j=2'), one('n'), chars('∑')), '\\sum\\limits_{j=2}^{n}j')
  testFormula('连乘', tmpl(old ? 31 : 17, old ? 1 : 0x70, one('t'), one('t=2'), one('k')), '\\prod\\limits_{t=2}^{k}t')
  testFormula('极限与箭头', tmpl(old ? 39 : 23, old ? 1 : 0x10, line(chars('lim', 2)), one('t→0'), blank), '\\mathop{\\lim}\\limits_{t\\to0}')
  for (const [id, name, left, right] of [
    [0, '尖括号', '\\langle', '\\rangle'], [1, '圆括号', '(', ')'], [2, '花括号', '\\{', '\\}'],
    [3, '方括号', '[', ']'], [4, '绝对值', '\\lvert', '\\rvert'], [5, '范数', '\\lVert', '\\rVert'],
    [6, '向下取整', '\\lfloor', '\\rfloor'], [7, '向上取整', '\\lceil', '\\rceil'],
  ] as const) {
    testFormula(name, tmpl(id, old ? 0 : 3, one('7')), `\\left${left}7\\right${right}`)
  }
  testFormula('行列式', tmpl(4, old ? 0 : 3, line(matrix(2))), '\\begin{vmatrix}1 & 2 \\\\ 3 & 4\\end{vmatrix}')
  testFormula('增广矩阵', tmpl(1, old ? 0 : 3, line(matrix(3, 16))), '\\left(\\begin{array}{cc|c}1 & 2 & 3 \\\\ 4 & 5 & 6\\end{array}\\right)')
  testFormula('分段函数', tmpl(2, 1, line(matrix(2))), '\\begin{cases}1 & 2 \\\\ 3 & 4\\end{cases}')
  testFormula('多行按等号对齐', pile(4, one('a=b'), one('c=d')), '\\begin{aligned}a&=b \\\\ c&=d\\end{aligned}')
  testFormula('箭头上的文字', tmpl(old ? 19 : 14, old ? 0 : 36, one('k'), ...(old ? [] : [blank])), '\\xrightarrow{k}')
  for (const [id, name, expected] of [[9, '帽子', '\\hat{x}'], [17, '横线', '\\bar{x}'], [11, '向量', '\\vec{x}'],
    [2, '点', '\\dot{x}'], [8, '波浪', '\\tilde{x}'], [5, '撇', "x'"]] as const) {
    testFormula(name, [...char(120, 3, [id]), ...chars('+1')], expected + '+1')
  }
  testFormula('函数、中文和空格', [...chars('sin', 2), ...chars('x+'), ...chars('ln', 2), ...chars('z+'), ...chars('max', 2),
    ...char(old ? 0xeb03 : 0xef03, 24), ...chars('高度', 12)], '\\sin x+\\ln z+\\max\\:\\text{高度}')
  testFormula('希腊字母', chars('αΓ'), '\\alpha\\Gamma')
  testFormula('粗体向量', chars('v', 7), '\\boldsymbol{v}')
  testFormula('狄拉克括号', tmpl(old ? 45 : 30, old ? 0 : 3, one('x'), one('y')), '\\left\\langle x\\middle\\vert y\\right\\rangle')
  const local = (n: number, face: number) => old ? char(0xf000 + n, face) : [2, 0x24, face + 128, n]
  testFormula('Symbol 字库位置', local(0xb3, 6), '\\ge')
  testFormula('MT Extra 字库位置', local(0x4d, 11), '\\vdots')
  testFormula('MT Extra 反斜向省略号', local(0x4e, 11), '\\mathinner{⋰}')
  if (!old) {
    testFormula('单侧双层括号', tmpl(8, 1, one('a')), '\\llbracket a')
  }
  test(`MTEF ${v} · 未知模板与未知字保留可读的前后项`, () => {
    const bytes = equation(chars('u'), tmpl(91, 0, one('j'), line(char(0xe888))), chars('+v'))
    assert.deepEqual(mtefToLatex(bytes), { latex: 'uj\\text{?}+v', partial: true })
    assert.equal(mtefToLatex(equation(char(0xe888))), null)
  })
  test(`MTEF ${v} · 截断、超深嵌套和超大矩阵均有界退出`, () => {
    assert.equal(mtefToLatex(Uint8Array.from([...header(v), ...tag(2)])), null)
    assert.equal(mtefToLatex(equation([...tag(5), 1, 1, 1, 255, 255])), null)
    let nested = chars('a')
    for (let i = 0; i < 80; i++) nested = line(nested)
    assert.equal(mtefToLatex(equation(nested)), null)
  })
}
