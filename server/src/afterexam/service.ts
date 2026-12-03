/**
 * 考后回忆与转补考的服务层。
 *
 * 回忆的是哪一场考试（target）：
 *   - 转了补考、补考还没考完：回忆的是原来的期末（补考前也能回去改期末的回忆）；
 *   - 其余：课程上现在的考试日期（转过补考的就是补考）。没定日期的课 examAt 为 null（从「⋯」进来）。
 * 「考完了？」提示（due）只看课程上现在的考试日期，见 core afterexam.recallDue。
 *
 * 转补考：课程上的考试日期改成补考日期（不知道就先按 4 周后排，记在 assumed_at）、只求及格打开；
 * 原来的期末日期和只求及格的开关记在 course_makeup，「不转了」时恢复。考点、掌握度、错题、记忆都不动。
 * 排程加权（planBoost）：期末回忆里「考了」的考点 × 1.5；课程包里往届的回忆每份 +0.15，封顶 1.3。
 */
import { randomUUID } from 'node:crypto'
import { extract } from '@exam/core'
import type { ExamPoint, Tier } from '@exam/core'
import * as afterexam from '@exam/core/afterexam/index.ts'
import type { RecallKind, RecallMark, RecallPointMark } from '@exam/core/afterexam/index.ts'
import type { AppContext } from '../context.ts'
import { tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { type EffectiveView, effectiveView, examInfo, localDate, sortPoints, syncMastery } from '../analysis.ts'
import { type Course, addOverride, getCourse, insertPoint, loadBasePoints, updateCourse } from '../repo.ts'
import { jsonLlm, withModel } from '../lessons/common.ts'
import {
  type MakeupRow, type RecallItem, type RecallRow, type RecallStatus, deleteMakeup, findLocalRecall, getMakeup, insertRecall, listRecalls,
  saveRecall, upsertMakeup,
} from './store.ts'

/** 及格线 = 卷面总分 × 0.6（同计划） */
const PASS_RATIO = 0.6

const examStart = (examAt: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(examAt)
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 0) : new Date(examAt)
  return Number.isNaN(d.getTime()) ? null : d.getTime()
}

/** 这场考试考完了没有（只写日期按当天 09:00 开考；不知道时长按 2 小时） */
export function examOver(examAt: string | null, minutes: number | null | undefined, now: Date): boolean {
  if (!examAt) return false
  const s = examStart(examAt)
  return s !== null && now.getTime() >= s + (minutes && minutes > 0 ? minutes : afterexam.DEFAULT_EXAM_MINUTES) * 60_000
}

/** 补考日期是不是先估的（学生还没定） */
function assumedOf(course: Course, mk: MakeupRow | undefined): boolean {
  return !!mk?.assumedAt && course.examAt === mk.assumedAt
}

export interface Target {
  examAt: string | null
  kind: RecallKind
  /** 考完了没有（没考完也能先记，界面会说「还没到考试时间」） */
  over: boolean
}

export function targetOf(course: Course, mk: MakeupRow | undefined, minutes: number | null, now: Date): Target {
  if (mk && !examOver(course.examAt, minutes, now)) {
    return { examAt: mk.finalExamAt, kind: 'final', over: true }
  }
  return { examAt: course.examAt, kind: mk ? 'makeup' : 'final', over: course.examAt ? examOver(course.examAt, minutes, now) : true }
}

/* ============================== 首页、页头用的摘要 ============================== */

export interface AfterExamBrief {
  courseId: string
  /** 「考完了？花 2 分钟记一下考了什么」 */
  due: boolean
  /** 这场考试的回忆状态（没有为 null） */
  recall: { status: RecallStatus } | null
  /** 补考复习中：examAt 是课程上的考试日期，known = 学生定了日期（false 时是先按 4 周后排的） */
  makeup: { examAt: string | null; known: boolean; finalExamAt: string | null } | null
}

/** 补考复习中：课程上的考试日期就是补考日期，known = 学生定了日期（false 时是先按 4 周后估的）；没转补考为 null */
export function makeupOf(ctx: Pick<AppContext, 'db'>, course: Course): AfterExamBrief['makeup'] {
  const mk = getMakeup(ctx.db, course.id)
  return mk ? { examAt: course.examAt, known: !assumedOf(course, mk), finalExamAt: mk.finalExamAt } : null
}

