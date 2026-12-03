/**
 * 定向拆分：粒度检查查出可疑考点后，只把这几个考点的题送给模型，让它在原考点内部按方法重新分组。
 * 只送可疑考点的题，花费约为整批归并的几分之一。结果拼回原来的归并结果，由调用方按惩罚分决定用不用。
 */
import { normalizePointName } from './normalize.ts'
import { makeMergeValidator, type RawMerge } from './merge.ts'

export interface SplitGroup {
  /** 原考点编号（N*），拆分请求里显示成 P1、P2… */
  ref: string
  name: string
  /** 为什么可疑（粒度检查的说明） */
  reasons: string[]
  /** 这个考点下的题目行（和归并请求里的格式一样，编号沿用 q*） */
  lines: string[]
  qRefs: string[]
}

export function buildSplitUser(args: { groups: SplitGroup[]; otherNames: string[] }): string {
  const parts: string[] = []
  const total = args.groups.reduce((a, g) => a + g.qRefs.length, 0)
  parts.push(`下面 ${args.groups.length} 个考点可能分得太粗，一共 ${total} 道题。`)
  if (args.otherNames.length) {
    parts.push('', '## 其他考点（不用动；新起的名字不要和它们重复）', ...args.otherNames.map((n) => `- ${n}`))
  }
  parts.push('', '## 要检查的考点')
  args.groups.forEach((g, i) => {
    parts.push('', `### P${i + 1} ${g.name}（${g.qRefs.length} 题）`)
    for (const r of g.reasons) parts.push(`可疑：${r}`)
    parts.push(...g.lines)
  })
  return parts.join('\n')
}

/**
 * 拆分结果的校验：覆盖全部题目、编号合法（沿用归并的校验器），
 * 并且每个新考点里的题都来自同一个原考点（拆分只在原考点内部进行）。
 */
export function makeSplitValidator(groups: SplitGroup[]) {
  const qRefs = groups.flatMap((g) => g.qRefs)
  const base = makeMergeValidator(qRefs, [])
  const groupOf = new Map<string, number>()
  groups.forEach((g, i) => g.qRefs.forEach((q) => groupOf.set(q, i)))
  return (raw: unknown): RawMerge => {
    const r = base(raw)
    const seen = new Map<string, Set<number>>()
    for (const [q, ref] of Object.entries(r.assign)) {
      const s = seen.get(ref) ?? new Set<number>()
      s.add(groupOf.get(q)!)
      seen.set(ref, s)
    }
    const mixed = [...seen.entries()].filter(([, s]) => s.size > 1)
    if (mixed.length) {
      throw new Error(
        mixed.map(([ref, s]) => `${ref} 里混了原考点 ${[...s].map((i) => `P${i + 1}`).join('、')} 的题`).join('；') +
          '：拆分只在原考点内部进行，不同原考点的题不要放进同一个新考点',
      )
    }
    return { newPoints: r.newPoints, assign: r.assign, outline: {} }
  }
}

/**
 * 把拆分结果拼回原归并结果（不改入参）：可疑考点换成拆出来的新考点，编号接着原来的 N 往后排；
 * 拆出来的名字和其他考点同名（规范化后）时并过去；原考点的划重点标记传给拆出来的每个考点。
 */
export function applySplit(raw: RawMerge, groups: SplitGroup[], split: RawMerge): RawMerge {
  const suspect = new Set(groups.map((g) => g.ref))
  const usedRefs = new Set(Object.values(raw.assign))
  const kept = raw.newPoints.filter((p) => !suspect.has(p.ref) && usedRefs.has(p.ref))
  let next = Math.max(0, ...raw.newPoints.map((p) => Number(p.ref.slice(1)) || 0)) + 1
  const byName = new Map(kept.map((p) => [normalizePointName(p.name), p.ref]))
  const groupOfQ = new Map<string, SplitGroup>()
  for (const g of groups) for (const q of g.qRefs) groupOfQ.set(q, g)

  const newPoints = kept.map((p) => ({ ...p, aliases: [...p.aliases] }))
  const outline: RawMerge['outline'] = {}
  for (const [ref, flag] of Object.entries(raw.outline)) if (!suspect.has(ref)) outline[ref] = flag
  const refMap = new Map<string, string>()
  const splitUsed = new Set(Object.values(split.assign))
  for (const sp of split.newPoints) {
    if (!splitUsed.has(sp.ref)) continue
    const key = normalizePointName(sp.name)
    let ref = byName.get(key)
    if (!ref) {
      ref = `N${next++}`
      newPoints.push({ ref, name: sp.name, aliases: [...sp.aliases] })
      byName.set(key, ref)
    }
    refMap.set(sp.ref, ref)
  }
  const assign: Record<string, string> = { ...raw.assign }
  for (const [q, sref] of Object.entries(split.assign)) {
    const ref = refMap.get(sref)
    if (!ref) continue
    assign[q] = ref
    const flag = raw.outline[groupOfQ.get(q)?.ref ?? '']
    if (flag && !(ref in outline)) outline[ref] = flag
  }
  return { newPoints, assign, outline }
}
