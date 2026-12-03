/**
 * 自测单、一页纸给学生看的文字（纯函数）。
 */
import type { ExamForm, OnePageKind } from '../../api/sheets.ts'

export const TIER_LABEL: Record<'must' | 'key' | 'low', string> = { must: '必考', key: '重点', low: '低频' }

export const KIND_LABEL: Record<OnePageKind, string> = { define: '定义', formula: '公式', method: '方法', pitfall: '易错' }

export const FORM_LABEL: Record<ExamForm, string> = { closed: '闭卷', half: '半开卷', open: '开卷' }

/** 答案要点一行一条 */
export function answerLines(a: string): string[] {
  return a
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
}

/** 选择题选项写成「A. …」 */
export function optionLines(options?: string[]): string[] {
  return (options ?? []).map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`)
}

/** 自测单大约要几分钟（一组一分半） */
export function sheetMinutes(groups: number): number {
  return Math.max(5, Math.round((groups * 1.5) / 5) * 5)
}

/** 首页「下一步」的说明：「离考试还有 2 天 · 14 组，大约 20 分钟」 */
export function sheetStepMeta(daysLeft: number, groups: number | null): string {
  const when = daysLeft <= 0 ? '今天考试' : `离考试还有 ${daysLeft} 天`
  return groups ? `${when} · ${groups} 组，大约 ${sheetMinutes(groups)} 分钟` : when
}
