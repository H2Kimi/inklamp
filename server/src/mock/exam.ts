/**
 * 考场：开考、自动保存（兼心跳）、暂停、继续、交卷、时间到自动交卷，以及三种状态下给浏览器的样子：
 * - draft：卷子结构、题数、分值、预计用时、要不要花钱（报价）、准备进度
 * - doing / paused：卷面（不带答案和判法）、已保存的作答、标记、剩余时间
 * - submitted：成绩单、逐题的作答、参考答案和判分
 * 每次读写之前先结算计时：很久没收到保存就自动暂停（页面关了的时间不算），用完了就自动交卷。
 */
import { math, mock } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { effectiveView, examInfo, localDate } from '../analysis.ts'
import { tx } from '../db.ts'
import { type Course, getCourse } from '../repo.ts'
import { examLessonByPoint } from '../lessons/syllabus.ts'
import { publicMark } from '../public-courses/index.ts'
import { sampleMark } from '../sample/index.ts'
import { draftQuote, inputFor, templatePapers } from './assemble.ts'
import { aiGrading, gradeOnSubmit } from './grading.ts'
import { needsKeys, needsPrepare, prepareKeysInBackground, preparing } from './prepare.ts'
import { type ItemRow, type MockRow, getMock, listItems, listMocks, saveAnswer, saveFlag, saveMock } from './store.ts'

export function mockOr404(ctx: AppContext, mockId: string): { m: MockRow; course: Course } {
  const m = getMock(ctx.db, mockId)
  if (!m) throw new ApiError(404, '这套卷不存在')
  const course = getCourse(ctx.db, m.courseId)
  if (!course) throw new ApiError(404, '课程不存在')
  return { m, course }
}

const nowIso = (ctx: AppContext) => ctx.now().toISOString()

/** 交卷：停表，判程序核对和直接比对的题 */
export function submitMock(ctx: AppContext, course: Course, m: MockRow, reason: 'manual' | 'timeout', selfGrade?: boolean): MockRow {
  if (m.status === 'submitted') return m
  if (m.status === 'draft') throw new ApiError(409, '还没开考')
  const at = nowIso(ctx)
  const clock = reason === 'timeout' ? { ...m.clock, usedSec: m.clock.limitSec, runningSince: null } : mock.stopClock(m.clock, at)
  const next: MockRow = {
    ...m,
    status: 'submitted',
    clock: mock.stopClock(clock, at),
    options: { ...m.options, ...(selfGrade !== undefined ? { selfGrade } : {}) },
    submitReason: reason,
    submittedAt: at,
    updatedAt: at,
  }
  return tx(ctx.db, () => {
    saveMock(ctx.db, next)
    return gradeOnSubmit(ctx, course, next, listItems(ctx.db, m.id))
  })
}

/** 结算计时：自动暂停、时间到自动交卷 */
export function settle(ctx: AppContext, course: Course, m: MockRow, at = nowIso(ctx)): MockRow {
  if (m.status !== 'doing') return m
  const r = mock.settleClock(m.clock, at)
  if (r.event === 'timeout') return submitMock(ctx, course, { ...m, clock: r.clock }, 'timeout')
  if (r.event === 'auto_pause') {
    const next: MockRow = { ...m, status: 'paused', clock: r.clock, updatedAt: at }
    saveMock(ctx.db, next)
    return next
  }
  return m
}

export function startMock(ctx: AppContext, course: Course, m: MockRow): MockRow {
  if (m.status !== 'draft') return settle(ctx, course, m)
  const items = listItems(ctx.db, m.id)
  if (preparing(ctx, m.id) || needsPrepare(items)) throw new ApiError(409, '卷子还没准备好')
  const at = nowIso(ctx)
  const next: MockRow = { ...m, status: 'doing', clock: mock.startClock(mock.newClock(m.blueprint.minutes * 60), at), startedAt: at, updatedAt: at }
  saveMock(ctx.db, next)
  // 没有答案的往年题：开考后在后台配（判分时才用）
  if (needsKeys(items) && ctx.llm()) prepareKeysInBackground(ctx, m.id)
  return next
}

