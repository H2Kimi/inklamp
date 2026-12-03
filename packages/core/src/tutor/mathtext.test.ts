import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clipMath, mathBalanced, repairMath } from './mathtext.ts'
import { makeFinishValidator } from './finish.ts'
import { parseMeta } from './meta.ts'
import { LESSON_SYSTEM, renderAction } from './prompt.ts'
import type { LessonPlan } from './types.ts'

const MATRIX = '$\\begin{pmatrix}1&2&3\\\\0&1&2\\\\0&0&1\\end{pmatrix}$'

test('clipMath：不超长原样；超长只在公式外截，截到公式里就整段去掉；没闭合的公式去掉', () => {
  assert.equal(clipMath('  秩是  $r(A)=2$ ', 40), '秩是 $r(A)=2$')
  const s = `化成阶梯形 ${MATRIX} 后数非零行`
  // 截点落在矩阵里：整段公式去掉，结尾加省略号
  assert.equal(clipMath(s, 20), '化成阶梯形…')
  // 放得下公式：截在公式后面的正文里
  const n = Array.from(`化成阶梯形 ${MATRIX} 后数`).length
  assert.equal(clipMath(s, n + 1), `化成阶梯形 ${MATRIX} 后数…`)
  for (let max = 1; max <= Array.from(s).length + 2; max++) {
    const out = clipMath(s, max)
    assert.ok(Array.from(out).length <= max, `max=${max}`)
    assert.ok(mathBalanced(out), `max=${max}：${out}`)
  }
  assert.equal(clipMath('$$A=\\begin{pmatrix}1\\end{pmatrix}$$ 和 \\(x\\)', 100), '$$A=\\begin{pmatrix}1\\end{pmatrix}$$ 和 \\(x\\)')
  assert.equal(clipMath('价格 \\$5，公式 $x$', 100), '价格 \\$5，公式 $x$')
  assert.equal(clipMath(null, 10), '')
})

test('repairMath：库里以前截断的半截公式去掉，配对的不动', () => {
  assert.equal(repairMath('用行变换化简 $\\begin{pmatrix}...3&0\\\\1'), '用行变换化简')
  assert.equal(repairMath('转置 $A^{\\mathrm T}$，$(A'), '转置 $A^{\\mathrm T}$')
  assert.equal(repairMath('都配对 $x$ 和 $$y$$'), '都配对 $x$ 和 $$y$$')
  assert.equal(mathBalanced('$a$ $b'), false)
})

test('下课写回：要点、记忆、问题超长时不留半截公式', () => {
  const v = makeFinishValidator({ courseName: '线代', lessonNo: 5, lessonTitle: '秩', segments: [], transcript: [], checks: [], openQuestions: [], existingFacts: [] })
  const long = `阶梯形 ${MATRIX.replace('1&2&3', '1&2&3&4&5&6&7&8&9&10&11&12&13&14&15&16&17&18&19&20&21&22&23&24&25&26&27&28&29&30&31&32&33&34&35&36&37&38&39&40&41&42&43&44&45&46&47&48&49&50')} 非零行数就是秩`
  const out = v({
    summary: ['秩等于阶梯形非零行数', long],
    performance: `第一次把 ${'$a_{11}$ '.repeat(40)}算错`,
    facts: [{ kind: 'misconception', text: `把 ${MATRIX} ${'$x$ '.repeat(60)}` }],
    questions: [`为什么 ${'$r(A)$ '.repeat(40)}`],
    answered: [],
  })
  for (const s of [...out.summary, out.performance, ...out.facts.map((f) => f.text), ...out.questions]) assert.ok(mathBalanced(s), s)
  assert.equal(out.summary[1], '阶梯形…')
  // 正常长度的带矩阵要点整条保留（以前 80 字就截）
  const ok = v({ summary: ['a', `秩：${MATRIX} 有 3 个非零行`], performance: 'x', facts: [], questions: [], answered: [] })
  assert.equal(ok.summary[1], `秩：${MATRIX} 有 3 个非零行`)
})

test('META：remember、openQuestion、选项截断不切进公式', () => {
  const meta = parseMeta(`@@META ${JSON.stringify({ remember: { kind: 'note', text: `记住 ${'$\\det A$ '.repeat(40)}` }, openQuestion: `为什么 ${'$x$ '.repeat(80)}`, options: ['$\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}$'] })}`).meta
  assert.ok(meta.remember && mathBalanced(meta.remember.text) && meta.remember.text.length <= 200)
  assert.ok(meta.openQuestion && mathBalanced(meta.openQuestion))
  assert.deepEqual(meta.options, [], '放不下的公式选项去掉')
})

const plan: LessonPlan = {
  version: 1,
  lessonId: 'L7',
  segments: [
    { key: 's1', title: '从行阶梯形看秩', goal: '', kind: 'concept', keywords: [], pointIds: [], family: null },
    { key: 's2', title: '初等变换不改变秩', goal: '', kind: 'concept', keywords: [], pointIds: [], family: null },
    { key: 's3', title: '用初等变换求秩的步骤', goal: '', kind: 'steps', keywords: [], pointIds: ['p1'], family: 'matrix_equation' },
  ],
}

test('「下一段」：方括号写要进入的段，正文让模型直接讲，不评论跳段', () => {
  const p = renderAction({ action: 'next', plan, segment: 1, turnNo: 5 })
  assert.match(p, /^［第 5 轮｜学生要进入第 3\/3 段 s3「用初等变换求秩的步骤」｜本段有换数检查题｜这是最后一段］\n/)
  assert.match(p, /s2「初等变换不改变秩」到此为止，直接从 s3 的第一个点讲起/)
  assert.doesNotMatch(p, /当前第/)
  assert.match(LESSON_SYSTEM, /不要说「还没讲完」「不能跳」/)
  // 最后一段的「我会了」仍是收尾
  assert.match(renderAction({ action: 'next', plan, segment: 2, turnNo: 6 }), /^［第 6 轮｜当前第 3\/3 段 s3[^\n]*这是最后一段］\n学生说：我会了。（已经是最后一段/)
})

test('「没听懂」不是易错点：系统提示写明 misconception 只用于答错', () => {
  assert.match(LESSON_SYSTEM, /misconception 只用于学生答错、把概念搞混。学生说「没听懂」「换个讲法」「提示一下」不是误解/)
})

test('wrapBareMath：没写 $ 的公式补上，已有的公式、普通数字和英文单词不动', async () => {
  const { wrapBareMath } = await import('./mathtext.ts')
  assert.equal(wrapBareMath('不会用代数余子式 A_{ij}，不知道 A_{ij}=(-1)^{i+j}M_{ij}'), '不会用代数余子式 $A_{ij}$，不知道 $A_{ij}=(-1)^{i+j}M_{ij}$')
  assert.equal(wrapBareMath('按行展开时把 (-1)^{i+j} 的符号弄反'), '按行展开时把 $(-1)^{i+j}$ 的符号弄反')
  assert.equal(wrapBareMath('用 \\det A 算'), '用 $\\det A$ 算')
  assert.equal(wrapBareMath('已经写好 $A_{ij}$ 和 B_1。'), '已经写好 $A_{ij}$ 和 $B_1$。')
  for (const t of ['第 2 行第 2 列', '答成 -2，矩阵', 'r(A)=2', 'AB=BA 不成立', 'snake_case 变量', '移项时把 $AX=B-X$ 写成 $(A-kE)X=B$', 'A_{ij 没闭合'])
    assert.equal(wrapBareMath(t), t)
})
