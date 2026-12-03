/**
 * 计划页「到考试前每天的安排」（GET /api/plan/outlook，参数同 /api/plan）：第一天是今天的计划，之后假设照计划做完往后推的预估。
 */
import { request } from './client'
import type { PlanQuery } from './types'

export interface OutlookCourse {
  courseId: string
  courseName: string
  /** 这天上哪几节课（按课程表走的课） */
  lessonIds: string[]
  lessonNos: number[]
  /** 不按课程表时单独新学几个考点 */
  newPoints: number
  pretests: number
  /** 做几次题（练习、复习） */
  retrievals: number
}

export interface OutlookDay {
  /** YYYY-MM-DD */
  date: string
  minutes: number
  courses: OutlookCourse[]
}

export const getPlanOutlook = async (q?: PlanQuery, signal?: AbortSignal) =>
  (await request<{ days: OutlookDay[] }>('/api/plan/outlook', { query: q ? { ...q } : undefined, signal })).days

export interface RouteLesson {
  id: string
  status: 'todo' | 'doing' | 'done' | 'skip'
  placement: 'scheduled' | 'partial' | 'held' | 'done' | 'skip' | 'ordered' | 'later'
  gate?: 'unpassed' | 'deferred'
  wanted: boolean
  firstAction?: Pick<RouteItem, 'action' | 'pointId'>
  date: string | null
  minutes: number
  score: number
  heldScore: number
  directDependents: string[]
  dependents: string[]
}

export interface RouteItem {
  lessonId?: string
  pointId: string
  action: import('./types').PlanAction
  minutes: number
  start: string
  wholeLesson: boolean
}

export interface CourseRoute {
  courseId: string
  today: string | null
  hasPaperScores: boolean
  examDate: string | null
  account: { days: number; availableMin: number; neededMin: number; selectedScore: number; heldScore: number } | null
  lessons: RouteLesson[]
  days: { date: string; minutes: number; items: RouteItem[] }[]
}
