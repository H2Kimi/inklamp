/**
 * 打印版的排版（纯函数，web/tests/sheets.test.ts 测）：块的高度先在页面里量好（px），这里只做「按顺序填栏、分页、删到放得下」。
 * - 填栏用顺序填（Next Fit）：一栏放不下就换下一栏，块不拆开；删掉块不会让栏数变多，所以「删到放得下」可以一条一条试。
 * - 比一整栏还高的块单独占一栏（会被裁掉一点，比整张纸排不出来好）。
 */

/** 1 mm 是多少 CSS 像素（CSS 规定 96 px = 1 in） */
export const PX_PER_MM = 96 / 25.4

/** A4（mm） */
export const PAGE = { w: 210, h: 297 }

export interface Block {
  key: string
  /** 高度（px） */
  h: number
}

/** 按顺序把块填进 cols 栏、每栏高 H；返回每栏的 key。放不下返回 null */
export function fillColumns(blocks: Block[], cols: number, H: number): string[][] | null {
  const out: string[][] = [[]]
  let used = 0
  for (const b of blocks) {
    if (used + b.h <= H + 0.5 || (out[out.length - 1].length === 0 && b.h > H)) {
      out[out.length - 1].push(b.key)
      used += b.h
      continue
    }
    if (out.length >= cols) return null
    out.push([b.key])
    used = b.h
  }
  return out
}

/** 按顺序填进 cols 栏时最矮的栏高（答案区两栏排平用） */
export function minColumnHeight(blocks: Block[], cols: number): number {
  if (!blocks.length) return 0
  const total = blocks.reduce((a, b) => a + b.h, 0)
  let lo = Math.max(...blocks.map((b) => b.h), total / cols)
  let hi = total
  if (fillColumns(blocks, cols, lo)) return Math.ceil(lo)
  for (let i = 0; i < 40 && hi - lo > 0.5; i++) {
    const mid = (lo + hi) / 2
    if (fillColumns(blocks, cols, mid)) hi = mid
    else lo = mid
  }
  return Math.ceil(hi)
}

/* ============================== 自测单：分页 ============================== */

export interface SheetGeometry {
  /** 一页内容区的高度（px，去掉页边距和页脚） */
  pageH: number
  /** 第一页标题占的高度（px） */
  titleH: number
  /** 答案区的标题行和上面的分隔（px） */
  answerHeadH: number
  /** 每页几栏 */
  cols: number
}

export interface SheetPage {
  /** 这一页有没有标题（第一页） */
  title: boolean
  /** 题目区：每栏的块 key；答案另起一页时，答案页这里为空 */
  q: string[][]
  /** 答案区：每栏的块 key；没有答案的页为空 */
  a: string[][]
  /** 答案区的栏高（px，两栏排平）；答案页为整页 */
  aH: number
  /** 这页是答案页（答案另起一页时） */
  answersPage?: boolean
}

/**
 * 自测单分页。groups 里每组一个题目块和一个答案块（key 一一对应，顺序同组的顺序）。
 * - 答案在每页底部（默认）：一组一组往这一页加，答案区（两栏排平）+ 题目区（两栏顺序填）放得下就加，放不下换页。
 * - 答案另起一页：题目顺序填满各页，答案再从新的一页开始顺序填。
 */
