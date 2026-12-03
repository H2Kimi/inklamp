/**
 * 自测单与一页纸（M2-G）的类型。只给 sheets 模块和 server/src/sheets 用，不进公共契约 types.ts。
 */

/** 进自测单、一页纸的分层（不考的不写） */
export type SheetTier = 'must' | 'key' | 'low'

/** 给模型看的一个考点（server 从生效视图、课程表、分段计划、课堂记录里拼） */
export interface SheetPointInput {
  id: string
  name: string
  aliases: string[]
  tier: SheetTier
  papersHit: number
  papersTotal: number
  /** 每卷平均分值 */
  avgScore: number
  /** 原卷题型（ResponseType） */
  responseTypes: string[]
  /** 往年题题干（分值高、年份新的在前） */
  stems: string[]
  /** 课上讲过的段：「段标题：目标」 */
  taught: string[]
  /** 课堂记录的要点（一行一条） */
  notes: string[]
  /** 学生自己暴露过的易错点（课堂记忆里的 misconception） */
  pitfalls: string[]
}

export interface SheetInput {
  courseName: string
  points: SheetPointInput[]
}

/** 自测单的一组（模型写的部分） */
export interface SelfTestGroupDraft {
  pointId: string
  /** 一句提问 */
  q: string
  /** 答案要点（一行一条，Markdown + $LaTeX$） */
  a: string
}

export type OnePageKind = 'formula' | 'define' | 'method' | 'pitfall'

/** 一页纸的一条（模型写的部分） */
export interface OnePageItemDraft {
  pointId: string
  kind: OnePageKind
  text: string
  /** 1–3：3 = 考场上推不出来、丢了就丢分 */
  imp: 1 | 2 | 3
}

/** 考试形式：闭卷 / 半开卷（可以带一张纸）/ 开卷 */
export type ExamForm = 'closed' | 'half' | 'open'

/** 自测单屏幕上的自评 */
export type SelfMark = 'know' | 'dontknow'
