/**
 * 组卷：给卷子的每一道题挑考点、挑题。纯函数，同一个 seed 结果相同。
 *
 * 挑考点（从分值大的题开始填）：
 * - 只用分层不是「不考」的考点；优先挑题型对得上的（往年在这种题型里考过的）
 * - 分数 = 分层权重（必考 4、重点 2.5、低频 1）× 薄弱程度（考试时还记得的概率越低越高）× 题型完全一致 1.15
 *   × 分值相近（往年考这个考点的题和这个题位分值差得越多越低）× 有现成题（不用花钱）1.2 × 小抖动，
 *   再除以 (1 + 2 × 这套卷里已经用了几次)：同一个考点尽量不重复，覆盖面更广
 *
 * 挑题（优先级从高到低）：
 * 1. 计算题且考点有母题：换数题（答案由程序算）
 * 2. 还没做过的往年原题
 * 3. 还没做过的资料习题
 * 4. 以前 AI 出过、还没做过的题（复用，不花钱）
 * 5. 填空题且考点有答案是一个数（或一个概率）的母题：换数题（不花钱，答案可靠；没有往年卷的课主要靠它）
 * 6. 做过、但不是最近做的（往年题、习题、AI 题，最久没碰的先）
 * 7. 都没有：让 AI 新出（generate）
 * 最近做过的（recent）一律不出；同一道题一套卷里只出一次；同一个母题一套卷里只出一次。
 */
import { variantFamily } from '../math/families.ts'
import { createRng } from '../math/random.ts'
import type { ResponseType } from '../types.ts'
import { compatible, kindOf } from './blueprint.ts'
import type { AssembleCandidate, AssembleInput, AssemblePoint, AssembleResult, AssembledItem } from './types.ts'

export const TIER_WEIGHT: Record<string, number> = { must: 4, key: 2.5, low: 1, none: 0 }

/** 薄弱程度：考试时还记得的概率 0 → 1.6，1 → 0.6；没有状态按 0.1 算 */
export const needOf = (p: Pick<AssemblePoint, 'pAtExam'>) => 0.6 + (1 - Math.max(0, Math.min(1, p.pAtExam ?? 0.1)))

/** 分值相近：往年考这个考点（同类题型）的题的分值中位数和题位分值一样为 1，差 1.5 倍约 0.62，差 5 倍约 0.29；没有往年题为 1 */
export function sizeFit(p: Pick<AssemblePoint, 'scores'>, response: ResponseType, score: number): number {
  const xs = (p.scores ?? []).filter((x) => x.score > 0 && compatible(response, x.response)).map((x) => x.score).sort((a, b) => a - b)
  if (!xs.length || score <= 0) return 1
  const mid = xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2
  return 1 / (1 + 1.5 * Math.abs(Math.log(score / mid)))
}

const blankable = new Map<string, boolean>()

/** 这个母题的答案是不是一个数或一个概率（能放进填空题）：行列式、秩、代数余子式、概率类 */
export function blankFamily(family: string): boolean {
  let ok = blankable.get(family)
  if (ok === undefined) {
    try {
      const a = variantFamily(family)?.make(1).answer
      ok = !!a && (a.type === 'scalar' || (a.type === 'text' && /^(?:泊松)?概率\s*[:：]/.test(a.value)))
    } catch {
      ok = false
    }
    blankable.set(family, ok)
  }
  return ok
}

interface Slot {
  section: number
  no: number
  score: number
  response: ResponseType
  order: number
}

