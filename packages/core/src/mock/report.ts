/**
 * 成绩单（纯函数）：总分、各大题、各考点、用时和暂停、还没定分的题、最该补的考点。
 * 还没定分的题（等 AI、等自评）不算进总分，也不算丢分；AI 判了还没确认的按 AI 的分算（标「仅供参考」）。
 */
import { pauseStats } from './clock.ts'
import type { Blueprint, ExamClock, MockReport, ReportItem } from './types.ts'

const TIER_FACTOR: Record<string, number> = { must: 1.3, key: 1.1, low: 0.9, none: 0.5 }

export const PASS_RATIO = 0.6

const r1 = (x: number) => Math.round(x * 10) / 10

export function buildReport(
  blueprint: Blueprint,
  items: ReportItem[],
  clock: ExamClock,
  now: string,
  tiers: ReadonlyMap<string, string> = new Map(),
): MockReport {
  const counted = (g: ReportItem['grade']) => g.status === 'final' || g.status === 'ai'
  const sections = blueprint.sections.map((s, i) => {
    const its = items.filter((x) => x.section === i)
    return {
      title: s.title,
      score: r1(its.reduce((n, x) => n + (counted(x.grade) ? x.grade.score : 0), 0)),
      total: r1(its.reduce((n, x) => n + x.grade.max, 0)),
      count: its.length,
    }
  })
  const byPoint = new Map<string, { score: number; total: number; lost: number; count: number }>()
  for (const x of items) {
    const p = byPoint.get(x.pointId) ?? { score: 0, total: 0, lost: 0, count: 0 }
    p.total += x.grade.max
    p.count++
    if (counted(x.grade)) {
      p.score += x.grade.score
      p.lost += x.grade.max - x.grade.score
    }
    byPoint.set(x.pointId, p)
  }
  const points = [...byPoint].map(([pointId, p]) => ({ pointId, score: r1(p.score), total: r1(p.total), count: p.count }))
  const weakest = [...byPoint]
    .filter(([, p]) => p.lost > 0)
    .map(([pointId, p]) => ({ pointId, lost: r1(p.lost), total: r1(p.total), rank: p.lost * (TIER_FACTOR[tiers.get(pointId) ?? 'key'] ?? 1) }))
    .sort((a, b) => b.rank - a.rank || b.lost - a.lost || a.pointId.localeCompare(b.pointId))
    .slice(0, 3)
    .map(({ pointId, lost, total }) => ({ pointId, lost, total }))
  const total = r1(items.reduce((n, x) => n + x.grade.max, 0))
  return {
    score: r1(items.reduce((n, x) => n + (counted(x.grade) ? x.grade.score : 0), 0)),
    total,
    passLine: blueprint.from ? r1(total * PASS_RATIO) : null,
    questions: items.length,
    answered: items.filter((x) => x.grade.answered).length,
    pending: {
      ai: items.filter((x) => x.grade.status === 'pending_ai').length,
      self: items.filter((x) => x.grade.status === 'pending_self').length,
      unconfirmed: items.filter((x) => x.grade.status === 'ai').length,
    },
    sections,
    points,
    usedSec: Math.round(clock.usedSec),
    limitSec: clock.limitSec,
    pauses: pauseStats(clock, now),
    weakest,
  }
}

/** 和上一套比（按得分率换算到这一套的总分）：+5 表示多了 5 分 */
export function scoreDelta(cur: { score: number; total: number }, prev: { score: number; total: number } | null | undefined): number | null {
  if (!prev || prev.total <= 0 || cur.total <= 0) return null
  return r1((cur.score / cur.total - prev.score / prev.total) * cur.total)
}
