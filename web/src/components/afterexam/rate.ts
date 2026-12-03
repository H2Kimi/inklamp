/**
 * 考后回忆页的纯函数：边点边算的命中率（和后端 core afterexam.hitRate 同一套算法）、分层分组、说法。
 * materials：只按资料估计的课（没有往年卷）——分层写「了解」「不考」，不说「往年考得少」「往年没考过」（不能冒充考频）。
 */
import type { AfterExamBrief, HitRate, RecallItem, RecallMark } from '../../api/afterexam'
import type { Tier } from '../../api/types'
import { daysUntil, formatDay } from '../../lib/date.ts'

/** 首页和课程页顶上的提示 */
export const RECALL_PROMPT = '考完了？花 2 分钟记一下考了什么'

export const MARKS: [RecallMark, string][] = [
  ['hit', '考了'],
  ['miss', '没考'],
  ['unsure', '记不清'],
]

const TIER_GROUP: Record<Tier, string> = { must: '必考', key: '重点', low: '低频', none: '往年没考过' }
const TIER_GROUP_MATERIALS: Record<Tier, string> = { must: '必考', key: '重点', low: '了解', none: '不考' }

/** 分组标题：「必考」「低频」「往年没考过」；只按资料估计的课「了解」「不考」 */
export const tierGroup = (t: Tier, materials = false) => (materials ? TIER_GROUP_MATERIALS : TIER_GROUP)[t]

/** 按现在页面上的标记算命中率（分层按现在的考点） */
export function liveRate(points: { id: string; tier: Tier }[], marks: Record<string, RecallMark>, items: RecallItem[]): HitRate {
  const t = () => ({ predicted: 0, hit: 0, miss: 0, unsure: 0 })
  const r: HitRate = { must: t(), key: t(), low: t(), none: t(), extra: items.filter((i) => i.status !== 'matched').length, marked: 0 }
  for (const p of points) {
    const row = r[p.tier]
    row.predicted++
    const m = marks[p.id]
    if (!m) continue
    r.marked++
    row[m]++
  }
  return r
}

/**
 * 右栏的几行：「重点 8 个，考了 5 个」等（必考单独大字显示）。
 * added：「还考了什么」里已经加进考点的几条——它们仍算「不在原来的考点里」（预测没覆盖到，和后端一致），另外说一句加了几个新考点
 */
export function rateLines(r: HitRate, opts: { materials?: boolean; added?: number } = {}): string[] {
  const lines: string[] = []
  if (r.key.predicted) lines.push(`重点 ${r.key.predicted} 个，考了 ${r.key.hit} 个`)
  if (opts.materials) {
    if (r.low.hit) lines.push(`了解级的考了 ${r.low.hit} 个`)
    if (r.none.hit) lines.push(`说不考的考了 ${r.none.hit} 个`)
  } else {
    const surprise = r.low.hit + r.none.hit
    if (surprise) lines.push(`往年考得少的考了 ${surprise} 个`)
  }
  const added = Math.min(opts.added ?? 0, r.extra)
  if (r.extra) lines.push(`有 ${r.extra} 道题不在原来的考点里${added ? `，已加进 ${added} 个新考点` : ''}`)
  const unsure = r.must.unsure + r.key.unsure + r.low.unsure + r.none.unsure
  if (unsure) lines.push(`记不清 ${unsure} 个`)
  return lines
}

/** 分层分组（必考、重点、低频；往年没考过 / 不考的单独收起来） */
export function groupPoints<T extends { tier: Tier }>(points: T[]): { tier: Tier; points: T[] }[] {
  return (['must', 'key', 'low', 'none'] as Tier[]).map((tier) => ({ tier, points: points.filter((p) => p.tier === tier) })).filter((g) => g.points.length > 0)
}

export interface ExamWhen {
  /** 日期那行：「12月30日考试」「考试日期还没定」「补考 · 1月6日」「补考 · 日期还不知道」 */
  line: string
  /** 印在自测单、一页纸页眉上的：「12月30日考试」「补考 · 1月6日」「补考」；没定日期为 null */
  short: string | null
  /** 离考试几天（补考日期还不知道时为 null：估的日期只用来排计划，不当成考试日期给学生看） */
  days: number | null
  makeup: boolean
}

/** 一门课的考试日期怎么说：转了补考的课按补考说（M2-H），首页、侧栏、计划页、自测单、一页纸共用 */
export function examWhen(course: { makeup?: AfterExamBrief['makeup'] } | undefined, examAt: string | null): ExamWhen {
  const m = course?.makeup
  if (m) {
    const known = m.known && !!examAt
    return known
      ? { line: `补考 · ${formatDay(examAt!)}`, short: `补考 · ${formatDay(examAt!)}`, days: daysUntil(examAt), makeup: true }
      : { line: '补考 · 日期还不知道', short: '补考', days: null, makeup: true }
  }
  return examAt
    ? { line: `${formatDay(examAt)}考试`, short: `${formatDay(examAt)}考试`, days: daysUntil(examAt), makeup: false }
    : { line: '考试日期还没定', short: null, days: null, makeup: false }
}