export function briefOf(ctx: AppContext, course: Course, now = ctx.now()): AfterExamBrief {
  const { db } = ctx
  const mk = getMakeup(db, course.id)
  const view = effectiveView(db, course.id)
  const minutes = examInfo(view.papers).minutes
  const kind: RecallKind = mk && course.examAt !== mk.finalExamAt ? 'makeup' : 'final'
  const cur = findLocalRecall(db, course.id, course.examAt, kind)
  const target = targetOf(course, mk, minutes, now)
  const working = target.examAt === course.examAt && target.kind === kind ? cur : findLocalRecall(db, course.id, target.examAt, target.kind)
  return {
    courseId: course.id,
    due: afterexam.recallDue({
      examAt: course.examAt,
      minutes,
      now,
      recorded: !!cur && cur.status !== 'draft',
      hasPoints: view.points.length > 0,
      assumed: assumedOf(course, mk),
    }),
    recall: working ? { status: working.status } : null,
    makeup: mk ? { examAt: course.examAt, known: !assumedOf(course, mk), finalExamAt: mk.finalExamAt } : null,
  }
}

/* ============================== 回忆页的全貌 ============================== */

export interface RecallView {
  id: string
  kind: RecallKind
  examAt: string | null
  term: string
  title: string
  status: RecallStatus
  /** pointId → 标记 */
  marks: Record<string, RecallMark>
  /** 哪些标记是补充文字对上的（学生没点过） */
  fromText: string[]
  notes: string
  items: RecallItem[]
  /** 回忆时新加进考点的（不算在「预测的」里，也不在考点列表里标） */
  added: string[]
  score: number | null
  rate: afterexam.HitRate
  rateText: string
  updatedAt: string
}

export interface RecallSummary {
  id: string
  origin: 'local' | 'pack'
  kind: RecallKind
  term: string
  month: string | null
  title: string
  status: RecallStatus
  rate: afterexam.HitRate
  rateText: string
}

function rateOf(r: RecallRow): afterexam.HitRate {
  return afterexam.hitRate(r.marks, r.extra, undefined, r.predicted)
}

function recallView(r: RecallRow, basis: 'materials' | 'papers'): RecallView {
  const rate = rateOf(r)
  return {
    id: r.id,
    kind: r.kind,
    examAt: r.examAt,
    term: r.term,
    title: afterexam.recallTitle(r.term, r.kind),
    status: r.status,
    marks: Object.fromEntries(r.marks.map((m) => [m.pointId, m.mark])),
    fromText: r.marks.filter((m) => m.from === 'text').map((m) => m.pointId),
    notes: r.notes,
    items: r.items,
    added: r.added,
    score: r.score,
    rate,
    rateText: afterexam.hitRateText(rate, basis),
    updatedAt: r.updatedAt,
  }
}

function summaryOf(r: RecallRow, basis: 'materials' | 'papers'): RecallSummary {
  const rate = rateOf(r)
  return {
    id: r.id, origin: r.origin, kind: r.kind, term: r.term, month: r.month, title: afterexam.recallTitle(r.term, r.kind), status: r.status,
    rate, rateText: afterexam.hitRateText(rate, basis),
  }
}

export function viewOf(ctx: AppContext, course: Course) {
  const { db } = ctx
  const now = ctx.now()
  const view = effectiveView(db, course.id)
  const info = examInfo(view.papers)
  const mk = getMakeup(db, course.id)
  const target = targetOf(course, mk, info.minutes, now)
  const basis = view.examPapers.length ? 'papers' : 'materials'
  const current = findLocalRecall(db, course.id, target.examAt, target.kind)
  return {
    target: { ...target, term: current?.term ?? afterexam.termLabel(target.examAt ?? now), title: afterexam.recallTitle(current?.term ?? afterexam.termLabel(target.examAt ?? now), target.kind) },
    due: briefOf(ctx, course, now).due,
    totalScore: info.totalScore,
    passLine: Math.round(info.totalScore * PASS_RATIO * 10) / 10,
    points: sortPoints(view.points).map((p) => ({ id: p.id, name: p.name, tier: p.tier })),
    recall: current ? recallView(current, basis) : null,
    /** 别的回忆：本机以前记的（不含点了「以后再说」的）和课程包里往届的，新的在前 */
    history: listRecalls(db, course.id)
      .filter((r) => r.id !== current?.id && r.status === 'done')
      .map((r) => summaryOf(r, basis)),
    makeup: mk
      ? { examAt: course.examAt, known: !assumedOf(course, mk), finalExamAt: mk.finalExamAt, assumedDays: afterexam.MAKEUP_ASSUMED_DAYS, since: mk.createdAt }
      : null,
  }
}

