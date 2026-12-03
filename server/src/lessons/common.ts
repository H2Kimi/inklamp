/**
 * 课堂和助教共用：模型客户端检查、课程上下文（生效考点 + 课程表）、记忆候选、开场回顾的「有问题」原因、
 * 往年题和课件摘录、作答记账、SSE 输出。
 */
import { createHash, randomInt } from 'node:crypto'
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { learner, llm as llmMod, math, tutor } from '@exam/core'
import type { Attempt, ExamPoint, LlmClient } from '@exam/core'
import type { AppContext } from '../context.ts'
import { budgetApiError, budgetErrorExtra } from '../budget.ts'
import { ApiError, invalidKeyMessage, needKey } from '../errors.ts'
import { type EffectiveView, effectiveView, questionSource, syncMastery } from '../analysis.ts'
import { tx } from '../db.ts'
import { streamCapable, trackLlm } from '../llm.ts'
import { modelKeySource } from '../model-key.ts'
import { type Course, getPages, getState, insertAttempt, listCourseAttempts, listSources, saveState } from '../repo.ts'
import { matchVariants } from '../practice.ts'
import { clipMemories, pointResolver, topClipForLesson } from '../bili/index.ts'
import {
  type SyllabusRow,
  getSyllabus,
  listFacts,
  listLessonLogs,
  listOpenQuestions,
} from './store.ts'
import { verifiedLessonStatuses } from './progress.ts'

type SyllabusLesson = tutor.SyllabusLesson
type MemoryCandidate = tutor.MemoryCandidate

/* ============================== 模型 ============================== */

/** JSON 调用用的客户端（记 llm_calls）；没配 Key 抛 503 needKey */
export function jsonLlm(ctx: AppContext, courseId: string): LlmClient {
  const c = ctx.llm()
  if (!c) needKey()
  return trackLlm(c, ctx.db, { courseId, now: ctx.now })
}

/** 流式客户端；没配 Key（或客户端不支持流式）抛 503 needKey */
export function streamLlm(ctx: AppContext): llmMod.LlmStreamClient {
  const c = streamCapable(ctx.llm())
  if (!c) needKey()
  return c
}

/* ============================== 课程上下文 ============================== */

export interface LessonCtx {
  course: Course
  view: EffectiveView
  points: Map<string, ExamPoint>
  syl: SyllabusRow | undefined
  lessons: SyllabusLesson[]
  byId: Map<string, SyllabusLesson>
  status: (lessonId: string) => tutor.LessonStatus
}

export function loadLessonCtx(ctx: AppContext, course: Course, view?: EffectiveView): LessonCtx {
  const v = view ?? effectiveView(ctx.db, course.id)
  const syl = getSyllabus(ctx.db, course.id)
  const lessons = syl ? tutor.syllabusLessons(syl.syllabus) : []
  const st = verifiedLessonStatuses(ctx.db, course.id)
  return {
    course,
    view: v,
    points: new Map(v.points.map((p) => [p.id, p])),
    syl,
    lessons,
    byId: new Map(lessons.map((l) => [l.id, l])),
    status: (id) => st.get(id) ?? 'todo',
  }
}

export function lessonOr404(lc: LessonCtx, lessonId: string): SyllabusLesson {
  if (!lc.syl) throw new ApiError(404, '还没有课程表')
  const l = lc.byId.get(lessonId)
  if (!l) throw new ApiError(404, '这节课不在课程表里（可能刚重新排过课），刷新一下')
  return l
}

/** 考点所在的第一节考点课（没有就找提到它的基础课） */
export function lessonForPoint(lc: LessonCtx, pointId: string): SyllabusLesson | undefined {
  return lc.lessons.find((l) => l.kind === 'exam' && l.pointIds.includes(pointId)) ?? lc.lessons.find((l) => l.pointIds.includes(pointId))
}

