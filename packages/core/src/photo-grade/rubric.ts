/**
 * 程序算得出的题（换数题、认得出的往年题）不用模型配要点：按程序给的分步列要点，最后一条是最终答案。
 * 分值：最终答案占 4 成，其余几步平分（都按半分取整，差额补在第一步）。
 */
import type { PhotoRubric } from './types.ts'

/** 最多几条步骤要点（不含最终答案）；步骤多时相邻的并成一条 */
export const MAX_STEP_ITEMS = 4
/** 最终答案那一条占满分的比例 */
export const FINAL_SHARE = 0.4

const half = (x: number) => Math.round(x * 2) / 2

/** 步骤要点的文字：去掉句末句号，太长时截在公式外 */
function stepText(s: string): string {
  return s.trim().replace(/[。.]$/, '')
}

/** 把 n 步并成至多 k 组（相邻的并在一起） */
export function groupSteps(steps: string[], k = MAX_STEP_ITEMS): string[] {
  if (steps.length <= k) return steps
  const out: string[] = []
  const per = steps.length / k
  for (let i = 0; i < k; i++) {
    const part = steps.slice(Math.round(i * per), Math.round((i + 1) * per))
    if (part.length) out.push(part.join('；'))
  }
  return out
}

/** 分值：最终答案占 FINAL_SHARE，其余 n 条平分；按半分取整，总和等于 max */
export function splitScore(max: number, steps: number): number[] {
  if (steps <= 0) return [max]
  const final = Math.max(0.5, half(max * FINAL_SHARE))
  const rest = max - final
  const each = Math.max(0, Math.floor((rest / steps) * 2) / 2)
  const scores = Array.from({ length: steps }, () => each)
  scores[0] = half(scores[0] + rest - each * steps)
  return [...scores, final]
}

/**
 * 程序答案 → 评分要点。steps 是程序给的分步（「验算」那一步不算要点），answerContent 是给人看的答案（带 $）。
 */
export function programRubric(ex: { steps: string[]; answerContent: string }, max: number): PhotoRubric {
  const steps = groupSteps(ex.steps.filter((s) => !/^\s*验算/.test(s)).map(stepText).filter(Boolean))
  const scores = splitScore(max, steps.length)
  const items = [...steps.map((text, i) => ({ text, score: scores[i] })), { text: `最终答案：${ex.answerContent}`, score: scores[steps.length] }]
  const reference = [...ex.steps.map((s, i) => `${i + 1}. ${s.trim()}`), `答案：${ex.answerContent}`].join('\n')
  return { items, finalIndex: items.length - 1, reference, from: 'program' }
}
