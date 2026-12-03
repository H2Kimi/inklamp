/**
 * 自测单（M2-G，PLAN 3.11）：必考、重点考点每个一组 —— 一句提问、答案要点（模型写，存下复用，考点变了才重做）、
 * 一道典型题（代码挑，读的时候现算：后来在练习页存下的 AI 解答也能用上）。屏幕上每组标「会 / 不会」，记成自评作答。
 */
import { randomUUID } from 'node:crypto'
import { tutor } from '@exam/core'
import type { ExamPoint } from '@exam/core'
import * as sheets from '@exam/core/sheets/index.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { localDate } from '../analysis.ts'
import type { Course } from '../repo.ts'
import { jsonLlm, recordAttempt, withModel } from '../lessons/common.ts'
import { type ExampleView, type SheetCtx, exampleFor, generating, notReady, once, pointInput, readiness, sheetCtx } from './common.ts'
import { type StoredSelfTest, readMarks, readSelfTest, writeMarks, writeSelfTest } from './store.ts'

export interface MarkView {
  mark: sheets.SelfMark
  at: string
  /** 今天标的（今天这一轮自测里标过） */
  today: boolean
}

export interface SelfTestGroupView {
  /** 组的 id = 考点 id */
  id: string
  pointId: string
  pointName: string
  tier: 'must' | 'key'
  /** 每卷平均分值 */
  avgScore: number
  q: string
  a: string
  example: ExampleView | null
  /** 最近一次「会 / 不会」；没标过为 null */
  mark: MarkView | null
}

export interface SelfTestCounts {
  groups: number
  markedToday: number
  dontKnowToday: number
}

export interface SelfTestView {
  ready: boolean
  notReadyReason?: string
  /** missing：还没写过；stale：考点变了（下面的内容是旧的，按现在的考点过滤过）；ready：可以用 */
  status: 'missing' | 'stale' | 'ready'
  generating: boolean
  /** 要写（或重写）但没接上 AI */
  needKey: boolean
  sheet: { createdAt: string; groups: SelfTestGroupView[] } | null
  counts: SelfTestCounts
  /** 服务端的本地日期（「今天」） */
  today: string
}

const flightKey = (courseId: string) => `selftest:${courseId}`

function targetsOf(sc: SheetCtx): ExamPoint[] {
  return sheets.sheetTargets(sc.view.points)
}

function hashOf(points: ExamPoint[]): string {
  return tutor.pointsHash(points)
}

/** 存下的还能用：考点没变（指纹一样），提示词也没升版本 */
function fresh(s: StoredSelfTest, targets: ExamPoint[]): boolean {
  return s.pointsHash === hashOf(targets) && s.promptVersion === sheets.SELF_TEST_VERSION
}

/** 有考点、但没有必考和重点（全标成不考或低频）时说清楚，别说成「还没分析」 */
function selfTestReadiness(ctx: AppContext, sc: SheetCtx, targets: ExamPoint[]): { ready: boolean; reason?: string } {
  const r = readiness(ctx, sc, targets)
  if (!r.ready && targets.length === 0 && sc.view.points.some((p) => p.tier !== 'none') && !ctx.jobs.activeJobFor(sc.course.id)) {
    return { ready: false, reason: '这门课没有必考和重点考点，用一页纸复习' }
  }
  return r
}

function countsOf(groups: { mark: MarkView | null }[]): SelfTestCounts {
  return {
    groups: groups.length,
    markedToday: groups.filter((g) => g.mark?.today).length,
    dontKnowToday: groups.filter((g) => g.mark?.today && g.mark.mark === 'dontknow').length,
  }
}

function markView(m: sheets.StoredMark | undefined, today: string): MarkView | null {
  return m ? { mark: m.mark, at: m.at, today: m.day === today } : null
}

/** GET：不调模型 */
export function selfTestView(ctx: AppContext, course: Course, sc = sheetCtx(ctx, course)): SelfTestView {
  const targets = targetsOf(sc)
  const r = selfTestReadiness(ctx, sc, targets)
  const stored = readSelfTest(ctx.db, course.id)
  const today = localDate(ctx.now())
  const status: SelfTestView['status'] = !stored ? 'missing' : fresh(stored, targets) ? 'ready' : 'stale'
  const marks = readMarks(ctx.db, course.id)
  let sheet: SelfTestView['sheet'] = null
  if (stored) {
    const groups: SelfTestGroupView[] = []
    // 按现在的考点顺序；考点变了（合并、改分层）时只留还在的
    for (const p of targets) {
      const g = stored.groups.find((x) => x.pointId === p.id)
      if (!g) continue
      groups.push({
        id: p.id,
        pointId: p.id,
        pointName: p.name,
        tier: p.tier as 'must' | 'key',
        avgScore: Math.round(p.stats.avgScorePerPaper * 10) / 10,
        q: g.q,
        a: g.a,
        example: exampleFor(ctx, sc, p),
        mark: markView(marks[p.id], today),
      })
    }
    sheet = { createdAt: stored.createdAt, groups }
  }
  return {
    ready: r.ready,
    ...(r.reason ? { notReadyReason: r.reason } : {}),
    status,
    generating: generating(ctx, flightKey(course.id)),
    needKey: status !== 'ready' && !ctx.llm(),
    sheet,
    counts: countsOf(sheet?.groups ?? []),
    today,
  }
}