export type AfterExamView = ReturnType<typeof viewOf>

/* ============================== 记回忆 ============================== */

/** 每层预测了几个考点（回忆时新加的考点不算：它们本来不在预测里） */
function predictedOf(points: ExamPoint[], added: string[] = []): Record<Tier, number> {
  const skip = new Set(added)
  return afterexam.predictedOf(points.filter((p) => !skip.has(p.id)))
}

/** 这场考试的回忆：没有就建一份草稿 */
function ensureRecall(ctx: AppContext, course: Course, target: Target, view: EffectiveView): RecallRow {
  const found = findLocalRecall(ctx.db, course.id, target.examAt, target.kind)
  if (found) return found
  const at = ctx.now().toISOString()
  return insertRecall(ctx.db, {
    courseId: course.id,
    origin: 'local',
    kind: target.kind,
    examAt: target.examAt,
    month: afterexam.examMonth(target.examAt),
    term: afterexam.termLabel(target.examAt ?? ctx.now()),
    status: 'draft',
    predicted: predictedOf(view.points),
    marks: [],
    notes: '',
    items: [],
    added: [],
    extra: 0,
    score: null,
    createdAt: at,
    updatedAt: at,
  })
}

/** 标记的名字和分层按现在的考点刷新；已经不在的考点（被合并掉）去掉 */
function refreshMarks(marks: RecallPointMark[], points: Map<string, ExamPoint>): RecallPointMark[] {
  const out: RecallPointMark[] = []
  for (const m of marks) {
    const p = points.get(m.pointId)
    if (p) out.push({ ...m, name: p.name, tier: p.tier })
  }
  return out
}

const extraOf = (items: RecallItem[]) => items.filter((i) => i.status !== 'matched').length

function withTarget(ctx: AppContext, course: Course) {
  const view = effectiveView(ctx.db, course.id)
  const target = targetOf(course, getMakeup(ctx.db, course.id), examInfo(view.papers).minutes, ctx.now())
  return { view, target }
}

export interface RecallPatch {
  /** pointId → 标记；null = 清掉 */
  marks?: Record<string, RecallMark | null>
  notes?: string
  score?: number | null
  status?: RecallStatus
}

export function patchRecall(ctx: AppContext, course: Course, patch: RecallPatch): void {
  const { view, target } = withTarget(ctx, course)
  const byId = new Map(view.points.map((p) => [p.id, p]))
  tx(ctx.db, () => {
    const r = ensureRecall(ctx, course, target, view)
    let marks = refreshMarks(r.marks, byId)
    if (patch.marks) {
      const next = new Map(marks.map((m) => [m.pointId, m]))
      for (const [pid, mark] of Object.entries(patch.marks)) {
        const p = byId.get(pid)
        if (!p || r.added.includes(pid)) continue // 页面上的考点过期了（刚被合并），或是回忆时新加的考点：忽略这一条
        if (mark === null) next.delete(pid)
        else next.set(pid, { pointId: pid, name: p.name, tier: p.tier, mark, from: 'mark' })
      }
      marks = [...next.values()]
    }
    if (patch.score !== undefined && patch.score !== null) {
      const total = examInfo(view.papers).totalScore
      if (patch.score > total) throw new ApiError(400, `估分不能超过卷面总分 ${total}`)
    }
    saveRecall(ctx.db, {
      ...r,
      predicted: predictedOf(view.points, r.added),
      marks,
      notes: patch.notes ?? r.notes,
      score: patch.score !== undefined ? patch.score : r.score,
      status: patch.status ?? r.status,
      extra: extraOf(r.items),
      updatedAt: ctx.now().toISOString(),
    })
  })
}

/**
 * 补充文字 → 考点（便宜模型）。对上的考点学生没点过的记成「考了」（来自文字）；对不上的列成新考点等学生决定。
 * 再对一次时，上一次文字带来的「考了」先去掉；学生点过「不用」的新考点按名字保留这个决定。
 */
