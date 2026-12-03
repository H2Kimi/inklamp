import assert from 'node:assert/strict'
import { test } from 'node:test'
import { familiesIn, variantFamily } from '../math/families.ts'
import { exampleSteps } from '../math/steps.ts'
import type { VariantWithSteps } from '../math/variants.ts'
import { verifyAnswer } from '../math/verify.ts'
import type { EconPart } from './answers.ts'
import type { EconGrade } from './verify.ts'

export const seeds = [...Array.from({ length: 199 }, (_, i) => i), 2147483647]
interface Params { family: string; seed: number; answerContent: string; answerParts: EconPart[] }
interface Sample { answers: (string | number)[]; at: number; wrong: string | number }
export const sample = (answers: Sample['answers'], at: number, wrong: Sample['wrong']): Sample => ({ answers, at, wrong })

function wide(s: string): string {
  return s.replace(/[!-~]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
}

/** 回代独立解的每一项，再只改一项，检查判分是否准确定位。 */
export function property<P extends Params>(make: (seed: number) => VariantWithSteps<P>, solve: (p: P) => Sample) {
  const id = make(0).params.family
  test(id + ' 的 200 个种子可复算、可重放、可逐问判分', () => {
    const registered = variantFamily(id)!, distinct = new Set<string>()
    for (const seed of seeds) {
      const v = make(seed), tag = id + '/' + seed, p = v.params
      const ex = exampleSteps(registered.family, seed)
      assert.deepEqual(ex, { family: id, seed, stem: v.stem, answer: v.answer, answerContent: p.answerContent, ...v.explanation }, tag)
      assert.ok(ex.facts.length >= 2 && ex.facts.every(f => f.text && f.value && f.name), tag)
      assert.ok(ex.steps.length >= 2 && ex.steps.every(s => /[一-龥]/.test(s)), tag)
      assert.deepEqual(familiesIn(v.stem), [id], tag)
      distinct.add(v.stem)
      const standard = JSON.parse(JSON.stringify(v.answer))
      const verify = (input: string) => verifyAnswer(standard, input) as EconGrade
      const { answers, at, wrong } = solve(p)
      assert.equal(answers.length, p.answerParts.length, tag)
      for (const input of [p.answerContent, wide(answers.join('；'))]) {
        const res = verify(input)
        assert.ok(res.ok && res.parts.every(r => r.ok), tag + ' ' + input + ' ' + res.reason)
        assert.deepEqual(res.parts.map(r => r.key), p.answerParts.map(r => r.key), tag)
      }
      const changed = [...answers]
      changed[at] = wrong
      const res = verify(changed.join('；'))
      assert.equal(res.ok, false, tag)
      assert.deepEqual(res.parts.filter(r => !r.ok).map(r => r.key), [p.answerParts[at].key], tag)
      assert.ok(res.reason && res.parts[at].reason, tag)
      const blank = verify('')
      assert.ok(!blank.ok && blank.parts.every(r => !r.ok), tag)
    }
    assert.ok(distinct.size >= 100, id + ' 的题面变化过少')
  })
}
