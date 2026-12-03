/**
 * 课堂、记忆、错题本助教用到的类型。只在 tutor 模块和 server 之间用，不进 types.ts 的公共契约。
 */
import type { Base, Tier } from '../types.ts'
import type { VariantFamilyId } from '../math/families.ts'

/* ============================== 课程表 ============================== */

export type LessonKind = 'basic' | 'exam'
export type LessonStatus = 'todo' | 'doing' | 'done' | 'skip'

export interface SyllabusLesson {
  /** 代码生成；重排时按「同名或 pointIds 重合 ≥ 一半」沿用旧 id */
  id: string
  /** 课号，从 1 开始，跨章连续编号 */
  no: number
  title: string
  kind: LessonKind
  /** exam 课对应的考点；basic 课可以列它支撑的考点（也可以为空） */
  pointIds: string[]
  /** 前置课的 id，只能指向前面的课 */
  prereqs: string[]
  goal: string
  keywords: string[]
}

export interface SyllabusChapter {
  title: string
  lessons: SyllabusLesson[]
}

export interface Syllabus {
  version: 1
  chapters: SyllabusChapter[]
}

/** 排课时给模型看的一个考点 */
export interface SyllabusPointInput {
  id: string
  name: string
  aliases: string[]
  tier: Tier
  papersHit: number
  papersTotal: number
  /** 每卷平均分值 */
  avgScore: number
  responseTypes: string[]
  /** 1–2 道题干摘要 */
  stems: string[]
}

export interface SyllabusInput {
  courseName: string
  base: Base
  points: SyllabusPointInput[]
  /** 划重点资料的文字（有的话） */
  outlineText?: string
  /** 课件标题（有的话） */
  slideTitles?: string[]
}

/* ============================== 分段计划 ============================== */

export type SegmentKind = 'concept' | 'steps' | 'memorize'

export interface LessonSegment {
  /** s1、s2… */
  key: string
  title: string
  goal: string
  kind: SegmentKind
  keywords: string[]
  pointIds: string[]
  /** 能出换数题的母题（代码按 familiesIn 判断，只有 steps 段有），没有为 null */
  family: VariantFamilyId | null
}

export interface LessonPlan {
  version: 1
  lessonId: string
  segments: LessonSegment[]
}

/* ============================== 记忆 ============================== */

export type MemoryFactKind = 'preference' | 'notation' | 'misconception' | 'note'

/** 取记忆时的一条候选（来自三张表，或者由作答现算的掌握与错误、看过的片段效果） */
export interface MemoryCandidate {
  /** 表里的 id；掌握与错误是 mastery:<pointId>；看过的片段效果是 clip_view:<观看 id> */
  id: string
  /** clip_view：看了某个 B 站片段之后 2 小时内这一段考点的复测对错（代码现算，只读） */
  kind: 'lesson_log' | MemoryFactKind | 'question' | 'mastery' | 'clip_view'
  text: string
  lessonId?: string
  pointIds: string[]
  /** 最近更新时间（ISO），用来算新近程度 */
  at: string
}

export interface SelectedMemory extends MemoryCandidate {
  /** m1、m2…（这次会话里的短编号） */
  ref: string
  score: number
}

/* ============================== 开场回顾 ============================== */

export interface RecapItem {
  lessonId: string
  no: number
  title: string
  /** ok 会了；problem 有问题；todo 还没上；skip 跳过了 */
  state: 'ok' | 'problem' | 'todo' | 'skip'
  /** 有问题时一句原因；还没上时「还没上」 */
  note?: string
  /** 有问题时那节课的首选片段 id（界面「回看片段」；GET /api/clips/:id 取详情）。读会话时现算，没有片段就不带 */
  clipId?: string
}

/* ============================== 每一轮 ============================== */

/** skip：这一段不会，先跳过（下次上这节课先补） */
export type StudentAction = 'start' | 'answer' | 'ask' | 'next' | 'rephrase' | 'hint' | 'check' | 'skip'

export interface LessonMeta {
  refs: string[]
  cites: string[]
  judge: 'correct' | 'wrong' | 'partial' | null
  advance: boolean
  end: boolean
  check: boolean
  options: string[]
  openQuestion: string | null
  remember: { kind: MemoryFactKind; text: string } | null
}

export const EMPTY_META: LessonMeta = Object.freeze({
  refs: [],
  cites: [],
  judge: null,
  advance: false,
  end: false,
  check: false,
  options: [],
  openQuestion: null,
  remember: null,
}) as LessonMeta

/** 对话历史里的一轮（给提示词拼装用） */
export interface HistoryTurn {
  role: 'student' | 'tutor'
  /** 学生轮：当时发给模型的那条消息原文；老师轮：正文（不含 META） */
  content: string
  /** 老师轮：当时的 META 原文（一行，含 @@META），拼历史时附在正文后面 */
  metaLine?: string
}

/** 往年题摘要或课件片段（不可信数据，提示词里和指令隔开） */
export interface Excerpt {
  /** S1、S2… */
  ref: string
  /** 例：「2024-2025 卷 · 三、计算题 · 10 分」「课件第 3 页」 */
  source: string
  text: string
  /** 认得出的往年题由程序从题干算出的中间结果和答案（math.exampleFactsText），可信，放在资料块外面 */
  computed?: string
}
