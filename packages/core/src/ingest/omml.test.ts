import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ommlToLatex, normalizeLatex, eqFieldToLatex } from './index.ts'

const M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'
/** 包成带命名空间声明的 oMath */
const om = (inner: string) => `<m:oMath ${M}>${inner}</m:oMath>`
const r = (t: string, rPr = '') => `<m:r>${rPr}<m:t>${t}</m:t></m:r>`
const sty = (v: string) => `<m:rPr><m:sty m:val="${v}"/></m:rPr>`
const e = (x: string) => `<m:e>${x}</m:e>`
const d = (beg: string | null, end: string | null, inner: string) =>
  `<m:d><m:dPr>${beg === null ? '' : `<m:begChr m:val="${beg}"/>`}${end === null ? '' : `<m:endChr m:val="${end}"/>`}<m:ctrlPr/></m:dPr>${inner}</m:d>`
const mat = (rows: string[][]) =>
  `<m:m><m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="${rows[0].length}"/></m:mcPr></m:mc></m:mcs></m:mPr>${rows
    .map((row) => `<m:mr>${row.map((c) => e(r(c))).join('')}</m:mr>`)
    .join('')}</m:m>`

const cases: [string, string, string][] = [
  ['分式', om(`<m:f><m:num>${r('a+b')}</m:num><m:den>${r('2')}</m:den></m:f>`), '\\frac{a+b}{2}'],
  ['线性分式', om(`<m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num>${r('1')}</m:num><m:den>${r('n')}</m:den></m:f>`), '1/n'],
  ['下标', om(`<m:sSub>${e(r('x'))}<m:sub>${r('ij')}</m:sub></m:sSub>`), 'x_{ij}'],
  ['上下标', om(`<m:sSubSup>${e(r('x'))}<m:sub>${r('1')}</m:sub><m:sup>${r('2')}</m:sup></m:sSubSup>`), 'x_1^2'],
  ['转置用正体', om(`<m:sSup>${e(r('A'))}<m:sup>${r('T', sty('p'))}</m:sup></m:sSup>`), 'A^{\\mathrm{T}}'],
  ['逆矩阵', om(`<m:sSup>${e(r('P'))}<m:sup>${r('−1')}</m:sup></m:sSup>`), 'P^{-1}'],
  ['左上下标', om(`<m:sPre><m:sub>${r('n')}</m:sub><m:sup>${r('m')}</m:sup>${e(r('C'))}</m:sPre>`), '{}_n^mC'],
  ['平方根', om(`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${e(r('2'))}</m:rad>`), '\\sqrt{2}'],
  ['n 次根', om(`<m:rad><m:deg>${r('3')}</m:deg>${e(r('x+1'))}</m:rad>`), '\\sqrt[3]{x+1}'],
  ['默认圆括号', om(`${r('f')}${d(null, null, e(r('x')))}`), 'f(x)'],
  ['括号包分式用 left/right', om(d('(', ')', e(`<m:f><m:num>${r('1')}</m:num><m:den>${r('2')}</m:den></m:f>`))), '\\left(\\frac{1}{2}\\right)'],
  ['绝对值', om(d('|', '|', e(r('A')))), '|A|'],
  ['花括号要转义', om(d('{', '}', e(r('x')))), '\\{x\\}'],
  ['尖括号', om(d('⟨', '⟩', e(r('a,b')))), '\\langle a,b\\rangle'],
  ['pmatrix', om(d('(', ')', e(mat([['1', '0'], ['0', '1']])))), '\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix}'],
  ['默认括号的矩阵', om(d(null, null, e(mat([['a', 'b']])))), '\\begin{pmatrix}a&b\\end{pmatrix}'],
  ['bmatrix', om(d('[', ']', e(mat([['1', '2'], ['3', '4']])))), '\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}'],
  ['行列式', om(d('|', '|', e(mat([['a', 'b'], ['c', 'd']])))), '\\begin{vmatrix}a&b\\\\c&d\\end{vmatrix}'],
  ['范数矩阵', om(d('‖', '‖', e(mat([['x']])))), '\\begin{Vmatrix}x\\end{Vmatrix}'],
  ['分段（m:m）', om(d('{', '', e(mat([['x+y=1'], ['x−y=0']])))), '\\begin{cases}x+y=1\\\\x-y=0\\end{cases}'],
  [
    '分段（m:eqArr）',
    om(d('{', '', e(`<m:eqArr>${e(r('x,&amp;x≥0'))}${e(r('−x,&amp;x&lt;0'))}</m:eqArr>`))),
    '\\begin{cases}x,&x\\ge0\\\\-x,&x<0\\end{cases}',
  ],
  ['方程组对齐', om(`<m:eqArr>${e(r('a&amp;=1'))}${e(r('b&amp;=2'))}</m:eqArr>`), '\\begin{aligned}a&=1\\\\b&=2\\end{aligned}'],
  ['无括号矩阵', om(mat([['1', '2']])), '\\begin{matrix}1&2\\end{matrix}'],
  ['矩阵里的省略号', om(d('(', ')', e(mat([['1', '⋯'], ['⋮', '⋱']])))), '\\begin{pmatrix}1&\\cdots\\\\\\vdots&\\ddots\\end{pmatrix}'],
  [
    '求和',
    om(`<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/></m:naryPr><m:sub>${r('i=1')}</m:sub><m:sup>${r('n')}</m:sup>${e(`<m:sSub>${e(r('a'))}<m:sub>${r('i')}</m:sub></m:sSub>`)}</m:nary>`),
    '\\sum_{i=1}^na_i',
  ],
  [
    '积分（默认符号）',
    om(`<m:nary><m:naryPr><m:limLoc m:val="subSup"/></m:naryPr><m:sub>${r('0')}</m:sub><m:sup>${r('1')}</m:sup>${e(r('f(x)dx'))}</m:nary>`),
    '\\int_0^1f(x)dx',
  ],
  ['隐藏上下限', om(`<m:nary><m:naryPr><m:chr m:val="∮"/><m:subHide m:val="1"/><m:supHide m:val="1"/></m:naryPr><m:sub/><m:sup/>${e(r('F'))}</m:nary>`), '\\oint F'],
  ['重音默认 hat', om(`<m:acc>${e(r('x'))}</m:acc>`), '\\hat{x}'],
  ['向量箭头', om(`<m:acc><m:accPr><m:chr m:val="⃗"/></m:accPr>${e(r('a'))}</m:acc>`), '\\vec{a}'],
  ['长横线', om(`<m:acc><m:accPr><m:chr m:val="̅"/></m:accPr>${e(r('AB'))}</m:acc>`), '\\overline{AB}'],
  ['上划线', om(`<m:bar><m:barPr><m:pos m:val="top"/></m:barPr>${e(r('z'))}</m:bar>`), '\\overline{z}'],
  ['函数', om(`<m:func><m:fName>${r('sin', sty('p'))}</m:fName>${e(r('x'))}</m:func>`), '\\sin x'],
  ['自定义算子', om(`<m:func><m:fName>${r('rank', sty('p'))}</m:fName>${e(d('(', ')', e(r('A'))))}</m:func>`), '\\operatorname{rank}(A)'],
  [
    '极限',
    om(`<m:func><m:fName><m:limLow>${e(r('lim', sty('p')))}<m:lim>${r('x→0')}</m:lim></m:limLow></m:fName>${e(r('f(x)'))}</m:func>`),
    '\\lim_{x\\to0}f(x)',
  ],
  ['下括号', om(`<m:groupChr>${e(r('a+b'))}</m:groupChr>`), '\\underbrace{a+b}'],
  ['上方加字', om(`<m:limUpp>${e(r('='))}<m:lim>${r('def')}</m:lim></m:limUpp>`), '\\overset{def}{=}'],
  ['方框', om(`<m:borderBox>${e(r('E=mc'))}</m:borderBox>`), '\\boxed{E=mc}'],
  ['组合数', om(d('(', ')', e(`<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${r('n')}</m:num><m:den>${r('k')}</m:den></m:f>`))), '\\binom{n}{k}'],
  ['希腊与关系符号', om(r('α≠β, λ≤μ≥ν, x∈ℝ, a×b·c, n→∞, ⋯')), '\\alpha\\ne\\beta,\\ \\lambda\\le\\mu\\ge\\nu,\\ x\\in\\mathbb{R},\\ a\\times b\\cdot c,\\ n\\to\\infty,\\ \\cdots'],
  ['大写希腊', om(r('ΔΣΩΑ')), '\\Delta\\Sigma\\Omega A'],
  ['双线体', om(r('R', '<m:rPr><m:scr m:val="double-struck"/><m:sty m:val="p"/></m:rPr>')), '\\mathbb{R}'],
  ['正文文字', om(`${r('x')}${r('当且仅当', '<m:rPr><m:nor/></m:rPr>')}${r('y')}`), 'x\\text{当且仅当}y'],
  ['公式里夹中文', om(r('x=1或2')), 'x=1\\text{或}2'],
  ['数学字母区', om(r('𝑥+𝐀')), 'x+\\mathbf{A}'],
  ['特殊字符转义', om(r('{a}&amp;50%')), '\\{a\\}\\&50\\%'],
  ['组合附加符', om(r('x̄')), '\\bar{x}'],
  ['零宽字符去掉', om(r('a=​')), 'a='],
  ['上标底是括号', om(`<m:sSup>${e(d('(', ')', e(r('A+B'))))}<m:sup>${r('2')}</m:sup></m:sSup>`), '(A+B)^2'],
  // 底是多字符文字（LibreOffice 常见）：上下标挂在最后一个字符上
  ['上标底是多个字母', om(`<m:sSup>${e(r('AB'))}<m:sup>${r('k')}</m:sup></m:sSup>`), 'AB^k'],
  ['下标底带标点（LibreOffice）', om(`<m:sSub>${e(r('x'))}<m:sub>${r('1')}</m:sub></m:sSub><m:sSub>${e(r(',x', '<m:rPr><m:lit/><m:nor/></m:rPr>'))}<m:sub>${r('2')}</m:sub></m:sSub>`), 'x_1,x_2'],
  ['m:nor 的公式片段按公式处理（LibreOffice）', om(r('AX=β', '<m:rPr><m:lit/><m:nor/></m:rPr>')), 'AX=\\beta'],
  ['m:nor 的英文单词排成 \\text', om(`${r('x')}${r(' otherwise', '<m:rPr><m:nor/></m:rPr>')}`), 'x\\text{ otherwise}'],
  ['函数名作底', om(`<m:sSup>${e(r('sin', sty('p')))}<m:sup>${r('2')}</m:sup></m:sSup>${r('x')}`), '\\sin^2x'],
  ['幻影', om(`<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr>${e(r('x'))}</m:phant>`), '\\phantom{x}'],
]