export function pauseMock(ctx: AppContext, course: Course, m0: MockRow): MockRow {
  const m = settle(ctx, course, m0)
  if (m.status !== 'doing') return m
  const at = nowIso(ctx)
  const next: MockRow = { ...m, status: 'paused', clock: mock.pauseClock(m.clock, at), updatedAt: at }
  saveMock(ctx.db, next)
  return next
}

export function resumeMock(ctx: AppContext, m: MockRow): MockRow {
  if (m.status !== 'paused') return m
  const at = nowIso(ctx)
  const next: MockRow = { ...m, status: 'doing', clock: mock.resumeClock(m.clock, at), updatedAt: at }
  saveMock(ctx.db, next)
  return next
}

export interface AnswerPatch {
  answers?: Record<string, mock.MockAnswer | null>
  flags?: Record<string, boolean>
}

/**
 * 时间到了、浏览器的作答晚到几秒（最后一次自动保存、时间到时随交卷带来的）：在这个宽限内照收，先存再按时间到交卷判分。
 * 不收的话，后端先结算到点、自动交卷，这几秒改的答案就丢了。
 */
export const TIME_UP_GRACE_SEC = 10

/** 只写作答和标记（不结算计时）：调用方确认在宽限之内 */
export function writeLateAnswers(ctx: AppContext, m: MockRow, patch: AnswerPatch): void {
  const ords = new Set(listItems(ctx.db, m.id).map((it) => it.ord))
  tx(ctx.db, () => {
    for (const [k, a] of Object.entries(patch.answers ?? {})) {
      const ord = Number(k)
      if (!ords.has(ord)) continue
      saveAnswer(ctx.db, m.id, ord, a, patch.flags?.[k])
    }
    for (const [k, f] of Object.entries(patch.flags ?? {})) {
      const ord = Number(k)
      if (!ords.has(ord) || (patch.answers && k in patch.answers)) continue
      saveFlag(ctx.db, m.id, ord, f)
    }
  })
}

/** 自动保存（也是心跳）：只在考试中、暂停中能存；交了卷 409（带 submitted，浏览器转去成绩单） */
export function saveAnswers(ctx: AppContext, course: Course, m0: MockRow, patch: AnswerPatch): MockRow {
  // 刚过点几秒：先把这次带来的作答存下，再结算（自动交卷时判的是存下之后的作答）
  const late = m0.status === 'doing' && (patch.answers || patch.flags) && mock.settleClock(m0.clock, nowIso(ctx)).event === 'timeout'
    && mock.overdueSec(m0.clock, nowIso(ctx)) <= TIME_UP_GRACE_SEC
  if (late) writeLateAnswers(ctx, m0, patch)
  const m = settle(ctx, course, m0)
  if (m.status === 'submitted') throw new ApiError(409, m.submitReason === 'timeout' ? '时间到了，已经自动交卷' : '已经交卷了', { submitted: true })
  if (m.status === 'draft') throw new ApiError(409, '还没开考')
  writeLateAnswers(ctx, m, patch)
  if (m.status !== 'doing') return m
  const at = nowIso(ctx)
  const next = { ...m, clock: mock.touchClock(m.clock, at), updatedAt: at }
  saveMock(ctx.db, next)
  return next
}

/* ============================== 给浏览器的样子 ============================== */

function sectionsView(m: MockRow) {
  return m.blueprint.sections.map((s) => ({ title: s.title, response: s.response, count: s.scores.length, total: s.scores.reduce((a, b) => a + b, 0) }))
}

