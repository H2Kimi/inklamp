import type { AnswerSpec } from '@exam/core/types.ts'
import { verifyAnswer, type VerifyResult } from '@exam/core/math/verify.ts'

/** 手机与回导共用。空白用于「不会」，读不懂的算式留给学生修改。 */
export function gradeVariant(spec: AnswerSpec, input: string): VerifyResult {
  if (!input.trim()) return { ok: false, normalized: '' }
  try {
    const result = verifyAnswer(spec, input)
    if (!result.ok && /^(看不懂|没有读到)/.test(result.reason ?? '')) return { ...result, unreadable: true }
    return result
  } catch {
    return { ok: false, normalized: input, unreadable: true, reason: '这个写法没读懂，请改一下。' }
  }
}
