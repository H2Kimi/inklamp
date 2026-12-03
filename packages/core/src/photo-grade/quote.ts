/**
 * 报价用的 token 估算（纯函数；单价由 server 按当前服务商和型号给）。宁高勿低。
 * 2026-12 用 deepseek-flash 实测：判一道题（关思考）输入约 1.5–3 千、输出约 400–900；
 * 配要点给了参考解答时（关思考）输出约 600，没给时要自己做一遍（思考 low）约 2–4 千。
 */
import { roughTokens } from '../llm/pricing.ts'
import type { RubricItem } from '../mock/types.ts'
import { PHOTO_GRADE_SYSTEM, PHOTO_RUBRIC_SYSTEM } from './prompt.ts'

/** 一张照片转出来的文字大约多少 token（手写一页解答） */
export const TOKENS_PER_PHOTO = 700

export interface TokenEstimate {
  input: number
  output: number
}

export function gradeTokens(x: { stem: string; reference: string; rubric: RubricItem[] | number; photos: number; transcript?: string }): TokenEstimate {
  const items = typeof x.rubric === 'number' ? x.rubric : x.rubric.length
  const rubricText = typeof x.rubric === 'number' ? 60 * x.rubric : roughTokens(x.rubric.map((r) => r.text).join('\n'))
  const student = x.transcript !== undefined ? roughTokens(x.transcript) : x.photos * TOKENS_PER_PHOTO
  return {
    input: roughTokens(PHOTO_GRADE_SYSTEM) + 120 + roughTokens(x.stem) + roughTokens(x.reference) + rubricText + student,
    output: 300 + 110 * Math.max(1, items),
  }
}

export function rubricTokens(x: { stem: string; reference?: string }): TokenEstimate {
  return {
    input: roughTokens(PHOTO_RUBRIC_SYSTEM) + 100 + roughTokens(x.stem) + roughTokens(x.reference ?? ''),
    output: x.reference?.trim() ? 900 : 4000,
  }
}