function mockHead(ctx: AppContext, course: Course, m: MockRow) {
  const from = m.blueprint.from
  const mark = publicMark(course)
  const publicMock = from && mark && (mark.mockPaperIds ? mark.mockPaperIds.includes(from.paperId) : /^模拟卷\s*\d+$/.test(from.year ?? ''))
  return {
    id: m.id,
    courseId: m.courseId,
    courseName: course.name,
    length: m.length,
    status: m.status,
    minutes: m.blueprint.minutes,
    totalScore: m.blueprint.totalScore,
    questions: m.blueprint.sections.reduce((n, s) => n + s.scores.length, 0),
    sections: sectionsView(m),
    from: from ? { year: from.year ?? null, code: from.code ?? null, ...(publicMock ? { publicMock: true } : {}) } : null,
    createdAt: m.createdAt,
    startedAt: m.startedAt,
    submittedAt: m.submittedAt,
    submitReason: m.submitReason,
    selfGrade: !!m.options.selfGrade,
  }
}

export function clockView(ctx: AppContext, m: MockRow, at = nowIso(ctx)) {
  return {
    limitSec: m.clock.limitSec,
    usedSec: Math.round(mock.usedAt(m.clock, at)),
    remainingSec: Math.round(mock.remainingAt(m.clock, at)),
    running: !!m.clock.runningSince,
    pauses: mock.pauseStats(m.clock, at),
    serverNow: at,
  }
}

/** 往年原题、习题的出处：「2025–2026 1-B 往年卷」「资料里的习题」 */
function originText(it: ItemRow): string | null {
  const o = it.data.origin
  if (!o) return null
  if (o.exercise) return '资料里的习题'
  const paper = [o.year?.replace(/(\d{4})\s*-\s*(\d{4})/, '$1–$2'), o.code].filter(Boolean).join(' ')
  return paper ? `${paper} 往年卷` : '往年卷'
}

/** 考场里的一道题（不带答案和判法） */
function examItem(it: ItemRow) {
  // 旧卷把矩阵和通解都存成单行。读回时恢复输入方式，已经写过的自由文本也要保留。
  let { input } = it.data
  let answer = it.answer
  if (input.type === 'line') {
    const shape = inputFor(it.data.kind, it.data.key, it.data.options, it.data.response, it.data.family, it.data.stem)
    if (shape.type === 'lines') input = shape
    if (shape.type === 'matrix') {
      if (!answer?.text?.trim()) input = shape
      else {
        try {
          const cells = math.toRationalMatrix(math.parseMatrixInput(answer.text))
          if (cells.length === shape.rows && cells.every((row) => row.length === shape.cols)) {
            input = shape
            answer = { ...answer, cells }
          }
        } catch { /* 没填完的旧作答继续用原来的输入框 */ }
      }
    }
  }
  return {
    ord: it.ord,
    section: it.section,
    no: it.no,
    score: it.score,
    kind: it.data.kind,
    response: it.data.response,
    stem: it.data.stem,
    ...(it.data.options ? { options: it.data.options } : {}),
    input,
    ai: !!it.data.ai && !it.data.ai.verified,
    answer,
    flagged: it.flagged,
  }
}

/** 复盘里的一道题：作答、判分、参考答案 */
function reviewItem(it: ItemRow, names: Map<string, string>, exerciseIds: Set<string>) {
  const key = it.data.key
  const exercise = it.source === 'exercise' || (it.source === 'past' && !!it.questionId && exerciseIds.has(it.questionId))
  return {
    ...examItem(it),
    pointId: it.pointId,
    pointName: names.get(it.pointId) ?? '未归类',
    source: exercise ? 'exercise' : it.source,
    questionId: it.questionId,
    origin: exercise ? '资料里的习题' : originText(it),
    verified: it.data.ai?.verified ?? false,
    ...(it.data.family ? { family: it.data.family, seed: it.data.seed } : {}),
    grade: it.grade,
    key: key
      ? {
          gradeBy: key.gradeBy,
          keyFrom: key.keyFrom,
          reference: key.reference ?? null,
          ...(key.spec ? { spec: key.spec } : {}),
          ...(key.match?.choice ? { choice: key.match.choice } : {}),
          ...(key.match?.blank ? { blank: key.match.blank } : {}),
          ...(key.rubric ? { rubric: key.rubric } : {}),
        }
      : null,
    brief: it.data.brief ?? null,
  }
}