export async function matchRecall(ctx: AppContext, course: Course, notes: string): Promise<{ costYuan: number; cached: boolean }> {
  const { view, target } = withTarget(ctx, course)
  const text = notes.trim()
  if (!text) {
    applyMatch(ctx, course, target, view, notes, [])
    return { costYuan: 0, cached: true }
  }
  const llm = jsonLlm(ctx, course.id)
  const req = afterexam.recallMatchRequest(course.name, text, view.points.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases })))
  const res = await withModel(() => llm.chatJson(req), ctx)
  // 模型回来时考点可能变了（另一个页面合并了考点）：重新读
  const fresh = withTarget(ctx, getCourse(ctx.db, course.id) ?? course)
  applyMatch(ctx, course, fresh.target, fresh.view, notes, res.data)
  return { costYuan: res.costYuan, cached: res.cached }
}

function applyMatch(ctx: AppContext, course: Course, target: Target, view: EffectiveView, notes: string, found: afterexam.MatchItem[]): void {
  const byId = new Map(view.points.map((p) => [p.id, p]))
  tx(ctx.db, () => {
    const r = ensureRecall(ctx, course, target, view)
    const ignored = new Set(r.items.filter((i) => i.status === 'ignored' && i.name).map((i) => extract.normalizePointName(i.name!)))
    const items: RecallItem[] = found.map((f) => {
      if (f.pointId && byId.has(f.pointId)) {
        return { text: f.text, pointId: f.pointId, status: r.added.includes(f.pointId) ? 'added' : 'matched' }
      }
      const name = f.name ?? f.text.slice(0, 16)
      return { text: f.text, pointId: null, name, status: ignored.has(extract.normalizePointName(name)) ? 'ignored' : 'new' }
    })
    const marks = refreshMarks(r.marks, byId).filter((m) => m.from !== 'text')
    const marked = new Set(marks.map((m) => m.pointId))
    for (const it of items) {
      if (it.status !== 'matched' || !it.pointId || marked.has(it.pointId)) continue
      const p = byId.get(it.pointId)!
      marks.push({ pointId: p.id, name: p.name, tier: p.tier, mark: 'hit', from: 'text' })
      marked.add(p.id)
    }
    saveRecall(ctx.db, {
      ...r, notes, items, marks, extra: extraOf(items), predicted: predictedOf(view.points, r.added), updatedAt: ctx.now().toISOString(),
    })
  })
}

/**
 * 补充里对不上的一条：加进考点（学生确认后）、不用、恢复。
 * 加进考点：名字和已有考点一样就算对上；否则新建考点（来源「学生」、没有往年题），并记一条「设为重点」的修正。
 */
export function itemAction(ctx: AppContext, course: Course, index: number, action: { do: 'add'; name?: string } | { do: 'ignore' } | { do: 'restore' }): void {
  const { view, target } = withTarget(ctx, course)
  const r = findLocalRecall(ctx.db, course.id, target.examAt, target.kind)
  const item = r?.items[index]
  if (!r || !item) throw new ApiError(404, '这一条不存在，刷新一下')
  const at = ctx.now().toISOString()
  const items = r.items.map((i) => ({ ...i }))
  const it = items[index]
  let added = [...r.added]
  let marks = [...r.marks]
  let changedPoints = false
  if (action.do === 'ignore') {
    if (it.status !== 'new') throw new ApiError(409, '这一条已经处理过了')
    it.status = 'ignored'
  } else if (action.do === 'restore') {
    if (it.status !== 'ignored') throw new ApiError(409, '这一条已经处理过了')
    it.status = 'new'
  } else {
    if (it.status !== 'new' && it.status !== 'ignored') throw new ApiError(409, '这一条已经处理过了')
    const name = (action.name ?? it.name ?? it.text).replace(/\s+/g, ' ').trim().slice(0, 40)
    if (!name) throw new ApiError(400, '给这个考点起个名字')
    const norm = extract.normalizePointName(name)
    const same = view.points.find((p) => extract.normalizePointName(p.name) === norm || p.aliases.some((a) => extract.normalizePointName(a) === norm))
    if (same) {
      it.pointId = same.id
      it.status = 'matched'
      if (!marks.some((m) => m.pointId === same.id)) marks.push({ pointId: same.id, name: same.name, tier: same.tier, mark: 'hit', from: 'text' })
    } else {
      const base = new Set(loadBasePoints(ctx.db, course.id).map((p) => p.id))
      let id = extract.pointIdFor(name, 'recall')
      if (base.has(id)) id = extract.pointIdFor(name, `recall:${randomUUID()}`)
      const point: ExamPoint = {
        id,
        name,
        aliases: [],
        tier: 'none',
        stats: { papersHit: 0, papersTotal: view.papers.length, totalScore: 0, avgScorePerPaper: 0, responseTypes: [] },
        questionIds: [],
        slideRefs: [],
        // 往年卷里没有它，按分值算排程权重是 0；syncMastery 按同层考点的中位数兜底（analysis.weightsOf），转补考后计划照样排它
        origin: 'student',
      }
      tx(ctx.db, () => {
        insertPoint(ctx.db, course.id, point, at)
        // 往年卷里没有它，按考频会是「不考」；这次考了，先设为重点（考点页能改回去）
        addOverride(ctx.db, course.id, { op: 'set_tier', pointId: id, tier: 'key' }, at)
      })
      it.pointId = id
      it.name = name
      it.status = 'added'
      added = [...added, id]
      changedPoints = true
    }
  }
  saveRecall(ctx.db, { ...r, items, added, marks, extra: extraOf(items), updatedAt: at })
  if (changedPoints) syncMastery(ctx.db, course.id, at)
}