/** 一节课的关键词：课的关键词 + 考点名和别名 + 各段关键词 */
export function lessonKeywords(lc: LessonCtx, lesson: SyllabusLesson, plan?: tutor.LessonPlan): string[] {
  const out = [...lesson.keywords, lesson.title]
  for (const id of lesson.pointIds) {
    const p = lc.points.get(id)
    if (p) out.push(p.name, ...p.aliases)
  }
  for (const s of plan?.segments ?? []) out.push(...s.keywords)
  return [...new Set(out.map((k) => k.trim()).filter((k) => k.length >= 2))]
}

/* ============================== 记忆候选 ============================== */

const CAUSE_TEXT: Record<string, string> = {
  concept_confusion: '概念混淆',
  misunderstanding: '没读懂题',
  memory_gap: '忘了',
  transfer_fail: '换了说法就不会',
  calc_slip: '计算失误',
  step_missing: '漏步骤',
  method_wrong: '方法不对',
}

/** 掌握与错误（代码从作答现算，不存表）：每个做错过的考点一条 */
export function masteryFacts(ctx: AppContext, lc: LessonCtx): { pointId: string; pointName: string; total: number; wrong: number; lastAt: string; lastCorrect: boolean; text: string }[] {
  const byPoint = new Map<string, { total: number; wrong: number; lastAt: string; lastCorrect: boolean; causes: Map<string, number> }>()
  for (const a of listCourseAttempts(ctx.db, lc.course.id)) {
    if (!lc.points.has(a.pointId)) continue
    const s = byPoint.get(a.pointId) ?? { total: 0, wrong: 0, lastAt: a.at, lastCorrect: a.correct, causes: new Map() }
    s.total++
    if (!a.correct) {
      s.wrong++
      if (a.cause) s.causes.set(a.cause, (s.causes.get(a.cause) ?? 0) + 1)
    }
    s.lastAt = a.at
    s.lastCorrect = a.correct
    byPoint.set(a.pointId, s)
  }
  const out = []
  for (const [pid, s] of byPoint) {
    if (s.wrong === 0) continue
    const name = lc.points.get(pid)!.name
    const causes = [...s.causes].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${CAUSE_TEXT[k] ?? k} ${n} 次`)
    const text = `「${name}」做过 ${s.total} 次，错 ${s.wrong} 次${causes.length ? `（${causes.join('，')}）` : ''}，最近一次${s.lastCorrect ? '做对了' : '做错了'}`
    out.push({ pointId: pid, pointName: name, total: s.total, wrong: s.wrong, lastAt: s.lastAt, lastCorrect: s.lastCorrect, text })
  }
  return out
}

export interface ClipEffectMemory {
  /** clip_view:<观看 id> */
  id: string
  clipId: string
  lessonId: string
  segmentKey: string
  upName: string
  pointIds: string[]
  correct: number
  wrong: number
  at: string
  text: string
}

/**
 * 看过的片段效果（代码现算，只读）：每次观看之后 2 小时内这一段考点的复测对错，写成一句话，
 * 例如「看了 X 讲的『…』后，复测做对 2 次」。同一个片段看过几次只留最近一次；还没有复测的不算。
 * 考点被合并过时按现在的考点 id 算。
 */
export function clipEffectMemories(ctx: AppContext, lc: LessonCtx, limit = 30): ClipEffectMemory[] {
  const resolve = pointResolver(ctx.db, lc.course.id, new Set(lc.points.keys()))
  const seen = new Set<string>()
  const out: ClipEffectMemory[] = []
  for (const m of clipMemories(ctx.db, lc.course.id, { limit: 200, resolve })) {
    const k = `${m.bvid}|${m.page}`
    if (seen.has(k)) continue
    seen.add(k)
    if (m.correct + m.wrong === 0) continue
    out.push({
      id: m.id, clipId: m.clipId, lessonId: m.lessonId, segmentKey: m.segmentKey, upName: m.upName, pointIds: m.pointIds,
      correct: m.correct, wrong: m.wrong, at: m.at, text: m.text,
    })
    if (out.length >= limit) break
  }
  return out
}

export function memoryCandidates(ctx: AppContext, lc: LessonCtx): MemoryCandidate[] {
  const { db } = ctx
  const cid = lc.course.id
  const out: MemoryCandidate[] = []
  for (const l of listLessonLogs(db, cid)) {
    const no = lc.byId.get(l.lessonId)?.no
    // 一段检查都没答就下课时，要点是空的（只留表现）
    const head = l.summary.length ? `${no ? `第 ${no} 课要点：` : ''}${l.summary.join('；')}` : `${no ? `第 ${no} 课` : '这节课'}还没讲完`
    const text = `${head}${l.performance ? `。表现：${l.performance}` : ''}`
    out.push({ id: l.id, kind: 'lesson_log', text, lessonId: l.lessonId, pointIds: lc.byId.get(l.lessonId)?.pointIds ?? [], at: l.updatedAt })
  }
  for (const f of listFacts(db, cid)) {
    out.push({ id: f.id, kind: f.kind, text: f.text, ...(f.lessonId ? { lessonId: f.lessonId } : {}), pointIds: f.pointIds, at: f.updatedAt })
  }
  for (const q of listOpenQuestions(db, cid)) {
    if (q.status !== 'open') continue
    out.push({ id: q.id, kind: 'question', text: q.text, ...(q.lessonId ? { lessonId: q.lessonId } : {}), pointIds: q.pointIds, at: q.createdAt })
  }
  for (const m of masteryFacts(ctx, lc)) out.push({ id: `mastery:${m.pointId}`, kind: 'mastery', text: m.text, pointIds: [m.pointId], at: m.lastAt })
  for (const m of clipEffectMemories(ctx, lc)) out.push({ id: m.id, kind: 'clip_view', text: m.text, lessonId: m.lessonId, pointIds: m.pointIds, at: m.at })
  return out
}

/** 最近上过的两节课（按课堂记录时间，不含 exclude） */
export function recentLessonIds(ctx: AppContext, courseId: string, exclude?: string): string[] {
  const seen: string[] = []
  for (const l of listLessonLogs(ctx.db, courseId)) {
    if (l.lessonId === exclude || seen.includes(l.lessonId)) continue
    seen.push(l.lessonId)
    if (seen.length >= 2) break
  }
  return seen
}

/** 给一节课（或助教对话）选记忆 */
export function pickMemories(
  ctx: AppContext,
  lc: LessonCtx,
  focus: { lesson?: SyllabusLesson; pointIds: string[]; keywords: string[] },
): tutor.SelectedMemory[] {
  const depth = focus.lesson ? tutor.prereqDepths(lc.lessons, focus.lesson.id, 2) : new Map<string, number>()
  const prereqPointIds = [...depth.keys()].flatMap((id) => lc.byId.get(id)?.pointIds ?? [])
  return tutor.selectMemories(memoryCandidates(ctx, lc), {
    ...(focus.lesson ? { lessonId: focus.lesson.id } : {}),
    prereqDepth: depth,
    recentLessonIds: recentLessonIds(ctx, lc.course.id, focus.lesson?.id),
    pointIds: focus.pointIds,
    prereqPointIds,
    keywords: focus.keywords,
    now: ctx.now(),
  })
}

/** 开场回顾里前置课「有问题」的原因：这节课记下的易错点，或者它的考点最近一次做错 */
export function recapProblem(ctx: AppContext, lc: LessonCtx): (lessonId: string) => string | undefined {
  const facts = listFacts(ctx.db, lc.course.id)
  const mastery = new Map(masteryFacts(ctx, lc).map((m) => [m.pointId, m]))
  return (lessonId) => {
    const mis = facts.find((f) => f.kind === 'misconception' && f.lessonId === lessonId)
    if (mis) return clip(mis.text, 28)
    const l = lc.byId.get(lessonId)
    for (const pid of l?.pointIds ?? []) {
      const m = mastery.get(pid)
      if (m && !m.lastCorrect) return `「${clip(m.pointName, 12)}」最近一次做错了`
    }
    return undefined
  }
}

/**
 * 开场回顾里「有问题」的旧课附上那节课的首选片段 id（界面「回看片段」）。读会话时现算：
 * 片段是后台找的，开课时可能还没找完；学生「换一个」隐藏了也要跟着变。
 * 优先选讲到出问题的考点的那一段（这节课记下的易错点的考点、最近一次做错的考点）。
 */
export function withRecapClips(ctx: AppContext, lc: LessonCtx, recap: tutor.Recap): tutor.Recap {
  if (!recap.items.some((it) => it.state === 'problem')) return recap
  const wrong = new Set(masteryFacts(ctx, lc).filter((m) => !m.lastCorrect).map((m) => m.pointId))
  const facts = listFacts(ctx.db, lc.course.id)
  return {
    ...recap,
    items: recap.items.map((it) => {
      if (it.state !== 'problem') return it
      const prefer = [
        ...facts.filter((f) => f.kind === 'misconception' && f.lessonId === it.lessonId).flatMap((f) => f.pointIds),
        ...(lc.byId.get(it.lessonId)?.pointIds ?? []).filter((p) => wrong.has(p)),
      ]
      const top = topClipForLesson(ctx, lc.course.id, it.lessonId, prefer)
      return top ? { ...it, clipId: top.id } : it
    }),
  }
}

/** 截短（超长时结尾加「…」）；不切进公式里，没闭合的公式去掉（见 core tutor/mathtext.ts） */
export function clip(s: string, max: number): string {
  return tutor.clipMath(s, max)
}

/* ============================== 资料摘录 ============================== */

/** 这些考点的往年题（年份新的在前、按题去重），最多 max 道；资料里的习题也在内，出处写「资料里的习题」（见 questionSource） */
export function pastQuestionExcerpts(lc: LessonCtx, pointIds: string[], max: number): { source: string; text: string; questionId: string }[] {
  const want = new Set(pointIds)
  const seen = new Set<string>()
  const out: { source: string; text: string; questionId: string; year: string; score: number }[] = []
  for (const p of lc.view.papers) {
    for (const q of p.questions) {
      const pid = lc.view.assignment[q.id]
      if (!pid || !want.has(pid) || seen.has(q.id)) continue
      seen.add(q.id)
      out.push({ questionId: q.id, year: p.year ?? '', score: p.sourceRole === 'exercises' ? 0 : q.score, source: questionSource(p, q), text: q.stem })
    }
  }
  // 大题优先（分值高的更能说明怎么考），再按年份新的在前；资料习题排在往年题后面
  out.sort((a, b) => b.score - a.score || b.year.localeCompare(a.year))
  return out.slice(0, max).map(({ source, text, questionId }) => ({ source, text, questionId }))
}

/**
 * 出处里的位置：分了页的（PDF、PPT）写「第 n 页」；整份只有一页的文字资料（.md、.txt）写命中处前面最近的小节标题
 * （例「第 6 页 全概率公式」），找不到标题才写「第 1 页」。
 */
function placeOf(p: { page: number; text: string; blocks?: { kind: string; text: string }[] }, at: number, single: boolean): string {
  if (single) {
    let title = ''
    let from = 0
    for (const b of p.blocks ?? []) {
      if (b.kind !== 'heading') continue
      const t = b.text.trim()
      const i = t ? p.text.indexOf(t, from) : -1
      if (i < 0) continue
      if (i > at) break
      title = t
      from = i + t.length
    }
    if (title) return `「${tutor.clipMath(title.replace(/\s+/g, ' '), 30)}」`
  }
  return `第 ${p.page} 页`
}

/**
 * 课件和教材（role = slides / textbook）里按关键词找片段：命中多的页优先，取命中处前后约 150 字。
 * 出处写文件名和位置（「第3章课件.pdf 第 12 页」「概率论课件.md「第 6 页 全概率公式」」）。
 */
export function slideSnippets(ctx: AppContext, courseId: string, keywords: string[], max: number): { source: string; text: string }[] {
  const kws = keywords.filter((k) => k.length >= 2)
  if (!kws.length) return []
  const hits: { source: string; text: string; n: number; textbook: boolean }[] = []
  for (const s of listSources(ctx.db, courseId)) {
    if (s.role !== 'slides' && s.role !== 'textbook') continue
    const pages = getPages(ctx.db, courseId, s.id)
    const name = tutor.clipMath(s.fileName, 40)
    for (const p of pages) {
      if (p.garbled) continue
      const n = tutor.keywordHits(p.text, kws)
      if (n === 0) continue
      const first = Math.min(...kws.map((k) => p.text.indexOf(k)).filter((i) => i >= 0))
      const from = Math.max(0, first - 150)
      hits.push({ source: `${name} ${placeOf(p, first, pages.length === 1)}`, text: p.text.slice(from, from + 320), n, textbook: s.role === 'textbook' })
    }
  }
  // 命中多的在前；一样多时课件在前（老师讲的范围）
  hits.sort((a, b) => b.n - a.n || Number(a.textbook) - Number(b.textbook))
  return hits.slice(0, max).map(({ source, text }) => ({ source, text }))
}

/* ============================== 作答 ============================== */

/**
 * 记一次作答并更新掌握度（同 POST /attempts）。在调用方的事务里调用也可以（嵌套用 SAVEPOINT）。
 */
export function recordAttempt(ctx: AppContext, courseId: string, view: EffectiveView, attempt: Attempt, input: string | null) {
  const { db } = ctx
  const nowIso = ctx.now().toISOString()
  let state = getState(db, courseId, attempt.pointId)
  if (!state) {
    syncMastery(db, courseId, nowIso, view)
    state = getState(db, courseId, attempt.pointId)
    if (!state) throw new ApiError(500, '掌握度状态初始化失败')
  }
  const res = learner.onAttempt(state, attempt, new Date(attempt.at))
  tx(db, () => {
    insertAttempt(db, courseId, attempt, input)
    saveState(db, res.state, nowIso)
  })
  return res
}

/** 只记作答、不动掌握度（模型判分不可靠，例如课堂里模型判错的概念题） */
export function recordAttemptOnly(ctx: AppContext, courseId: string, attempt: Attempt, input: string | null): void {
  insertAttempt(ctx.db, courseId, attempt, input)
}

/** 母题对应的考点：先看给的候选里能出这个母题的，再看全部生效考点 */
export function pointForFamily(lc: LessonCtx, family: math.VariantFamilyId, candidates: string[]): string | null {
  const live = candidates.filter((id) => lc.points.has(id))
  const stemsOf = (p: ExamPoint) => p.questionIds.map((qid) => lc.view.papers.flatMap((x) => x.questions).find((q) => q.id === qid)?.stem ?? '')
  for (const id of live) if (matchVariants(lc.points.get(id)!, stemsOf(lc.points.get(id)!)).some((v) => v.family === family)) return id
  if (live.length) return live[0]
  for (const p of lc.view.points) if (matchVariants(p, []).some((v) => v.family === family)) return p.id
  return null
}

export const randomSeed = () => randomInt(1, 1_000_000_000)

/**
 * 由几个部分确定的 seed（1 到 10 亿）：同一门课、同一节课、第几次开课、哪一段 → 同一道例题。
 * 重新上这节课（第 n+1 次）换一组数；评测重跑时提示词不变、能命中缓存。
 */
export function seedFor(...parts: (string | number)[]): number {
  const h = createHash('sha256').update(parts.join('\u0000')).digest()
  return (h.readUInt32BE(0) % 1_000_000_000) + 1
}

/* ============================== SSE ============================== */

export type Emit = (event: 'student' | 'delta' | 'check' | 'done' | 'error', data: unknown) => Promise<void>

/**
 * JSON 接口里的模型调用（排课、分段计划、下课写回）：模型那边的错误换成带状态码的中文错误。
 * 额度不够 402 `{ error: 这次要用的额度不够（已花 ¥x / 上限 ¥y）, budget: true, spentYuan, budgetYuan, budgetEditable }`；Key 无效、余额不足、服务出错、输出几次都不合格 502；其余原样抛出。
 * ctx 用来判断 Key 来自哪里（401 时提示去设置页还是改环境变量）。
 */
export async function withModel<T>(fn: () => Promise<T>, ctx?: AppContext): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ApiError) throw e
    if (e instanceof llmMod.BudgetExceededError) throw budgetApiError(ctx, e)
    if (e instanceof llmMod.LlmHttpError) {
      if (e.status === 401) throw new ApiError(502, invalidKeyMessage(ctx && modelKeySource(ctx)))
      if (e.status === 402) throw new ApiError(502, '模型账户余额不足（402）')
      throw new ApiError(502, `模型服务出错，稍后再试（${e.message.slice(0, 120)}）`)
    }
    if (e instanceof llmMod.LlmValidationError) throw new ApiError(502, `模型输出几次都不合格，稍后再试（${e.message.slice(0, 160)}）`)
    throw e
  }
}

/** 把错误变成给学生看的中文（不带内部细节和 Key） */
export function streamErrorMessage(e: unknown, ctx?: AppContext): {
  error: string; needKey?: boolean; budget?: boolean; spentYuan?: number; budgetYuan?: number; budgetEditable?: boolean; neededYuan?: number
} {
  if (e instanceof ApiError) return { error: e.message, ...(e.extra ?? {}) }
  if (e instanceof llmMod.BudgetExceededError) return { error: e.message, ...budgetErrorExtra(ctx, e) }
  if (e instanceof llmMod.LlmStreamError) return { error: '回复到一半断开了，这一轮没有保存，重试一下' }
  if (e instanceof llmMod.LlmHttpError) {
    if (e.status === 401) return { error: invalidKeyMessage(ctx && modelKeySource(ctx)) }
    if (e.status === 402) return { error: '模型账户余额不足（402）' }
    return { error: `模型服务出错，这一轮没有保存，重试一下（${e.message.slice(0, 120)}）` }
  }
  if (e instanceof llmMod.LlmValidationError) return { error: `模型输出不合格：${e.message.slice(0, 200)}` }
  if (e instanceof Error && e.name === 'AbortError') return { error: '已取消' }
  console.error('[lesson] 未处理的错误：', e instanceof Error ? (e.stack ?? e.message) : e)
  return { error: '服务器内部错误，这一轮没有保存' }
}

/**
 * 跑一个 SSE 流：事件按顺序写（delta 在途时不乱序）；浏览器断开时 signal 取消模型请求；
 * 出错写一条 error 事件；最后 release()（释放会话锁）。
 */
export function sseRun(c: Context, release: () => void, fn: (emit: Emit, signal: AbortSignal) => Promise<void>, ctx?: AppContext): Response {
  return streamSSE(c, async (stream) => {
    const ac = new AbortController()
    stream.onAbort(() => ac.abort())
    let chain: Promise<void> = Promise.resolve()
    const emit: Emit = (event, data) => {
      chain = chain.then(async () => {
        if (stream.aborted || stream.closed) return
        try {
          await stream.writeSSE({ event, data: JSON.stringify(data) })
        } catch {
          /* 浏览器已经断开 */
        }
      })
      return chain
    }
    try {
      await fn(emit, ac.signal)
    } catch (e) {
      await emit('error', streamErrorMessage(e, ctx))
    } finally {
      await chain
      release()
    }
  })
}

/** 同一个会话 / 对话同时只跑一轮 */
export class Locks {
  private held = new Set<string>()
  acquire(key: string, busyMessage: string): () => void {
    if (this.held.has(key)) throw new ApiError(409, busyMessage)
    this.held.add(key)
    let done = false
    return () => {
      if (done) return
      done = true
      this.held.delete(key)
    }
  }
  has(key: string): boolean {
    return this.held.has(key)
  }
}
