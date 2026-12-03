/**
 * 记忆接口的服务层：课堂记录、偏好/记号/易错点/笔记、问过的问题、做题情况、看过的片段效果，改、删、清空。
 * 做题情况和看过的片段效果由作答（和观看记录）现算、只读。全部只在本机，不进课程包。
 */
import { learner } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import type { Course } from '../repo.ts'
import { loadStates } from '../repo.ts'
import { clipEffectMemories, loadLessonCtx, masteryFacts } from './common.ts'
import {
  type FactRow,
  type LessonLogRow,
  type OpenQuestionRow,
  clearMemory,
  deleteMemory,
  getFact,
  getLessonLog,
  getOpenQuestion,
  insertFact,
  listFacts,
  listLessonLogs,
  listOpenQuestions,
  updateFact,
  updateLessonLog,
  updateOpenQuestion,
} from './store.ts'

export function memoryPayload(ctx: AppContext, course: Course) {
  const lc = loadLessonCtx(ctx, course)
  const lessonRef = (id: string | null) => {
    const l = id ? lc.byId.get(id) : undefined
    return l ? { lessonNo: l.no, lessonTitle: l.title } : {}
  }
  const now = ctx.now()
  const phases = new Map(loadStates(ctx.db, course.id).map((s) => [s.pointId, learner.effectivePhase(s, now)]))
  return {
    lessonLogs: listLessonLogs(ctx.db, course.id).map((l) => logView(l, lessonRef(l.lessonId))),
    facts: listFacts(ctx.db, course.id).map((f) => factView(f, lessonRef(f.lessonId))),
    questions: listOpenQuestions(ctx.db, course.id).map((q) => questionView(q, lessonRef(q.lessonId))),
    mastery: masteryFacts(ctx, lc)
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      .map((m) => ({ id: `mastery:${m.pointId}`, pointId: m.pointId, pointName: m.pointName, total: m.total, wrong: m.wrong, lastAt: m.lastAt, lastCorrect: m.lastCorrect, phase: phases.get(m.pointId) ?? null, text: m.text })),
    // 看过的片段效果（新的在前；同一片段只留最近一次观看；还没复测的不列）
    clipViews: clipEffectMemories(ctx, lc).map((m) => ({ ...m, ...lessonRef(m.lessonId) })),
  }
}

type LessonRef = { lessonNo?: number; lessonTitle?: string }

export const logView = (l: LessonLogRow, ref: LessonRef = {}) => ({
  id: l.id, lessonId: l.lessonId, ...ref, sessionId: l.sessionId, summary: l.summary, performance: l.performance, createdAt: l.createdAt, updatedAt: l.updatedAt,
})

const sourceKind = (s: string): 'lesson' | 'tutor' | 'student' => (s.startsWith('lesson:') ? 'lesson' : s.startsWith('tutor:') ? 'tutor' : 'student')

export const factView = (f: FactRow, ref: LessonRef = {}) => ({
  id: f.id, kind: f.kind, text: f.text, source: f.source, sourceKind: sourceKind(f.source), lessonId: f.lessonId, ...ref, pointIds: f.pointIds,
  createdAt: f.createdAt, updatedAt: f.updatedAt,
})

export const questionView = (q: OpenQuestionRow, ref: LessonRef = {}) => ({
  id: q.id, text: q.text, status: q.status, answer: q.answer, lessonId: q.lessonId, ...ref, pointIds: q.pointIds, createdAt: q.createdAt, answeredAt: q.answeredAt,
})

export interface MemoryPatch {
  summary?: string[]
  performance?: string | null
  kind?: 'preference' | 'notation' | 'misconception' | 'note'
  text?: string
  status?: 'open' | 'answered'
  answer?: string | null
}

/** 改一条（按 id 前缀：log_ / fact_ / q_），返回改后的那条 */
export function patchMemory(ctx: AppContext, course: Course, id: string, p: MemoryPatch) {
  const at = ctx.now().toISOString()
  const { db } = ctx
  if (id.startsWith('mastery:')) throw new ApiError(400, '做题情况是按作答算出来的，不能改')
  if (id.startsWith('clip_view:')) throw new ApiError(400, '看片段的效果是按观看和之后的作答算出来的，不能改')
  if (id.startsWith('log_')) {
    if (p.summary !== undefined && p.summary.filter((s) => s.trim()).length === 0) throw new ApiError(400, '要点至少留一条')
    if (!updateLessonLog(db, course.id, id, { ...(p.summary ? { summary: p.summary.map((s) => s.trim()).filter((s) => s) } : {}), ...(p.performance !== undefined ? { performance: p.performance } : {}) }, at))
      throw new ApiError(404, '这条记忆不存在')
    return { lessonLog: logView(getLessonLog(db, course.id, id)!) }
  }
  if (id.startsWith('fact_')) {
    if (p.text !== undefined && !p.text.trim()) throw new ApiError(400, '内容不能为空')
    if (!updateFact(db, course.id, id, { ...(p.kind ? { kind: p.kind } : {}), ...(p.text ? { text: p.text.trim() } : {}) }, at)) throw new ApiError(404, '这条记忆不存在')
    return { fact: factView(getFact(db, course.id, id)!) }
  }
  if (id.startsWith('q_')) {
    if (p.text !== undefined && !p.text.trim()) throw new ApiError(400, '内容不能为空')
    if (!updateOpenQuestion(db, course.id, id, { ...(p.text ? { text: p.text.trim() } : {}), ...(p.status ? { status: p.status } : {}), ...(p.answer !== undefined ? { answer: p.answer } : {}) }, at))
      throw new ApiError(404, '这条记忆不存在')
    return { question: questionView(getOpenQuestion(db, course.id, id)!) }
  }
  throw new ApiError(404, '这条记忆不存在')
}

export function removeMemory(ctx: AppContext, course: Course, id: string): void {
  if (id.startsWith('mastery:')) throw new ApiError(400, '做题情况是按作答算出来的，不能删（要重来就删作答）')
  if (id.startsWith('clip_view:')) throw new ApiError(400, '看片段的效果是按观看和之后的作答算出来的，不能删')
  if (!deleteMemory(ctx.db, course.id, id)) throw new ApiError(404, '这条记忆不存在')
}

export function clearCourseMemory(ctx: AppContext, course: Course) {
  return clearMemory(ctx.db, course.id)
}

/** 学生自己加一条（偏好、记号、易错点、笔记） */
export function addFact(ctx: AppContext, course: Course, x: { kind: FactRow['kind']; text: string; lessonId?: string; pointIds?: string[] }) {
  const f = insertFact(ctx.db, course.id, { kind: x.kind, text: x.text.trim(), source: 'student', lessonId: x.lessonId ?? null, pointIds: x.pointIds ?? [] }, ctx.now().toISOString())
  return { fact: factView(f) }
}
