import { test } from 'node:test'
import assert from 'node:assert/strict'
import { math } from '@exam/core'
import { setup } from './test-helpers.ts'

test('答案核算：标量、矩阵、选择、极大无关组任意取法', async () => {
  const s = await setup({ llm: null })
  const c = s.client
  try {
    const ok = await c.json('POST', '/api/math/verify', 200, { json: { spec: { type: 'scalar', value: '-282' }, input: '−282' } })
    assert.equal(ok.ok, true)
    const wrong = await c.json('POST', '/api/math/verify', 200, { json: { spec: { type: 'scalar', value: '-282' }, input: '282' } })
    assert.equal(wrong.ok, false)
    assert.ok(wrong.reason)

    const mat = await c.json('POST', '/api/math/verify', 200, {
      json: { spec: { type: 'matrix', rows: [['1', '7'], ['0', '11'], ['1', '-8']] }, input: '1,7;0,11;1,-8' },
    })
    assert.equal(mat.ok, true)
    const matBad = await c.json('POST', '/api/math/verify', 200, {
      json: { spec: { type: 'matrix', rows: [[1, 7], [0, 11], [1, -8]] }, input: '1,7;0,11;1,8' },
    })
    assert.equal(matBad.ok, false)

    const choice = await c.json('POST', '/api/math/verify', 200, { json: { spec: { type: 'choice', keys: ['A', 'C'] }, input: 'ca' } })
    assert.equal(choice.ok, true)

    // 任意正确的极大无关组都算对（α1 α2 线性相关于 α3 时可以选别的）
    const vectors = [
      ['1', '0', '0'],
      ['0', '1', '0'],
      ['1', '1', '0'],
    ]
    const ind = await c.json('POST', '/api/math/verify', 200, {
      json: { mode: 'independent_set', vectors, input: 'α1,α3；α2=α3-α1' },
    })
    assert.equal(ind.ok, true, JSON.stringify(ind))

    await c.json('POST', '/api/math/verify', 400, { json: { spec: { type: 'scalar' }, input: '1' } })
    await c.json('POST', '/api/math/verify', 400, { json: { spec: { type: 'unknown', value: '1' }, input: '1' } })
    const badSpec = await c.json('POST', '/api/math/verify', 400, { json: { spec: { type: 'scalar', value: '不是数' }, input: '1' } })
    assert.match(badSpec.error, /标准答案/)
  } finally {
    await s.cleanup()
  }
})

test('母题变式：同一 seed 结果相同，答案和题干对得上', async () => {
  const s = await setup({ llm: null })
  const c = s.client
  try {
    const fams = (await c.json('GET', '/api/math/variants', 200)).families
    // 母题清单只在 packages/core/src/math/families.ts 维护一份（线代、概率、高数上下、大学物理…），这里直接对照它
    assert.deepEqual(fams.map((f: any) => f.id), math.VARIANT_FAMILIES.map((f) => f.family))
    for (const f of fams) {
      const a = await c.json('GET', `/api/math/variants/${f.id}?seed=7`, 200)
      const b = await c.json('GET', `/api/math/variants/${f.id}?seed=7`, 200)
      assert.deepEqual(a, b)
      assert.equal(a.seed, 7)
      assert.ok(a.stem.length > 10)
      assert.ok(a.answer.type)
      assert.equal(a.params.family, f.id)
      if (a.answer.type === 'text' && a.answer.value.startsWith('步骤题·')) {
        const grade = (input: string) => c.json('POST', '/api/math/verify', 200, { json: { spec: a.answer, input } })
        assert.equal((await grade(a.params.answerContent)).ok, true, f.id)
        assert.equal((await grade('还没算出')).ok, false, f.id)
      }
      const other = await c.json('GET', `/api/math/variants/${f.id}?seed=8`, 200)
      assert.notEqual(other.stem, a.stem)
    }
    // 矩阵方程变式：用核算接口验证自己的答案
    const v = await c.json('GET', '/api/math/variants/matrix_equation?seed=123', 200)
    const input = v.answer.rows.map((r: string[]) => r.join(',')).join(';')
    assert.equal((await c.json('POST', '/api/math/verify', 200, { json: { spec: v.answer, input } })).ok, true)
    // 不给 seed 就随机
    const r = await c.json('GET', '/api/math/variants/cofactor_combination', 200)
    assert.ok(Number.isInteger(r.seed))
    await c.json('GET', '/api/math/variants/nope', 404)
    // 原型链上的名字不能当成母题
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) await c.json('GET', `/api/math/variants/${name}`, 404)
    // 极大无关组变式：换一组正确的基也判对
    const mis = await c.json('GET', '/api/math/variants/max_independent_set?seed=5', 200)
    assert.equal(mis.answer.type, 'independent_set')
    const ok = await c.json('POST', '/api/math/verify', 200, { json: { spec: mis.answer, input: mis.answer.value } })
    assert.equal(ok.ok, true)
    await c.json('GET', '/api/math/variants/matrix_equation?seed=-1', 400)
    await c.json('GET', '/api/math/variants/matrix_equation?seed=1.5', 400)
  } finally {
    await s.cleanup()
  }
})