/* ============================== 转补考 ============================== */

/** 转成补考复习，或者改补考日期。examAt：补考日期 YYYY-MM-DD；null = 还不知道（先按 4 周后排） */
export function convertMakeup(ctx: AppContext, course: Course, examAt: string | null): void {
  const now = ctx.now()
  if (examAt && examAt.slice(0, 10) < localDate(now)) throw new ApiError(400, '补考日期要选今天或以后')
  const at = now.toISOString()
  const mk = getMakeup(ctx.db, course.id)
  const keepAssumed = !examAt && mk && assumedOf(course, mk) ? mk.assumedAt : null
  const nextAt = examAt ?? keepAssumed ?? afterexam.assumedMakeupDate(now)
  tx(ctx.db, () => {
    upsertMakeup(ctx.db, {
      courseId: course.id,
      finalExamAt: mk ? mk.finalExamAt : course.examAt,
      assumedAt: examAt ? null : nextAt,
      passOnlyBefore: mk ? mk.passOnlyBefore : course.passOnly,
      createdAt: mk?.createdAt ?? at,
      updatedAt: at,
    })
    updateCourse(ctx.db, course.id, { examAt: nextAt, passOnly: true }, at)
  })
  syncMastery(ctx.db, course.id, at)
}

/** 不转了：考试日期和只求及格恢复成转之前的；回忆留着 */
export function undoMakeup(ctx: AppContext, course: Course): void {
  const mk = getMakeup(ctx.db, course.id)
  if (!mk) throw new ApiError(404, '这门课没有转成补考复习')
  const at = ctx.now().toISOString()
  tx(ctx.db, () => {
    updateCourse(ctx.db, course.id, { examAt: mk.finalExamAt, passOnly: mk.passOnlyBefore }, at)
    deleteMakeup(ctx.db, course.id)
  })
  syncMastery(ctx.db, course.id, at)
}

/* ============================== 排程加权 ============================== */

const addedAsHits = (r: RecallRow): RecallPointMark[] => [
  ...r.marks,
  ...r.added.map((id) => ({ pointId: id, name: '', tier: 'none' as Tier, mark: 'hit' as RecallMark })),
]

/**
 * 计划（GET /api/plan、/plan/outlook）给这门课的考点排序加权：
 * 转了补考的用期末回忆里「考了」的（含回忆时新加的考点）× 1.5；课程包里往届的回忆每份 +0.15、封顶 1.3。没有返回 undefined。
 */
export function planBoost(ctx: Pick<AppContext, 'db'>, course: Course): Record<string, number> | undefined {
  const mk = getMakeup(ctx.db, course.id)
  const recalls = listRecalls(ctx.db, course.id)
  if (!mk && !recalls.some((r) => r.origin === 'pack')) return undefined
  const own = mk ? recalls.find((r) => r.origin === 'local' && r.kind === 'final' && r.examAt === mk.finalExamAt && r.status !== 'skipped') : undefined
  const pack = recalls.filter((r) => r.origin === 'pack' && r.status === 'done').map(addedAsHits)
  const boost = afterexam.recallBoost(own ? addedAsHits(own) : null, pack)
  return Object.keys(boost).length ? boost : undefined
}
