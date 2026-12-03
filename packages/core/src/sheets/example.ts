/**
 * 自测单每组的「典型题」：往年题或换数题，代码挑（不问模型）。
 * 答案来源：换数题、认得出的往年题由程序算；其余往年题用「看答案和思路」里存下的 AI 解答（取「答案：」那一行）；都没有就不带答案。
 */
import { clipMath } from '../tutor/mathtext.ts'
import { visibleLength } from './text.ts'

export interface ExampleCandidate {
  questionId: string
  stem: string
  score: number
  /** 例：2024-2025；没有为空串 */
  year: string
  /** 这道题在几套卷里出现过 */
  occurrences: number
  /** 有答案（程序算得出或存过 AI 解答） */
  hasAnswer: boolean
}

/** 题干太长（去掉公式后超过这么多字）打印时占地方，排在后面 */
export const LONG_STEM = 220

/**
 * 挑一道往年题：有答案的优先；题干不太长的优先；再按出现的卷数、分值、年份（新的在前）。
 * 没有候选返回 null。
 */
export function pickExample<C extends ExampleCandidate>(cands: C[]): C | null {
  if (!cands.length) return null
  const long = (c: C) => (visibleLength(c.stem) > LONG_STEM ? 1 : 0)
  return [...cands].sort(
    (a, b) =>
      Number(b.hasAnswer) - Number(a.hasAnswer) ||
      long(a) - long(b) ||
      b.occurrences - a.occurrences ||
      b.score - a.score ||
      b.year.localeCompare(a.year) ||
      a.stem.length - b.stem.length,
  )[0]
}

const ANSWER_LINE = /^[\s*_#>-]*(?:最终)?(答案|结论)\s*(?:为|是)?\s*[:：]\s*(.+)$/

/**
 * AI 解答的简短答案：最后一行「答案：……」或「结论：……」后面的内容（去掉加粗记号，在公式外截到 max 字）。
 * 找不到返回 null（自测单就不带答案）。
 */
export function shortAnswer(text: string, max = 160): string | null {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = ANSWER_LINE.exec(lines[i])
    if (!m) continue
    const body = m[2].replace(/\*\*/g, '').replace(/[。.\s]+$/, '').trim()
    const out = clipMath(body, max)
    if (out) return out
  }
  return null
}

/**
 * 换数题的 seed：同一门课、同一个考点、同一个母题总是同一道（屏幕和打印版对得上），
 * 和练习页随机出的题区分开。返回 1 到 10 亿。
 */
export function exampleSeed(courseId: string, pointId: string, family: string): number {
  // FNV-1a（不用 node:crypto，保持纯函数、前后端都能用）
  let h = 0x811c9dc5
  for (const ch of `${courseId}\u0000${pointId}\u0000${family}\u0000sheet`) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return (h % 1_000_000_000) + 1
}