export function paginateSheet(groups: { q: Block; a: Block }[], g: SheetGeometry, answersSeparate: boolean): SheetPage[] {
  const pages: SheetPage[] = []
  const avail = (first: boolean) => g.pageH - (first ? g.titleH : 0)
  if (answersSeparate) {
    const flow = (blocks: Block[], answers: boolean) => {
      let i = 0
      while (i < blocks.length) {
        const first = pages.length === 0
        const H = avail(first) - (answers ? g.answerHeadH : 0)
        // 尽量多放：从 i 开始找能放下的最长一段
        let n = 1
        while (i + n < blocks.length && fillColumns(blocks.slice(i, i + n + 1), g.cols, H)) n++
        const cols = fillColumns(blocks.slice(i, i + n), g.cols, H) ?? [blocks.slice(i, i + n).map((b) => b.key)]
        pages.push(answers ? { title: first, q: [], a: cols, aH: H, answersPage: true } : { title: first, q: cols, a: [], aH: 0 })
        i += n
      }
    }
    flow(groups.map((x) => x.q), false)
    flow(groups.map((x) => x.a), true)
    return pages
  }
  let i = 0
  while (i < groups.length) {
    const first = pages.length === 0
    let best: SheetPage | null = null
    for (let n = 1; i + n <= groups.length; n++) {
      const slice = groups.slice(i, i + n)
      const aH = minColumnHeight(slice.map((x) => x.a), g.cols)
      const qH = avail(first) - g.answerHeadH - aH
      const q = fillColumns(slice.map((x) => x.q), g.cols, qH)
      if (!q) break
      best = { title: first, q, a: fillColumns(slice.map((x) => x.a), g.cols, aH) ?? [slice.map((x) => x.a.key)], aH }
    }
    if (!best) {
      // 一组就比一页还高：单独一页（会被裁掉一点）
      const x = groups[i]
      best = { title: first, q: [[x.q.key]], a: [[x.a.key]], aH: x.a.h }
      i += 1
    } else {
      i += best.q.flat().length
    }
    pages.push(best)
  }
  return pages
}

/* ============================== 一页纸：删到放得下 ============================== */

export interface OnePageUnit {
  /** 条目 id */
  key: string
  /** 删减名次：0 最重要，越大越先删 */
  rank: number
  /** 条目本身的高度 */
  h: number
  /** 考点 id（同一考点的第一条带考点名） */
  pointId: string
  /** 分层（同一分层的第一条带分层标题） */
  section: string
}

export interface OnePageFit {
  /** 保留的条目，按排版顺序；每栏一组 */
  columns: string[][]
  /** 删掉的条目 key */
  dropped: string[]
}

/**
 * 一页纸：条目按排版顺序给（必考在前），考点名、分层标题粘在各自第一条保留的条目前面一起算高度；
 * 放不下就删名次最大的一条再排，直到放得下。fixed 是必须放的块（开卷索引），排在最后、不删。
 * headH：考点名的高度（按考点 id）；sectionH：分层标题的高度。
 */
export function fitOnePage(
  units: OnePageUnit[],
  opts: { cols: number; H: number; pointH: (pointId: string) => number; sectionH: (section: string) => number; fixed?: Block[] },
): OnePageFit {
  const byRank = [...units].sort((a, b) => b.rank - a.rank)
  const fixed = opts.fixed ?? []
  const layout = (keep: OnePageUnit[]) => {
    const blocks: Block[] = []
    let lastPoint = ''
    let lastSection = ''
    for (const u of keep) {
      let h = u.h
      if (u.section !== lastSection) h += opts.sectionH(u.section)
      if (u.pointId !== lastPoint) h += opts.pointH(u.pointId)
      lastPoint = u.pointId
      lastSection = u.section
      blocks.push({ key: u.key, h })
    }
    return fillColumns([...blocks, ...fixed], opts.cols, opts.H)
  }
  const dropped = new Set<string>()
  for (let k = 0; k <= byRank.length; k++) {
    const keep = units.filter((u) => !dropped.has(u.key))
    const cols = layout(keep)
    if (cols) return { columns: cols, dropped: [...dropped] }
    if (k < byRank.length) dropped.add(byRank[k].key)
  }
  // 连索引都放不下：只放索引
  return { columns: fillColumns(fixed, opts.cols, opts.H) ?? [fixed.map((b) => b.key)], dropped: [...dropped] }
}

/** 删减提示：「内容太多，已按重要程度删掉了 x 条」；没删返回 null */
export function droppedHint(n: number): string | null {
  return n > 0 ? `内容太多，已按重要程度删掉了 ${n} 条` : null
}