export function assembleMock(input: AssembleInput): AssembleResult {
  const { blueprint, recent } = input
  const rng = createRng(`mock:${input.seed}`)
  const points = input.points.filter((p) => (TIER_WEIGHT[p.tier] ?? 0) > 0)
  const slots: Slot[] = []
  blueprint.sections.forEach((s, si) => s.scores.forEach((score, i) => slots.push({ section: si, no: i + 1, score, response: s.response, order: slots.length })))
  if (points.length === 0 || slots.length === 0) return { items: [], generate: [] }

  const uses = new Map<string, number>()
  const picked = new Set<string>()
  const families = new Set<string>()
  const byPoint = new Map<string, AssembleCandidate[]>()
  for (const c of input.candidates) {
    if (recent.has(c.id)) continue
    const list = byPoint.get(c.pointId) ?? []
    list.push(c)
    byPoint.set(c.pointId, list)
  }

  const freeFor = (p: AssemblePoint, slot: Slot) =>
    (kindOf(slot.response) === 'calc' && p.families.some((f) => !families.has(f))) ||
    (kindOf(slot.response) === 'blank' && p.families.some((f) => !families.has(f) && blankFamily(f))) ||
    (byPoint.get(p.id) ?? []).some((c) => !picked.has(c.id) && compatible(slot.response, c.response))

  // 分值大的题先挑（大题落到往年考大题的考点上）；同分按卷面顺序
  const order = [...slots].sort((a, b) => b.score - a.score || a.order - b.order)
  const chosen = new Map<number, AssembledItem>()
  for (const slot of order) {
    const compat = points.filter((p) => p.responseTypes.some((t) => compatible(slot.response, t)))
    const pool = compat.length ? compat : points
    let best: AssemblePoint | null = null
    let bestScore = -Infinity
    for (const p of pool) {
      const exact = p.responseTypes.includes(slot.response) ? 1.15 : 1
      const free = freeFor(p, slot) ? 1.2 : 1
      const jitter = 0.9 + 0.2 * rng.next()
      const s = ((TIER_WEIGHT[p.tier] ?? 0) * needOf(p) * exact * sizeFit(p, slot.response, slot.score) * free * jitter) / (1 + 2 * (uses.get(p.id) ?? 0))
      if (s > bestScore) [best, bestScore] = [p, s]
    }
    const p = best!
    uses.set(p.id, (uses.get(p.id) ?? 0) + 1)
    chosen.set(slot.order, pickSource(slot, p))
  }

  function pickSource(slot: Slot, p: AssemblePoint): AssembledItem {
    const base = { ord: slot.order, section: slot.section, no: slot.no, score: slot.score, response: slot.response, pointId: p.id }
    if (kindOf(slot.response) === 'calc') {
      const fams = rng.shuffle(p.families.filter((f) => !families.has(f)))
      if (fams.length) {
        families.add(fams[0])
        return { ...base, source: 'variant', family: fams[0], seed: rng.int(1, 999_999_999) }
      }
    }
    const cands = rng.shuffle((byPoint.get(p.id) ?? []).filter((c) => !picked.has(c.id) && compatible(slot.response, c.response)))
    // 题型完全一致的排前面（shuffle 之后稳定排序，同一档里顺序随机）
    cands.sort((a, b) => Number(b.response === slot.response) - Number(a.response === slot.response))
    const firstOf = (pred: (c: AssembleCandidate) => boolean) => cands.find(pred)
    let c =
      firstOf((x) => x.source === 'past' && !x.done) ??
      firstOf((x) => x.source === 'exercise' && !x.done) ??
      firstOf((x) => x.source === 'ai' && !x.done)
    if (!c && kindOf(slot.response) === 'blank') {
      const fams = rng.shuffle(p.families.filter((f) => !families.has(f) && blankFamily(f)))
      if (fams.length) {
        families.add(fams[0])
        return { ...base, source: 'variant', family: fams[0], seed: rng.int(1, 999_999_999) }
      }
    }
    if (!c) {
      const old = cands.filter((x) => x.done).sort((a, b) => (a.lastUsedAt ?? '').localeCompare(b.lastUsedAt ?? ''))
      c = old[0]
    }
    if (c) {
      picked.add(c.id)
      return { ...base, source: c.source, questionId: c.id }
    }
    return { ...base, source: 'generate' }
  }

  const items = slots.map((s) => chosen.get(s.order)!)
  const gen = new Map<string, { pointId: string; response: ResponseType; count: number; score: number }>()
  for (const it of items) {
    if (it.source !== 'generate') continue
    const k = `${it.pointId}\u0000${it.response}`
    const g = gen.get(k) ?? { pointId: it.pointId, response: it.response, count: 0, score: it.score }
    g.count++
    gen.set(k, g)
  }
  return { items, generate: [...gen.values()] }
}
