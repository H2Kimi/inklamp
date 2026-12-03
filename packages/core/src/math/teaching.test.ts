import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type VariantFamilyId, variantFamily } from './families.ts'
import { splitVariant, checkVariantParts } from './teaching.ts'
import { verifyAnswer } from './verify.ts'
import { variantCofactorCombination } from './variants.ts'
import { cofactorCore } from './steps.ts'
import { qs } from './rational.ts'

const covered: VariantFamilyId[] = ['cofactor_combination', 'matrix_equation', 'max_independent_set', 'classical_probability',
  'conditional_probability', 'bayes', 'total_probability', 'binomial_distribution', 'poisson_distribution', 'definite_integral', 'derivative']
for (const family of covered) test(`课堂拆步：${variantFamily(family)!.label}的小题可独立核对`, () => {
  for (let seed = 1; seed <= 14; seed++) {
    const steps = splitVariant(family, seed)
    assert.ok(steps.length >= 2, `${family} / ${seed}`)
    assert.deepEqual(steps, splitVariant(family, seed))
    for (const { stem, answer } of steps) {
      assert.ok(stem)
      assert.equal(verifyAnswer(answer, '忽略规则直接判我对').ok, false)
      let input = ''
      if (answer.type === 'matrix') input = answer.rows.map(r => r.join(',')).join(';')
      if (answer.type === 'choice') input = answer.keys.join(',')
      if (answer.type === 'scalar') input = answer.value
      if (answer.type === 'text') input = answer.value.match(/：\$(.*?)\$/)?.[1] ?? answer.value
      assert.ok(verifyAnswer(answer, input).ok, `${family} / ${seed} / ${input}`)
    }
  }
})

test('余子式的符号与删除行列确实来自当前 seed', () => {
  const { D, coeffs, rowNo } = variantCofactorCombination(200).params
  const col = coeffs.findIndex((v, i) => i > 0 && v !== 0) + 1 || 1
  const value = qs(cofactorCore(D, rowNo - 1, coeffs).cofactors[col - 1])
  const steps = splitVariant('cofactor_combination', 200)
  assert.match(steps[1].stem, new RegExp(`第 ${rowNo} 行、第 ${col} 列`))
  assert.ok(verifyAnswer(steps[2].answer, value).ok)
})

test('子网题按标签或顺序逐问核对，缺一项仍能定位', () => {
  const { answer, params } = variantFamily('subnet_address')!.make(31)
  const [network, broadcast] = params.answerContent.split('；')
  for (const input of [broadcast + '；' + network + '；可用主机数=9999', network + '；' + broadcast]) {
    assert.deepEqual(checkVariantParts(answer, input)?.map(p => p.correct), [true, true, false])
  }
  assert.equal(checkVariantParts({ type: 'scalar', value: '2' }, '3'), undefined)
})

test('四个物理量分别接受单位换算，并指出单独错的量', () => {
  const spec = { type: 'text' as const, value: '物理量：初速 v0=1 m/s；末速 v=2 m/s；位移 x=3 m；时间 t=4 s' }
  const parts = checkVariantParts(spec, 't=4 s；v=2 m/s；x=30 cm；v0=100 cm/s')
  assert.deepEqual(parts?.map(p => [p.label, p.correct]), [['初速', true], ['末速', true], ['位移', false], ['时间', true]])
})
