import type { MasteryState, PlanAction } from '../types.ts'
import { baseOf, hasMemory, priorOf, retrievalMinutes, teachMinutes, type LearnerState } from './mastery.ts'
import type { PlanCourse, TimedPlanItem } from './plan.ts'

export interface PlanLesson {
  id: string
  pointIds: string[]
  minutes: number
  prereqs?: string[]
  status?: 'todo' | 'doing' | 'done' | 'skip'
  wanted?: boolean
  /** 未过关段关联的考点，以及去掉这些段后还需讲几分钟。 */
  retestPoints?: string[]
  remainingTeachMin?: number
  gate?: 'unpassed' | 'deferred'
  /** 没有自身考点的基础课用哪一题试基础。 */
  probePoint?: string
}

export interface RouteUnit {
  id: string
  lessonId: string
  pointIds: string[]
  prereqs: string[]
  action: 'teach' | 'pretest' | 'practice'
  wholeLesson: boolean
  minutes: number
  pointValues: [string, number][]
  priority: number
}

export interface LessonRoute {
  id: string
  status: 'todo' | 'doing' | 'done' | 'skip'
  placement: 'scheduled' | 'held' | 'partial' | 'done' | 'skip' | 'ordered' | 'later'
  gate?: PlanLesson['gate']
  wanted: boolean
  firstAction?: Pick<RouteItem, 'action' | 'pointId'>
  date: string | null
  score: number
  heldScore: number
  minutes: number
  dependents: string[]
  directDependents: string[]
}

export interface CourseRoute {
  courseId: string
  today: string | null
  hasPaperScores: boolean
  examDate: string | null
  account: { days: number; availableMin: number; neededMin: number; selectedScore: number; heldScore: number } | null
  lessons: LessonRoute[]
  days: { date: string; minutes: number; items: RouteItem[] }[]
}

export interface RouteItem {
  lessonId?: string
  pointId: string
  action: PlanAction
  minutes: number
  start: string
  /** 一节课的上课安排。按考点学时仍保留每一项。 */
  wholeLesson: boolean
}

export const unique = <T>(items: Iterable<T>) => [...new Set(items)]
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0)
const rounded = (n: number) => Math.round(n * 100) / 100

/** 课程包的前置只指向前面的课。旧调用只有有序课单，没有提供任何前置字段。 */
function lessonEdges(lessons: PlanLesson[]) {
  const explicit = lessons.some(l => l.prereqs !== undefined)
  return new Map(lessons.map((l, i) => [l.id, l.prereqs ?? (!explicit && i ? [lessons[i - 1].id] : [])]))
}

