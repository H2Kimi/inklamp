/**
 * 公共课包的大纲格式（手写，全部自编）：章 → 课 → 知识点。生成脚本按它出题、排课、打包。
 * 知识点的分层按全国常见考法估计（必考 / 重点 / 了解），以学生自己的教材和老师为准。
 */

export type Tier = 'must' | 'key' | 'low'

/** 题型（和 core 的 ResponseType 同名的几种） */
export type QType = 'choice_single' | 'choice_multi' | 'blank' | 'math_steps' | 'short_text' | 'essay'

/** 人工编写、逐题核对过的题（模型出的题不够、或者出错太多时补上） */
export interface ManualQuestion {
  type: QType
  stem: string
  options?: string[]
  /** 选择题写字母；其他写最终答案（$LaTeX$） */
  answer: string
  /** 能直接敲出来的答案写法（填空、计算） */
  plain?: string
  /** 解答，一步一行，最后一行「答案：……」 */
  solution: string
  /** 计算、简答、论述的评分要点 */
  rubric?: { text: string; score: number }[]
}

export interface PointSpec {
  /** 课程内唯一的短 key（进考点 id，定了就别改） */
  key: string
  name: string
  aliases?: string[]
  /** 一句话说明（自己的话） */
  desc: string
  tier: Tier
  /** 计算题用这些母题生成（程序算答案），每个一道；同一个母题写两次就出两道（第二道换 seed） */
  families?: string[]
  /** 人工编写的题 */
  manual?: ManualQuestion[]
  /** 要模型起草的题型；不写按学科默认（见 build.ts 的 typesFor） */
  types?: QType[]
  /** 给出题的额外提示（考什么、别考什么） */
  hint?: string
  /** 起草时让模型先想一想（thinking: low，贵一些；只给容易算错的知识点开） */
  think?: true
  /** 计算题必须带程序核对用的 check */
  requireCheck?: true
}

export interface LessonSpec {
  /** 课程内唯一的短 key（进课 id） */
  key: string
  title: string
  /** 这节课学完能做到什么（一句话） */
  goal: string
  points: PointSpec[]
  /** 额外的前置课（key）；同一章的上一节课自动算前置 */
  prereqs?: string[]
}

export interface ChapterSpec {
  title: string
  lessons: LessonSpec[]
}

/** 模拟卷的一个大题 */
export interface MockSectionSpec {
  title: string
  response: QType
  count: number
  score: number
}

export interface CourseSpec {
  /** 包 id，也是文件名 */
  id: string
  version: number
  name: string
  /** 考点 id 前缀 */
  prefix: string
  subject: 'math' | 'history'
  intro: string
  note: string
  /** 起草题目时给模型的额外要求（记号、范围） */
  guide: string
  /** 线代按矩阵复算，高数、概率与物理按算式复算。 */
  check: 'matrix' | 'calculus' | 'probability' | 'physics' | 'none'
  chapters: ChapterSpec[]
  mock: { minutes: number; sections: MockSectionSpec[] }
  /** 人工抽查不收的题：题干里含这段文字就不收（会重新出一道） */
  rejects?: { text: string; reason: string }[]
  /** 人工改字：收下的题里（题干、选项、答案、解答、评分要点）出现 from 就换成 to */
  fixes?: { stem?: string; from: string; to: string; reason: string }[]
}

/** 每种题型的分值（练习卷里的；模拟卷按 mock.sections） */
export const SCORE: Record<QType, number> = {
  choice_single: 3,
  choice_multi: 3,
  blank: 3,
  math_steps: 10,
  short_text: 10,
  essay: 15,
}

export const TYPE_NAME: Record<QType, string> = {
  choice_single: '单项选择题',
  choice_multi: '多项选择题',
  blank: '填空题',
  math_steps: '计算题',
  short_text: '简答题',
  essay: '论述题',
}

export const allPoints = (c: CourseSpec): PointSpec[] => c.chapters.flatMap((ch) => ch.lessons.flatMap((l) => l.points))
export const allLessons = (c: CourseSpec): LessonSpec[] => c.chapters.flatMap((ch) => ch.lessons)

export const usesNumericCheck = (c: CourseSpec) => ['calculus', 'probability', 'physics'].includes(c.check)
