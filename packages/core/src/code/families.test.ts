import assert from 'node:assert/strict'
import test from 'node:test'
import { familiesIn } from '../math/index.ts'
import { CODE_FAMILIES, fillTemplate, makeCodeVariant, resolveCodeQuestion, sameOutput } from './index.ts'

test('按行宽容地比较空白，保留词边界、大小写和中间空行', () => {
  assert.ok(sameOutput(' 甲  2\r\n\t乙\n', '\n甲\t2\n乙  '))
  for (const [a, b] of [['1 2', '12'], ['1\n2', '1 2'], ['a\n\nb', 'a\nb'], ['A', 'a'], ['1.0', '1']]) {
    assert.equal(sameOutput(a, b), false)
  }
  assert.ok(sameOutput('', ' \r\n'))
})

test('程序母题只按显式编号取题，数学考点无法误触发', () => {
  assert.equal(makeCodeVariant('c', 'matrix_equation', 1), undefined)
  assert.equal(makeCodeVariant('python', '函数的极限', 1), undefined)
  for (const family of CODE_FAMILIES) assert.ok(!familiesIn(family.label).some(id => String(id) === family.id))
  for (const id of ['code:c:prime:-1', 'code:c:prime:01', 'code:c:prime:2147483648', 'code:js:prime:1', 'variant:prime:1', 'code:c:constructor:0']) {
    assert.equal(resolveCodeQuestion(id), undefined)
  }
  assert.equal(fillTemplate('a={{1}}, b={{2}}', ['$&', '{{1}}']), 'a=$&, b={{1}}')
})

for (const family of CODE_FAMILIES) {
  test(`${family.label}的 200 个种子可复现，题面只公开作答所需内容`, () => {
    const samples = new Set()
    for (let seed = 0; seed < 200; seed++) {
      const c = makeCodeVariant('c', family.id, seed)!
      const py = makeCodeVariant('python', family.id, seed)!
      samples.add(c.question.sampleInput)
      assert.deepEqual(c.inputs, py.inputs)
      for (const v of [c, py]) {
        assert.deepEqual(resolveCodeQuestion(v.question.questionId), v)
        assert.ok(v.inputs.length > 0 && v.inputs.length <= 8)
        assert.equal(v.question.sampleInput, v.inputs[0])
        assert.equal(v.question.kind === 'output', v.inputs.length === 1)
        assert.doesNotMatch(v.reference, /\{\{\d+\}\}/)
        assert.ok(!('reference' in v.question) && !('inputs' in v.question) && !('expected' in v.question))
        if (v.question.kind === 'fill') assert.equal(v.question.starter.match(/\{\{\d+\}\}/g)?.length, v.question.blanks)
      }
    }
    assert.ok(samples.size >= 5)
  })
}