/**
 * POST：没有或考点变了就让模型写（regenerate 时也重写）；已有且没变直接返回。同一门课同时只写一次。
 * 返回 created：这次调了模型（可能走缓存）。
 */
export async function generateSelfTest(ctx: AppContext, course: Course, opts: { regenerate?: boolean } = {}): Promise<{ view: SelfTestView; created: boolean }> {
  const sc = sheetCtx(ctx, course)
  const targets = targetsOf(sc)
  const r = selfTestReadiness(ctx, sc, targets)
  if (!r.ready) notReady(r.reason)
  const stored = readSelfTest(ctx.db, course.id)
  if (stored && fresh(stored, targets) && !opts.regenerate) return { view: selfTestView(ctx, course, sc), created: false }
  const llm = jsonLlm(ctx, course.id)
  await once(ctx, flightKey(course.id), async () => {
    const input: sheets.SheetInput = { courseName: course.name, points: targets.map((p) => pointInput(sc, p)) }
    const { user, pointRefs } = sheets.buildSelfTestUser(input)
    const res = await withModel(
      () =>
        llm.chatJson({
          step: sheets.SELF_TEST_STEP,
          promptVersion: sheets.SELF_TEST_VERSION,
          system: sheets.SELF_TEST_SYSTEM,
          user,
          validate: sheets.makeSelfTestValidator(input, pointRefs),
          temperature: 0.3,
          maxTokens: 8000,
        }),
      ctx,
    )
    const s: StoredSelfTest = {
      v: 1,
      pointsHash: hashOf(targets),
      promptVersion: sheets.SELF_TEST_VERSION,
      model: res.usage.model,
      costYuan: res.costYuan,
      createdAt: ctx.now().toISOString(),
      groups: res.data,
    }
    writeSelfTest(ctx.db, course.id, s)
  })
  return { view: selfTestView(ctx, course), created: true }
}

/** 首页「下一步」用：不算生效视图，只读存下的组数和今天的自评 */
export function selfTestStatus(ctx: AppContext, course: Course): { groups: number | null; markedToday: number; dontKnowToday: number; today: string } {
  const stored = readSelfTest(ctx.db, course.id)
  const today = localDate(ctx.now())
  const marks = readMarks(ctx.db, course.id)
  const ids = new Set(stored?.groups.map((g) => g.pointId) ?? [])
  const todays = Object.entries(marks).filter(([pid, m]) => ids.has(pid) && m.day === today)
  return {
    groups: stored ? stored.groups.length : null,
    markedToday: todays.length,
    dontKnowToday: todays.filter(([, m]) => m.mark === 'dontknow').length,
    today,
  }
}

/**
 * 标「会 / 不会」：按 sheets.remarkAction 决定记不记作答（自评、把握默认 maybe，和练习页的自评同一套规则）。
 * 「不会」→ 答错（Again），考点回到要复习的状态，计划会排它。
 */
export function markGroup(
  ctx: AppContext,
  course: Course,
  body: { pointId: string; mark: sheets.SelfMark; seconds?: number },
): { mark: MarkView; recorded: boolean; counts: SelfTestCounts } {
  const stored = readSelfTest(ctx.db, course.id)
  if (!stored) throw new ApiError(404, '还没有自测单')
  const sc = sheetCtx(ctx, course)
  const live = new Set(targetsOf(sc).map((p) => p.id))
  if (!stored.groups.some((g) => g.pointId === body.pointId) || !live.has(body.pointId)) {
    throw new ApiError(404, '这一组已经不在自测单里了（考点可能刚改过），刷新一下')
  }
  const now = ctx.now()
  const today = localDate(now)
  const marks = readMarks(ctx.db, course.id)
  const action = sheets.remarkAction(marks[body.pointId], body.mark, today)
  if (action === 'record') {
    recordAttempt(ctx, course.id, sc.view, { id: randomUUID(), at: now.toISOString(), ...sheets.markAttempt(body.pointId, body.mark, body.seconds) }, null)
  }
  if (action !== 'noop') {
    marks[body.pointId] = { mark: body.mark, at: now.toISOString(), day: today }
    writeMarks(ctx.db, course.id, marks)
  }
  const groups = stored.groups.filter((g) => live.has(g.pointId)).map((g) => ({ mark: markView(marks[g.pointId], today) }))
  return { mark: markView(marks[body.pointId], today)!, recorded: action === 'record', counts: countsOf(groups) }
}
