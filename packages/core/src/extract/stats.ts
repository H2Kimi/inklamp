/**
 * 纯代码：考点统计、分层、学生修正覆盖层。
 * 考频和分值只由代码算，模型只负责提取和归类。
 */
import type { ExamPoint, ExamPointStats, Override, Paper, ResponseType, Tier } from '../types.ts'
import { mergeMaterialRefs } from './materials.ts'

/** 分层规则（可配置）。比例按「出现在几套卷 ÷ 总卷数」算 */
export interface TierRules {
  /** 至少这个比例的卷出现 → must（默认 1，即所有卷都出现） */
  mustRatio: number
  /** 至少这个比例的卷出现 → key（默认 0.5） */
  keyRatio: number
}

export const DEFAULT_TIER_RULES: TierRules = { mustRatio: 1, keyRatio: 0.5 }

/**
 * 划重点说不考 → none；划重点说必考 → must；
 * 所有卷都出现 → must；出现在至少一半的卷 → key；出现过 → low；从没出现 → none。
 */
export function tierFor(stats: ExamPointStats, outlineFlag?: 'must' | 'exclude', rules: Partial<TierRules> = {}): Tier {
  const r = { ...DEFAULT_TIER_RULES, ...rules }
  if (outlineFlag === 'exclude') return 'none'
  if (outlineFlag === 'must') return 'must'
  if (stats.papersTotal <= 0 || stats.papersHit <= 0) return 'none'
  const ratio = stats.papersHit / stats.papersTotal
  if (ratio >= r.mustRatio - 1e-9) return 'must'
  if (ratio >= r.keyRatio - 1e-9) return 'key'
  return 'low'
}

/**
 * 按 questionIds 重算每个考点的统计和分层。
 * 同一道题（同 id）出现在多套卷里时，每次出现都计分、计卷。
 */
export function computeStats(points: ExamPoint[], papers: Paper[], rules: Partial<TierRules> = {}): ExamPoint[] {
  const papersTotal = papers.length
  return points.map((pt) => {
    const ids = new Set(pt.questionIds)
    let papersHit = 0
    let totalScore = 0
    const responseTypes: ResponseType[] = []
    for (const paper of papers) {
      let hit = false
      for (const q of paper.questions) {
        if (!ids.has(q.id)) continue
        hit = true
        totalScore += q.score
        if (!responseTypes.includes(q.response)) responseTypes.push(q.response)
      }
      if (hit) papersHit++
    }
    totalScore = Math.round(totalScore * 100) / 100
    const stats: ExamPointStats = {
      papersHit,
      papersTotal,
      totalScore,
      avgScorePerPaper: papersTotal ? Math.round((totalScore / papersTotal) * 100) / 100 : 0,
      responseTypes,
    }
    return {
      ...pt,
      aliases: [...pt.aliases],
      questionIds: [...pt.questionIds],
      slideRefs: pt.slideRefs.map((s) => ({ ...s })),
      stats,
      tier: tierFor(stats, pt.outlineFlag, rules),
    }
  })
}

/**
 * 应用学生修正（按顺序）。不改入参。
 * - rename：改名，旧名记进别名，id 不变
 * - merge：from 里的考点并进 into（题目、别名、课件页都并过去），from 删除；
 *   划重点标记只继承「必考」，不继承「不考」
 * - move_question：把题挪到另一个考点
 * - set_tier / exclude：手动定层（exclude = none），优先于考频
 * 传 papers 时会在结构修改后重算统计（推荐）；不传时只做能确定的更新（合并时分值相加）。
 * 指向不存在的考点的修正会被跳过。
 */
export function applyOverrides(
  points: ExamPoint[],
  assignment: Record<string, string>,
  overrides: Override[],
  papers?: Paper[],
  rules: Partial<TierRules> = {},
  projectStats?: (points: ExamPoint[]) => ExamPoint[],
): { points: ExamPoint[]; assignment: Record<string, string> } {
  const list: ExamPoint[] = points.map((p) => ({
    ...p,
    aliases: [...p.aliases],
    questionIds: [...p.questionIds],
    slideRefs: p.slideRefs.map((s) => ({ ...s })),
    stats: { ...p.stats, responseTypes: [...p.stats.responseTypes] },
  }))
  const asg: Record<string, string> = { ...assignment }
  const find = (id: string) => list.find((p) => p.id === id)
  const manualTier = new Map<string, Tier>()

  for (const ov of overrides) {
    switch (ov.op) {
      case 'rename': {
        const p = find(ov.pointId)
        const name = ov.name.trim()
        if (!p || !name || name === p.name) break
        if (!p.aliases.includes(p.name)) p.aliases.push(p.name)
        p.aliases = p.aliases.filter((a) => a !== name)
        p.name = name
        break
      }
      case 'merge': {
        const into = find(ov.into)
        if (!into) break
        for (const fromId of ov.from) {
          if (fromId === ov.into) continue
          const from = find(fromId)
          if (!from) continue
          for (const a of [from.name, ...from.aliases]) {
            if (a !== into.name && !into.aliases.includes(a)) into.aliases.push(a)
          }
          for (const qid of from.questionIds) {
            if (!into.questionIds.includes(qid)) into.questionIds.push(qid)
          }
          for (const s of from.slideRefs) {
            if (!into.slideRefs.some((x) => x.sourceId === s.sourceId && x.page === s.page)) into.slideRefs.push(s)
          }
          if (from.materialRefs?.length) into.materialRefs = mergeMaterialRefs([...(into.materialRefs ?? []), ...from.materialRefs])
          if (!into.description && from.description) into.description = from.description
          for (const [q, pid] of Object.entries(asg)) if (pid === fromId) asg[q] = into.id
          if (!papers) {
            // 没有卷子时的近似：分值相加，卷数取较大者（下界）
            into.stats.totalScore += from.stats.totalScore
            into.stats.avgScorePerPaper += from.stats.avgScorePerPaper
            into.stats.papersHit = Math.max(into.stats.papersHit, from.stats.papersHit)
            for (const t of from.stats.responseTypes) if (!into.stats.responseTypes.includes(t)) into.stats.responseTypes.push(t)
          }
          // 划重点标记：被并进来的点说「必考」时，合并后的点也必考；
          // 「不考」不继承——学生把它并进一个要考的点，说明这块内容整体还是要考的。
          // （继承 exclude 会让 into 变成 none、从计划里消失，见 DEV-REPORT-M0「审查修复」）
          if (from.outlineFlag === 'must') into.outlineFlag = 'must'
          manualTier.delete(fromId)
          list.splice(list.indexOf(from), 1)
        }
        break
      }
      case 'move_question': {
        const to = find(ov.toPointId)
        if (!to) break
        for (const p of list) {
          if (p !== to) p.questionIds = p.questionIds.filter((q) => q !== ov.questionId)
        }
        if (!to.questionIds.includes(ov.questionId)) to.questionIds.push(ov.questionId)
        asg[ov.questionId] = to.id
        break
      }
      case 'set_tier':
        if (find(ov.pointId)) manualTier.set(ov.pointId, ov.tier)
        break
      case 'exclude':
        if (find(ov.pointId)) manualTier.set(ov.pointId, 'none')
        break
    }
  }

  let out = projectStats ? projectStats(list) : papers ? computeStats(list, papers, rules) : list
  if (!papers && !projectStats) {
    for (const p of out) p.tier = tierFor(p.stats, p.outlineFlag, rules)
  }
  out = out.map((p) => (manualTier.has(p.id) ? { ...p, tier: manualTier.get(p.id)! } : p))
  return { points: out, assignment: asg }
}
