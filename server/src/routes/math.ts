/**
 * 答案核算（math.verifyAnswer）与母题变式（math 的变式生成器）。纯代码，不调模型。
 */
import { randomInt } from 'node:crypto'
import { Hono } from 'hono'
import { math } from '@exam/core'
import type { AnswerSpec } from '@exam/core'
import { type AppContext, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { VerifyBody, parseOr400 } from '../schemas.ts'

const MAX_SEED = 2 ** 31 - 1

export function mathRoutes(_ctx: AppContext): Hono {
  const r = new Hono()

  /** 核算答案：{ spec, input }，或 { mode: 'independent_set', vectors, input }（任意正确的极大无关组都算对） */
  r.post('/math/verify', async (c) => {
    const b = parseOr400(VerifyBody, await jsonBody(c), '核算参数')
    try {
      if ('mode' in b) {
        const vectors = b.vectors.map((v) => v.map((x) => math.q(x)))
        return c.json(math.verifyIndependentSet(vectors, b.input))
      }
      return c.json(math.verifyAnswer(b.spec as AnswerSpec, b.input))
    } catch (e) {
      throw new ApiError(400, `标准答案格式不对：${e instanceof Error ? e.message : String(e)}`)
    }
  })

  r.get('/math/variants', (c) =>
    c.json({ families: math.VARIANT_FAMILIES.map((f) => ({ id: f.family, label: f.label })) }),
  )

  /** 生成一道变式题；同一 seed 结果相同，不给 seed 就随机 */
  r.get('/math/variants/:family', (c) => {
    const fam = c.req.param('family')
    // 母题清单在 core（math.VARIANT_FAMILIES）；variantFamily 用 find，不会查到原型链上的 constructor 等
    const family = math.variantFamily(fam)
    if (!family) throw new ApiError(404, `没有这类母题：${fam}`)
    const s = c.req.query('seed')
    let seed: number
    if (s === undefined || s === '') seed = randomInt(0, MAX_SEED)
    else {
      seed = Number(s)
      if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) throw new ApiError(400, `seed 要是 0–${MAX_SEED} 的整数`)
    }
    const v = family.make(seed)
    return c.json({ family: fam, seed, stem: v.stem, answer: v.answer, params: v.params })
  })

  return r
}
