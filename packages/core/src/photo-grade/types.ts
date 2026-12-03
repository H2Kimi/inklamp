/**
 * 拍照作答判分（M2-L）的共用类型。只在 photo-grade 模块里用，不进 types.ts 的公共契约。
 */
import type { RubricAward, RubricItem } from '../mock/types.ts'

export type { RubricAward, RubricItem }

/** 评分要点从哪来：program 程序按标准解法列的；ai AI 配的（模拟冲刺配的、AI 出题时带的、拍照判分时生成的） */
export type RubricFrom = 'program' | 'ai'

/** 一道题的评分要点 */
export interface PhotoRubric {
  items: RubricItem[]
  /** 第几条（从 0 开始）是最终答案；不知道为 -1 */
  finalIndex: number
  /** 参考答案（Markdown + $LaTeX$），给判分模型对照 */
  reference: string
  from: RubricFrom
}

/** 判分模型的输出（校验过） */
export interface PhotoGradeOutput {
  awards: { got: number; evidence: string | null; note?: string }[]
  /** 第一处出错的步骤：quote 是学生原文，why 是错在哪 */
  firstError: { quote: string | null; why: string } | null
  /** 学生写的最终答案（模型原样摘出）；没写为 null */
  final: string | null
  /** 哪一条要点是最终答案（从 1 开始）；没有这样的要点为 0 */
  finalItem: number
  comment: string
}

/** 程序核对最终答案的结论 */
export interface ProgramCheck {
  /** 程序读懂了学生的最终答案：true 对 / false 不对；读不懂、没写为 null（没核对） */
  ok: boolean | null
  /** 模型摘出的学生最终答案 */
  final: string | null
  /** 程序读到的规范写法 */
  normalized?: string
  /** 程序说的不对的原因（「第 3 行第 2 列不对」） */
  reason?: string
  /** 程序和 AI 的结论不一样，按程序改了分 */
  overrode: boolean
  /** 改之前 AI 给最终答案那一条的分 */
  aiGot?: number
}

/** 一次判分的结果（存进 photo_grades.result_json，原样给前端） */
export interface PhotoGradeResult {
  score: number
  max: number
  /** 得分到满分的 8 成、并且程序没说最终答案不对，算做对 */
  correct: boolean
  points: RubricAward[]
  comment: string
  firstError: { quote: string | null; why: string } | null
  /** 有程序答案的题才有 */
  program?: ProgramCheck
  /** 第几条是最终答案（从 0 开始，不知道为 -1） */
  finalIndex: number
  rubricFrom: RubricFrom
}