function reportView(ctx: AppContext, course: Course, m: MockRow, items: ItemRow[], names: Map<string, string>) {
  const view = effectiveView(ctx.db, course.id)
  const tiers = new Map(view.points.map((p) => [p.id, p.tier as string]))
  const at = nowIso(ctx)
  const r = mock.buildReport(m.blueprint, items.map((it) => ({ section: it.section, pointId: it.pointId, grade: it.grade! })), m.clock, at, tiers)
  // 和上一套比（同一门课、交过卷、比这套早）
  const prev = listMocks(ctx.db, course.id).find((x) => x.id !== m.id && x.status === 'submitted' && x.report && (x.submittedAt ?? '') < (m.submittedAt ?? ''))
  const lessons = examLessonByPoint(ctx.db, course.id)
  const total = examInfo(view.papers).totalScore
  return {
    ...r,
    // 及格线：有往年卷时按这套卷的总分 × 0.6；卷面总分（往年卷）另给，方便说「整套 100 分」
    examTotal: m.blueprint.from ? total : null,
    previous: prev ? { id: prev.id, score: prev.report!.score, total: prev.report!.total, submittedAt: prev.submittedAt, length: prev.length } : null,
    delta: mock.scoreDelta(r, prev?.report),
    points: r.points.map((p) => ({ ...p, name: names.get(p.pointId) ?? '未归类', tier: tiers.get(p.pointId) ?? null })),
    weakest: r.weakest.map((w) => {
      const l = lessons.get(w.pointId)
      return { ...w, name: names.get(w.pointId) ?? '未归类', live: tiers.has(w.pointId), lesson: l ? { id: l.id, no: l.no, title: l.title } : null }
    }),
    aiGrading: aiGrading(ctx, m.id),
  }
}

/** 一套卷给浏览器的样子（读之前先结算计时） */
export function mockPayload(ctx: AppContext, course: Course, m0: MockRow) {
  const m = settle(ctx, course, m0)
  const items = listItems(ctx.db, m.id)
  const head = mockHead(ctx, course, m)
  if (m.status === 'draft') {
    const progress = preparing(ctx, m.id)
    const view = effectiveView(ctx.db, course.id)
    const names = new Map(view.points.map((p) => [p.id, p.name]))
    return {
      mock: head,
      draft: {
        ready: !progress && !needsPrepare(items),
        preparing: progress,
        quote: draftQuote(ctx, items),
        aiReady: !!ctx.llm(),
        points: [...new Set(items.map((it) => it.pointId))].map((id) => names.get(id) ?? '未归类'),
      },
    }
  }
  if (m.status === 'doing' || m.status === 'paused') {
    return { mock: head, clock: clockView(ctx, m), items: m.status === 'paused' ? items.map((it) => ({ ...examItem(it), stem: '', options: undefined })) : items.map(examItem) }
  }
  const view = effectiveView(ctx.db, course.id)
  const names = new Map(view.points.map((p) => [p.id, p.name]))
  // 旧版把没有上传资料行的习题记成了往年题，复盘时按题库纠正出处。
  const exerciseIds = new Set(view.papers.filter((p) => p.sourceRole === 'exercises').flatMap((p) => p.questions.map((q) => q.id)))
  for (const p of view.examPapers) for (const q of p.questions) exerciseIds.delete(q.id)
  return { mock: head, clock: clockView(ctx, m), report: reportView(ctx, course, m, items, names), items: items.map((it) => reviewItem(it, names, exerciseIds)) }
}

/* ============================== 历史 ============================== */

