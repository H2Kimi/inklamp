/** 共享 AI 题只带题目与解答；程序核对的结果由收包方按题干重新算。 */
import { math, mock } from '@exam/core'
import type { z } from 'zod'
import { ApiError } from '../errors.ts'
import { PackGeneratedSchema } from '../schemas.ts'
import { genId, makeGenValidator, type GenQuestion } from './validate.ts'

export const GENERATED_FILE = 'generated-questions.jsonl'
type PackGenerated = z.infer<typeof PackGeneratedSchema>

export function packGenerated({ verified, ...q }: GenQuestion): PackGenerated {
  return PackGeneratedSchema.parse({ ...q, source: 'ai', verifiedKind: verified?.kind })
}

function recoverCheck(q: PackGenerated, kind: mock.CheckKind): mock.CheckSpec {
  const matrices = math.extractLatexMatrices(q.stem).map((m) => math.toRationalMatrix(m.rows))
  const second = kind === 'product' || kind === 'solve' ? matrices : [undefined]
  for (const A of matrices) {
    for (const B of second) {
      const check = { kind, A, ...(B ? { B } : {}) }
      const result = mock.runCheck(check)
      if (result && mock.claimMatches(result, q.answer)) return check
    }
  }
  throw new Error('题干和计算结果对不上')
}

export function readGenerated(rows: PackGenerated[], questionIds: ReadonlySet<string>): GenQuestion[] {
  const seen = new Set(questionIds)
  return rows.map((row) => {
    if (row.id !== genId(row.stem) || seen.has(row.id)) throw new ApiError(400, '课程包里的 AI 题编号重复或和题干不符')
    seen.add(row.id)
    try {
      const check = row.verifiedKind ? recoverCheck(row, row.verifiedKind) : undefined
      const answer = row.response === 'true_false' ? (row.answer === 'A' ? '对' : row.answer === 'B' ? '错' : '') : row.answer
      const validate = makeGenValidator({ ...row, count: 1, existing: new Set() })
      // 已按卷面分折算的要点可能四舍五入到零，导入时保留原分配。
      const rubric = row.rubric?.filter((r) => r.score > 0)
      const q = validate({ questions: [{ ...row, answer, check, rubric }] })[0]
      if (row.rubric && q.rubric) q.rubric = row.rubric
      if (row.verifiedKind && !q.verified) throw new Error('这个题型不支持程序核对')
      return q
    } catch {
      throw new ApiError(400, '课程包里的 AI 题或答案没有通过核对')
    }
  })
}
