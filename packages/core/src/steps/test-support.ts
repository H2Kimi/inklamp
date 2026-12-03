import assert from 'node:assert/strict'
import { test } from 'node:test'
import { familiesIn, variantFamily } from '../math/families.ts'
import { exampleSteps } from '../math/steps.ts'
import type { VariantWithSteps } from '../math/variants.ts'
import { verifyAnswer } from '../math/verify.ts'

interface Sample { right: string | string[]; wrong: string | string[] }
interface Params { family: string; seed: number; answerContent: string }
export const seeds = [...Array.from({ length: 199 }, (_, i) => i), 2147483647]

function fullWidth(s: string): string {
  return s.toLowerCase().replace(/[!-~]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
}

export function property<P extends Params>(make: (seed: number) => VariantWithSteps<P>, solve: (p: P) => Sample) {
  const family = make(0).params.family
  test(`${family} 的 200 个种子可复算、可重放，等价答案通过，易错答案被指出`, () => {
    const registered = variantFamily(family)!, stems = new Set<string>()
    for (const seed of seeds) {
      const v = make(seed), tag = family + '/' + seed
      const ex = exampleSteps(registered.family, seed)
      assert.deepEqual(ex, { family, seed, stem: v.stem, answer: v.answer, answerContent: v.params.answerContent, ...v.explanation }, tag)
      assert.ok(ex.facts.length && ex.facts.every(f => f.name && f.value && f.text) && ex.steps.length >= 2, tag)
      assert.deepEqual(familiesIn(v.stem), [family], tag)
      stems.add(v.stem)
      const spec = JSON.parse(JSON.stringify(v.answer)), sample = solve(v.params)
      for (const input of [v.params.answerContent, ...[sample.right].flat().map(fullWidth)]) {
        const result = verifyAnswer(spec, input)
        assert.ok(result.ok, `${tag}，应通过：${input}。${result.reason}`)
      }
      for (const input of ['', ...[sample.wrong].flat()]) {
        const result = verifyAnswer(spec, input)
        assert.ok(!result.ok && result.reason, `${tag}，应指出错误：${input}`)
      }
    }
    assert.ok(stems.size >= 20, `${family} 题面变化过少：${stems.size}`)
  })
}
