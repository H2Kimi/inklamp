/**
 * 自测单屏幕上的「会 / 不会」：记成一次自评作答（grader self、把握按默认的 maybe），和练习页的自评同一套规则：
 * 「会」答对但没把握 → FSRS 记 Hard（弱证据，不会因此进复习期）；「不会」答错 → Again，考点回到要复习的状态，计划会排它。
 * 题目 id 写 sheet:<考点 id>：错题本只收往年题、换数题和课堂题，不会把它当成错题（没有题干）。
 */
import type { Attempt } from '../types.ts'
import type { SelfMark } from './types.ts'

export const SHEET_QID_PREFIX = 'sheet:'

export function sheetQuestionId(pointId: string): string {
  return `${SHEET_QID_PREFIX}${pointId}`
}

export function isSheetQuestionId(id: string): boolean {
  return id.startsWith(SHEET_QID_PREFIX)
}

export function isSelfMark(x: unknown): x is SelfMark {
  return x === 'know' || x === 'dontknow'
}

/** 一组的自评记录（存在 meta 表；只留最近一次） */
export interface StoredMark {
  mark: SelfMark
  at: string
  /** 本地日期 YYYY-MM-DD：同一天算同一轮自测 */
  day: string
}

/**
 * 再标一次时怎么办：
 * - 今天还没标过（或上次是别的天）→ record：记一次作答；
 * - 今天标过、一样 → noop；
 * - 今天「会」改成「不会」→ record：再记一次答错（复习信号要进去）；
 * - 今天「不会」改成「会」→ update：只改显示，已经记下的复习信号不撤回（自评是弱证据，宁可多复习一次）。
 */
export function remarkAction(prev: StoredMark | undefined, next: SelfMark, today: string): 'record' | 'update' | 'noop' {
  if (!prev || prev.day !== today) return 'record'
  if (prev.mark === next) return 'noop'
  return next === 'dontknow' ? 'record' : 'update'
}

/** 用时：前端量的（看到这一组到标完），夹在 5 秒到 10 分钟之间；没给按 60 秒 */
export function markSeconds(sec: unknown): number {
  const n = typeof sec === 'number' && Number.isFinite(sec) ? sec : 60
  return Math.round(Math.min(600, Math.max(5, n)))
}

/** 自评作答（不含 id 和 at，由调用方补） */
export function markAttempt(pointId: string, mark: SelfMark, seconds: unknown): Omit<Attempt, 'id' | 'at'> {
  return {
    pointId,
    questionId: sheetQuestionId(pointId),
    correct: mark === 'know',
    confidence: 'maybe',
    confidenceDefault: true,
    hints: 0,
    seconds: markSeconds(seconds),
    novel: false,
    grader: 'self',
  }
}
