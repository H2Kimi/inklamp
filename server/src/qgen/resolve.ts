/**
 * AI 出的题（gen:…）在模拟卷之外的样子：错题本、错题本助教、「看答案和思路」都按题目 id 找题，
 * 往年题去卷子里找、换数题按 seed 重算，AI 出的题到这里找（mistakes.ts、lessons/tutor.ts、solutions.ts 各挂一行）。
 */
import type { Db } from '../db.ts'
import { getGen } from './store.ts'

export const isGenId = (id: string) => id.startsWith('gen:')

export interface GenRef {
  stem: string
  options?: string[]
  pointId: string
  score: number
  /** 答案经程序核对过 */
  verified: boolean
  verifiedAnswer?: string
  /** 程序核对过的答案和关键步骤（给助教当参考）；没核对过的为 undefined（助教读存下的「答案和思路」，标明可能有错） */
  answerText?: string
  /** 错题本、助教里写的来源 */
  source: string
}

export function genQuestionRef(db: Db, courseId: string, id: string): GenRef | null {
  const g = getGen(db, courseId, id)?.q
  if (!g) return null
  const verified = !!g.verified
  return {
    stem: g.stem,
    ...(g.options?.length ? { options: g.options } : {}),
    pointId: g.pointId,
    score: g.score,
    verified,
    ...(verified ? { verifiedAnswer: g.verified!.content, answerText: [g.reference ?? g.solution, `答案：${g.verified!.content}`].filter(Boolean).join('\n') } : {}),
    source: verified ? '模拟卷里 AI 出的题（答案由程序核对过）' : '模拟卷里 AI 出的题（答案是 AI 给的，可能有错）',
  }
}

/** 错题本里的出处（MistakeItem.code 上显示） */
export const GEN_LABEL = 'AI 出的题'