for (const [name, xml, want] of cases) {
  test(`ommlToLatex：${name}`, () => {
    assert.equal(ommlToLatex(xml), want)
  })
}

test('ommlToLatex：片段没有命名空间声明也能转', () => {
  assert.equal(ommlToLatex('<m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath>'), 'x+1')
})

test('ommlToLatex：前缀不是 m 时按命名空间 URI 识别', () => {
  const xml = `<mm:oMath xmlns:mm="http://schemas.openxmlformats.org/officeDocument/2006/math"><mm:sSup><mm:e><mm:r><mm:t>x</mm:t></mm:r></mm:e><mm:sup><mm:r><mm:t>2</mm:t></mm:r></mm:sup></mm:sSup></mm:oMath>`
  assert.equal(ommlToLatex(xml), 'x^2')
})

test('ommlToLatex：oMathPara 多行用 \\\\ 连接', () => {
  const xml = `<m:oMathPara ${M}><m:oMath>${r('a=1')}</m:oMath><m:oMath>${r('b=2')}</m:oMath></m:oMathPara>`
  assert.equal(ommlToLatex(xml), 'a=1 \\\\ b=2')
})

test('ommlToLatex：Word 实际写法（带 w:rPr、m:ctrlPr、函数应用符）', () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const xml = `<m:oMath ${M} ${W}><m:func><m:funcPr><m:ctrlPr><w:rPr><w:rFonts w:ascii="Cambria Math"/><w:i/></w:rPr></m:ctrlPr></m:funcPr><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr><m:t>cos</m:t></m:r></m:fName><m:e><m:r><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr><m:t>θ</m:t></m:r></m:e></m:func><m:r><m:t>⁡=</m:t></m:r><m:f><m:fPr><m:ctrlPr/></m:fPr><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>`
  assert.equal(ommlToLatex(xml), '\\cos\\theta=\\frac{1}{2}')
})