export function routeUnits(course: PlanCourse, states: MasteryState[]): RouteUnit[] {
  const lessons = course.lessons ?? []
  const byPoint = new Map(states.map(s => [s.pointId, s as LearnerState]))
  const edges = lessonEdges(lessons)
  const foundations = new Set([...edges.values()].flat())
  const noPractice = new Set(course.noPractice)
  const paper = course.paperScores && Object.values(course.paperScores).some(v => v > 0) ? course.paperScores : undefined
  const pointValue = (id: string) => (paper ? paper[id] ?? 0 : byPoint.get(id)?.w ?? 0) * Math.min(3, Math.max(1, course.boost?.[id] ?? 1))
  const learned = new Set(lessons.filter(l => l.status === 'done').flatMap(l => l.pointIds))
  for (const s of byPoint.values()) if (hasMemory(s) || s.taughtAt) learned.add(s.pointId)
  const byLesson = new Map<string, string[]>()
  const pointUnit = new Map<string, RouteUnit>()
  const units: RouteUnit[] = []
  for (const l of lessons) {
    if (l.status === 'done' || l.status === 'skip') continue
    const before = unique((edges.get(l.id) ?? []).flatMap(id => byLesson.get(id) ?? []))
    const outputs: string[] = []
    const add = (pids: string[], action: RouteUnit['action'], minutes: number, wholeLesson = false) => {
      const unit: RouteUnit = {
        id: String(units.length), lessonId: l.id, pointIds: pids, action, wholeLesson, minutes: Math.max(1, Math.ceil(minutes)),
        prereqs: [...before], priority: l.wanted ? 2 : l.status === 'doing' ? 1 : 0,
        pointValues: unique(pids).map(id => [id, pointValue(id)]),
      }
      units.push(unit)
      outputs.push(unit.id)
      return unit
    }
    for (const pid of unique(l.retestPoints ?? [])) {
      const s = byPoint.get(pid)
      if (s) add([pid], 'practice', retrievalMinutes(s))
    }
    // 同一课里先核对暂缓或没过关的段，再学剩下的段。基础课可用后续考点的一道题核对。
    before.push(...outputs)
    const minutes = l.remainingTeachMin ?? l.minutes
    if (minutes > 0 && !course.byPoint) {
      add(l.pointIds, 'teach', minutes, true)
    } else if (minutes > 0) {
      const pids = l.pointIds.length ? l.pointIds : l.probePoint ? [l.probePoint] : []
      for (const pid of pids) {
        const s = byPoint.get(pid)
        if (!s || learned.has(pid)) continue
        const existing = pointUnit.get(pid)
        if (existing) {
          existing.priority = Math.max(existing.priority, l.wanted ? 2 : 0)
          outputs.push(existing.id)
          continue
        }
        const probe = !noPractice.has(pid) && s.phase !== 'pretested' && (foundations.has(l.id) || baseOf(s) === 'reviewed')
        const cost = probe ? retrievalMinutes(s) + (1 - priorOf(s)) * teachMinutes(s) : teachMinutes(s)
        pointUnit.set(pid, add([pid], probe ? 'pretest' : 'teach', Math.min(50, cost)))
      }
      if (!pids.length) add([], 'teach', minutes, true)
    }
    byLesson.set(l.id, unique([...before, ...outputs]))
  }
  return units
}

export type RankedUnit = RouteUnit & { density: number }

/** 一个目标连同缺少的所有前置构成一次选择。多个目标共用基础时也比较整支合学的收益。 */
function rankClosures(units: RouteUnit[], minutes: number, slots: number, resume: boolean) {
  const paths = new Map<string, Set<RouteUnit>>()
  const parents = new Set(units.flatMap(u => u.prereqs))
  const branches = new Map<RouteUnit, RouteUnit[]>()
  for (const u of units) {
    const path = new Set<RouteUnit>([u])
    for (const id of u.prereqs) for (const p of paths.get(id) ?? []) path.add(p)
    paths.set(u.id, path)
    if (parents.has(u.id)) continue
    for (const p of path) {
      const leaves = branches.get(p) ?? []
      leaves.push(u)
      branches.set(p, leaves)
    }
  }

  const bundle = (path: Set<RouteUnit>, priority: number) => {
    const nodes = [...path].sort((a, b) => Number(a.id) - Number(b.id))
    const fresh = nodes.filter(u => u.action !== 'practice')
    const points = new Map(nodes.flatMap(u => u.pointValues))
    return { nodes, points, priority, cursor: 0, cost: sum(nodes, u => u.minutes), value: sum([...points.values()], v => v),
      newMinutes: sum(fresh, u => u.minutes), newSlots: fresh.length }
  }
  const offers = units.map(u => bundle(paths.get(u.id)!, u.priority === 1 && !resume ? 0 : u.priority))
  const shared = new Set<string>()
  for (const leaves of branches.values()) {
    if (leaves.length < 2) continue
    const key = leaves.map(l => l.id).join(',')
    if (shared.has(key)) continue
    shared.add(key)
    const common = [...paths.get(leaves[0].id)!].filter(u => leaves.every(l => paths.get(l.id)!.has(u)))
    const path = new Set(common)
    // 时间装不下全部支路时，也比较共享基础加上收益最高的两支、三支等组合。
    const rankedLeaves = leaves.map(l => {
      const extra = [...paths.get(l.id)!].filter(u => !path.has(u))
      const points = new Map(extra.flatMap(u => u.pointValues))
      return { extra, density: sum([...points.values()], v => v) / sum(extra, u => u.minutes) }
    }).sort((a, b) => b.density - a.density)
    for (const [i, b] of rankedLeaves.entries()) {
      for (const u of b.extra) path.add(u)
      if (i > 0) offers.push(bundle(path, 0))
    }
  }
  const uses = new Map<RouteUnit, typeof offers>()
  const covers = new Map<string, typeof offers>()
  for (const offer of offers) for (const pid of offer.points.keys()) {
    const list = covers.get(pid) ?? []
    list.push(offer)
    covers.set(pid, list)
  }
  for (const offer of offers) for (const u of offer.nodes) {
    const list = uses.get(u) ?? []
    list.push(offer)
    uses.set(u, list)
  }

  const taken = new Set<RouteUnit>()
  const order: RankedUnit[] = []
  while (taken.size < units.length) {
    let best: typeof offers[number] | undefined
    let density = -Infinity
    for (const offer of offers) {
      if (!offer.cost || offer.newSlots > slots || offer.newMinutes > minutes) continue
      const ratio = offer.value / offer.cost
      if (!best || offer.priority > best.priority || (offer.priority === best.priority && ratio > density)) {
        best = offer
        density = ratio
      }
    }
    if (!best) break
    // 建图顺序就是拓扑顺序。取走基础后，所有用到它的组合都立即扣掉这份共同成本。
    while (taken.has(best.nodes[best.cursor])) best.cursor++
    const next = best.nodes[best.cursor]
    order.push({ ...next, priority: best.priority, density })
    taken.add(next)
    const fresh = next.action !== 'practice'
    if (fresh) { minutes -= next.minutes; slots-- }
    for (const offer of uses.get(next)!) {
      offer.cost -= next.minutes
      if (fresh) { offer.newMinutes -= next.minutes; offer.newSlots-- }
    }
    // 同一个考点可能同时出现在基础课、复测和考点课里，卷面收益只领一次。
    for (const [id, value] of next.pointValues) {
      for (const offer of covers.get(id) ?? []) offer.value -= value
      covers.delete(id)
    }
  }
  return order
}

