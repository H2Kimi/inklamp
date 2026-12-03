/**
 * 开卷索引：考点 → 课件、教材（学生上传的课件和笔记类资料）里的页码。代码按词找，不问模型（页码要准）。
 * 有出处才有；一个考点一条都找不到就不列，整门课都没有就整块不显示。
 */

export interface IndexPoint {
  id: string
  name: string
  aliases: string[]
  /** 课程表里讲这个考点的课的关键词、分段计划的关键词 */
  keywords: string[]
  /** 分析时记下的课件页（目前一般为空） */
  slideRefs?: { sourceId: string; page: number }[]
}

export interface IndexPage {
  sourceId: string
  fileName: string
  page: number
  text: string
}

export interface IndexRef {
  sourceId: string
  fileName: string
  pages: number[]
}

export interface IndexEntry {
  pointId: string
  refs: IndexRef[]
}

export interface IndexOptions {
  /** 每份资料最多列几页 */
  pagesPerSource?: number
  /** 每个考点最多列几份资料 */
  sourcesPerPoint?: number
  /** 一页算命中的最低分：考点名、别名命中算 2，关键词命中算 1 */
  minScore?: number
}

const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase()

/** 考点名、别名（权重 2）和关键词（权重 1），两个字以上、去重 */
function termsOf(p: IndexPoint): { t: string; w: number }[] {
  const out = new Map<string, number>()
  for (const s of [p.name, ...p.aliases]) {
    const t = norm(s)
    if (t.length >= 2) out.set(t, 2)
  }
  for (const s of p.keywords) {
    const t = norm(s)
    if (t.length >= 2 && !out.has(t)) out.set(t, 1)
  }
  return [...out].map(([t, w]) => ({ t, w }))
}

export function openBookIndex(points: IndexPoint[], pages: IndexPage[], opts: IndexOptions = {}): IndexEntry[] {
  const perSource = opts.pagesPerSource ?? 3
  const perPoint = opts.sourcesPerPoint ?? 2
  const minScore = opts.minScore ?? 2
  const normed = pages.map((p) => ({ ...p, n: norm(p.text) }))
  const names = new Map(pages.map((p) => [p.sourceId, p.fileName]))
  const out: IndexEntry[] = []
  for (const pt of points) {
    const terms = termsOf(pt)
    // 资料 → 页 → 分
    const bySource = new Map<string, Map<number, number>>()
    const add = (sid: string, page: number, score: number) => {
      const m = bySource.get(sid) ?? new Map<number, number>()
      m.set(page, Math.max(m.get(page) ?? 0, score))
      bySource.set(sid, m)
    }
    for (const r of pt.slideRefs ?? []) if (names.has(r.sourceId)) add(r.sourceId, r.page, 100)
    for (const pg of normed) {
      let s = 0
      for (const { t, w } of terms) if (pg.n.includes(t)) s += w
      if (s >= minScore) add(pg.sourceId, pg.page, s)
    }
    const refs: (IndexRef & { best: number })[] = []
    for (const [sid, m] of bySource) {
      const top = [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, perSource)
      refs.push({ sourceId: sid, fileName: names.get(sid) ?? '', pages: top.map(([p]) => p).sort((a, b) => a - b), best: top[0][1] })
    }
    refs.sort((a, b) => b.best - a.best || a.fileName.localeCompare(b.fileName))
    if (refs.length) out.push({ pointId: pt.id, refs: refs.slice(0, perPoint).map(({ best: _best, ...r }) => r) })
  }
  return out
}

/** 资料名给索引用：去掉扩展名，超长截短 */
export function shortSourceName(fileName: string, max = 14): string {
  const base = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '').trim()
  const chars = Array.from(base)
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : base
}