/** 三种时长的卷子各是什么样（出卷前给学生选；不组卷、不调模型） */
function lengthOptions(ctx: AppContext, course: Course) {
  const view = effectiveView(ctx.db, course.id)
  const templates = templatePapers(view, course)
  const live = view.points.filter((p) => p.tier !== 'none')
  const types = [...new Set(live.flatMap((p) => p.stats.responseTypes))]
  return {
    analyzed: live.length > 0,
    fromPaper: templates.length > 0 && templates[0].sourceRole !== 'exercises',
    fromPublicMock: templates[0]?.sourceRole === 'exercises',
    lengths: (['full', 'half', 'quick'] as const).map((length) => {
      const b = mock.blueprintFor(templates, length, types)
      return { length, minutes: b.minutes, questions: b.sections.reduce((n, s) => n + s.scores.length, 0), total: b.totalScore }
    }),
  }
}

export function historyPayload(ctx: AppContext, course: Course) {
  const list = listMocks(ctx.db, course.id).map((m) => settle(ctx, course, m))
  const active = list.find((m) => m.status === 'doing' || m.status === 'paused') ?? null
  const draft = list.find((m) => m.status === 'draft') ?? null
  const done = list.filter((m) => m.status === 'submitted')
  return {
    active: active
      ? { id: active.id, length: active.length, status: active.status, remainingSec: Math.round(mock.remainingAt(active.clock, nowIso(ctx))), questions: active.blueprint.sections.reduce((n, s) => n + s.scores.length, 0) }
      : null,
    draft: draft ? { id: draft.id, length: draft.length } : null,
    mocks: done.map((m) => ({
      id: m.id,
      length: m.length,
      submittedAt: m.submittedAt,
      submitReason: m.submitReason,
      score: m.report?.score ?? 0,
      total: m.report?.total ?? m.blueprint.totalScore,
      pending: m.report?.pending ?? 0,
      usedSec: Math.round(m.clock.usedSec),
      minutes: m.blueprint.minutes,
    })),
    ...lengthOptions(ctx, course),
  }
}

/* ============================== 首页「下一步」 ============================== */

const DAY = 86_400_000

/**
 * 首页「下一步」要不要是模拟卷：有做到一半的（考试中、暂停）→ 接着做；离考试 7 天以内、分析过、
 * 最近两天没交过模拟卷 → 做一套。都没有返回 null。考试最近的课优先。
 */
export function nextMock(ctx: AppContext, all: Course[]) {
  const now = ctx.now()
  // 有自己的课时，示例课不出现在首页「下一步」（做到一半的示例模拟卷照样能接着做）
  const own = all.filter((c) => !sampleMark(c))
  const courses = own.length ? own : all
  for (const c of [...courses, ...all.filter((x) => !courses.includes(x))]) {
    const active = listMocks(ctx.db, c.id).map((m) => settle(ctx, c, m)).find((m) => m.status === 'doing' || m.status === 'paused')
    if (active) return { kind: 'resume' as const, courseId: c.id, courseName: c.name, mockId: active.id, length: active.length, remainingSec: Math.round(mock.remainingAt(active.clock, now.toISOString())) }
  }
  const soon = courses
    .filter((c) => !!c.examAt)
    .map((c) => {
      // 按日期算：今天考是 0 天
      const days = Math.round((Date.parse(`${c.examAt!.slice(0, 10)}T00:00:00Z`) - Date.parse(`${localDate(now)}T00:00:00Z`)) / DAY)
      return { c, days }
    })
    .filter((x) => x.days >= 0 && x.days <= 7)
    .sort((a, b) => a.days - b.days)
  for (const { c, days } of soon) {
    if (effectiveView(ctx.db, c.id).points.length === 0) continue
    const last = listMocks(ctx.db, c.id).find((m) => m.status === 'submitted')
    if (last?.submittedAt && now.getTime() - new Date(last.submittedAt).getTime() < 2 * DAY) continue
    return { kind: 'new' as const, courseId: c.id, courseName: c.name, daysLeft: days }
  }
  return null
}