export function orderRoute(units: RouteUnit[], minutes = Infinity, slots = Infinity): RankedUnit[] {
  const selected = rankClosures(units, minutes, slots, false)
  // 已经开过的课只有入选之后才优先接着上，以免一节正在上的低分课挤掉高分组合。
  if (!units.some(u => u.priority === 1)) return selected
  const ids = new Set(selected.map(u => u.id))
  return rankClosures(units.filter(u => ids.has(u.id)), Infinity, Infinity, true)
}

export interface RouteDay { date: string; items: (TimedPlanItem & { action: PlanAction })[] }

/** 课堂只是把同一条时间线按课和日期折叠。卷面覆盖按考点去重，只算往年卷的平均分。 */
export function courseRoute(
  course: PlanCourse, states: MasteryState[], units: RouteUnit[], timeline: RouteDay[], today: string, examDate: string | null,
  time: { days: number; availableMin: number },
): CourseRoute {
  const lessons = course.lessons ?? []
  const scores = course.paperScores ?? Object.fromEntries(states.map(s => [s.pointId, s.w]))
  const edges = lessonEdges(lessons)
  const descendants = new Map<string, string[]>()
  for (const l of [...lessons].reverse()) {
    const direct = lessons.filter(x => edges.get(x.id)?.includes(l.id))
    descendants.set(l.id, unique(direct.flatMap(x => [x.id, ...(descendants.get(x.id) ?? [])])))
  }
  const firstLesson = new Map<string, string>()
  for (const l of lessons) for (const id of l.pointIds) if (!firstLesson.has(id)) firstLesson.set(id, l.id)
  const taken = new Set<string>()
  const dates = new Map<string, string>()
  const firstActions = new Map<string, Pick<RouteItem, 'action' | 'pointId'>>()
  const days: CourseRoute['days'] = []
  const unitDates = new Map<string, string>()
  for (const d of timeline) {
    const items: RouteItem[] = []
    for (const it of d.items) {
      if (it.courseId !== course.id) continue
      const id = it.routeLessonId ?? it.lessonId ?? firstLesson.get(it.pointId)
      if (it.unitId !== undefined) {
        taken.add(it.unitId)
        unitDates.set(it.unitId, d.date)
        if (id && !dates.has(id)) {
          dates.set(id, d.date)
          firstActions.set(id, { action: it.action, pointId: it.pointId })
        }
      }
      items.push({ lessonId: id, pointId: it.pointId, action: it.action, start: it.start, minutes: it.minutes, wholeLesson: !!it.lessonId })
    }
    if (examDate && items.length) days.push({ date: d.date, minutes: sum(items, i => i.minutes), items })
  }
  const pointUnit = new Map(units.filter(u => !u.wholeLesson && u.action !== 'practice').flatMap(u => u.pointIds.map(p => [p, u] as const)))
  const selected = new Set<string>()
  const horizonEnds = timeline.at(-1)?.date ?? today
  const rows = lessons.map((l): LessonRoute => {
    const own = units.filter(u => u.lessonId === l.id)
    if (course.byPoint) for (const p of l.pointIds) {
      const u = pointUnit.get(p)
      if (u && !own.includes(u)) own.push(u)
    }
    const planned = own.filter(u => taken.has(u.id))
    const status = l.status ?? 'todo'
    let placement: LessonRoute['placement']
    if (status === 'skip' || status === 'done') placement = status
    else if (!own.length && !l.gate) placement = 'done'
    else if (!examDate) placement = 'ordered'
    else if (planned.length && planned.length === own.length) placement = 'scheduled'
    else if (planned.length) placement = 'partial'
    else placement = horizonEnds < examDate ? 'later' : 'held'
    if (placement !== 'skip') {
      for (const pid of l.pointIds) {
        const needed = own.filter(u => u.pointIds.includes(pid))
        if (placement === 'done' || placement === 'scheduled' || (course.byPoint && needed.every(u => taken.has(u.id)))) selected.add(pid)
      }
    }
    return {
      id: l.id, status, placement, gate: l.gate, wanted: !!l.wanted,
      firstAction: firstActions.get(l.id) ?? (own[0] && { action: own[0].action, pointId: own[0].pointIds[0] ?? '' }),
      date: examDate ? dates.get(l.id) ?? planned.map(u => unitDates.get(u.id)!).sort()[0] ?? null : null,
      minutes: sum(own, u => u.minutes), score: rounded(sum(unique(l.pointIds), id => scores[id] ?? 0)), heldScore: 0,
      directDependents: lessons.filter(x => edges.get(x.id)?.includes(l.id)).map(x => x.id),
      dependents: descendants.get(l.id) ?? [],
    }
  })
  // 没定考试日期仍可看到完整的依赖顺序。确定日期时，课按实际首次安排的先后排列。
  const ids = unique((examDate ? timeline.flatMap(d => d.items.filter(i => i.courseId === course.id && i.unitId !== undefined).map(i => i.routeLessonId!)) :
    orderRoute(units).map(u => u.lessonId)).concat(lessons.map(l => l.id)))
  const byId = new Map(rows.map(r => [r.id, r]))
  const held = new Set<string>()
  for (const l of lessons) {
    const row = byId.get(l.id)!
    if (row.placement !== 'held' && row.placement !== 'partial') continue
    const points = unique(l.pointIds).filter(id => !selected.has(id))
    row.heldScore = rounded(sum(points, id => scores[id] ?? 0))
    for (const id of points) held.add(id)
  }
  return {
    courseId: course.id, today: examDate ? today : null, hasPaperScores: Object.values(scores).some(v => v > 0), examDate, lessons: ids.flatMap(id => byId.get(id) ?? []), days,
    account: examDate ? {
      ...time, neededMin: sum(units, u => u.minutes), selectedScore: rounded(sum([...selected], id => scores[id] ?? 0)),
      heldScore: rounded(sum([...held], id => scores[id] ?? 0)),
    } : null,
  }
}