test('normalizeLatex：空白、\\left\\right、花括号、同义命令', () => {
  assert.equal(normalizeLatex('\\left( x_{1} \\right)^{2}'), normalizeLatex('(x_1)^2'))
  assert.equal(normalizeLatex('a \\leq b,\\ c\\neq d'), normalizeLatex('a\\le b,c\\ne d'))
  assert.equal(normalizeLatex('\\begin{pmatrix} 1 & -1 \\\\ 2 & 3 \\end{pmatrix}'), normalizeLatex('\\begin{pmatrix}1&−1\\\\2&3\\end{pmatrix}'))
  assert.notEqual(normalizeLatex('x_{12}'), normalizeLatex('x_{1}2^{}'))
})

test('eqFieldToLatex：常见 EQ 域', () => {
  assert.equal(eqFieldToLatex(' EQ \\f(1,2) '), '\\frac{1}{2}')
  assert.equal(eqFieldToLatex('eq \\r(,x+1)'), '\\sqrt{x+1}')
  assert.equal(eqFieldToLatex('eq \\r(3,x)'), '\\sqrt[3]{x}')
  assert.equal(eqFieldToLatex('EQ x\\s\\up6(2)'), 'x^{2}')
  assert.equal(eqFieldToLatex('EQ \\b\\lc\\{(\\a\\al\\co1(x+y=1,x-y=2))'), '\\begin{cases}x+y=1\\\\x-y=2\\end{cases}')
  assert.equal(eqFieldToLatex('EQ \\o\\ac(○,3)'), '③')
  assert.equal(eqFieldToLatex('EQ \\i\\su(i=1,n,a)'), '\\sum_{i=1}^{n}a')
  assert.equal(eqFieldToLatex('EQ \\b(\\a\\co2(1,2,3,4))'), '\\left(\\begin{matrix}1&2\\\\3&4\\end{matrix}\\right)')
})
