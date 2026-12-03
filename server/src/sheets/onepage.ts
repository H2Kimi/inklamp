/**
 * 一页纸（M2-G，PLAN 3.10）：把整门课压成一张 A4（正反两面可选）—— 公式、定义、方法步骤、易错点，必考在前。
 * 要点由模型写、存下复用，考点变了才重做；每条带删减名次（rank，0 最重要），前端排版放不下时从名次最大的删起。
 * 考试形式从卷头读；读不到让学生选一次（存在 meta 表）。开卷时多一块「开卷索引」：考点 → 课件、教材的页码（代码找）。
 */
import { tutor } from '@exam/core'
import type { ExamPoint } from '@exam/core'
import * as sheets from '@exam/core/sheets/index.ts'
import type { AppContext } from '../context.ts'
import { examInfo } from '../analysis.ts'
import { type Course, getPages, listSources } from '../repo.ts'
import { jsonLlm, withModel } from '../lessons/common.ts'
import { type SheetCtx, generating, notReady, once, pointInput, readiness, sheetCtx, wrongRates } from './common.ts'
import { type StoredOnePage, readForm, readOnePage, writeForm, writeOnePage } from './store.ts'

export interface OnePageItemView {
  id: string
  kind: sheets.OnePageKind
  text: string
  /** 删减名次：0 最重要（最后删），越大越先删 */
  rank: number
}

export interface OnePagePointView {
  pointId: string
  name: string
  tier: sheets.SheetTier
  items: OnePageItemView[]
}

export interface OnePageSectionView {
  tier: sheets.SheetTier
  /** 必考 / 重点 / 低频 */
  label: string
  points: OnePagePointView[]
}

export interface ExamFormView {
  /** 生效的考试形式；读不到、也没选过为 null（前端让学生选一次） */
  value: sheets.ExamForm | null
  /** chosen：学生选的；paper：卷头读到的 */
  source: 'chosen' | 'paper' | null
  /** 卷头上的原话（例「闭卷笔试」），读不到不带 */
  paperText?: string
}

export interface IndexEntryView {
  pointId: string
  name: string
  refs: { sourceId: string; name: string; pages: number[] }[]
}

export interface OnePageView {
  ready: boolean
  notReadyReason?: string
  status: 'missing' | 'stale' | 'ready'
  generating: boolean
  needKey: boolean
  form: ExamFormView
  onepage: { createdAt: string; sections: OnePageSectionView[]; total: number } | null
  /** 开卷索引：开卷考、而且课件或教材里找得到页码时才有 */
  index: IndexEntryView[] | null
}

const flightKey = (courseId: string) => `onepage:${courseId}`

function pointsOf(sc: SheetCtx): ExamPoint[] {
  return sheets.layoutOrder(sc.view.points)
}

/** 存下的还能用：考点没变（指纹一样），提示词也没升版本 */
function fresh(s: StoredOnePage, points: ExamPoint[]): boolean {
  return s.pointsHash === tutor.pointsHash(points) && s.promptVersion === sheets.ONE_PAGE_VERSION
}

export function examFormOf(ctx: AppContext, sc: SheetCtx): ExamFormView {
  const chosen = readForm(ctx.db, sc.course.id)
  const info = examInfo(sc.view.papers)
  const paper = info.inferred.form ? sheets.parseExamForm(info.form) : null
  const paperText = info.inferred.form ? info.form : undefined
  if (chosen) return { value: chosen, source: 'chosen', ...(paperText ? { paperText } : {}) }
  if (paper) return { value: paper, source: 'paper', ...(paperText ? { paperText } : {}) }
  return { value: null, source: null, ...(paperText ? { paperText } : {}) }
}

export function setExamForm(ctx: AppContext, course: Course, form: sheets.ExamForm): ExamFormView {
  writeForm(ctx.db, course.id, form)
  return examFormOf(ctx, sheetCtx(ctx, course))
}

/** 开卷索引（代码找页码）：课件、笔记、教材里按考点名、别名、课的关键词找 */
export function bookIndex(ctx: AppContext, sc: SheetCtx, points: ExamPoint[]): IndexEntryView[] {
  const pages: sheets.IndexPage[] = []
  for (const s of listSources(ctx.db, sc.course.id)) {
    if (s.role !== 'slides' && s.role !== 'notes' && s.role !== 'textbook') continue
    for (const p of getPages(ctx.db, sc.course.id, s.id)) {
      if (p.garbled || !p.text.trim()) continue
      pages.push({ sourceId: s.id, fileName: s.fileName, page: p.page, text: p.text })
    }
  }
  if (!pages.length) return []
  const keywordsOf = (pid: string) => {
    const k: string[] = []
    for (const l of sc.lc.lessons) if (l.pointIds.includes(pid)) k.push(...l.keywords)
    for (const plan of sc.plans.values()) for (const s of plan.segments) if (s.pointIds.includes(pid)) k.push(...s.keywords)
    return [...new Set(k)]
  }
  const entries = sheets.openBookIndex(
    points.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, keywords: keywordsOf(p.id), slideRefs: p.slideRefs })),
    pages,
  )
  const names = new Map(points.map((p) => [p.id, p.name]))
  return entries.map((e) => ({
    pointId: e.pointId,
    name: names.get(e.pointId) ?? '',
    refs: e.refs.map((r) => ({ sourceId: r.sourceId, name: sheets.shortSourceName(r.fileName), pages: r.pages })),
  }))
}

export function onePageView(ctx: AppContext, course: Course, sc = sheetCtx(ctx, course)): OnePageView {
  const points = pointsOf(sc)
  const r = readiness(ctx, sc, points)
  const stored = readOnePage(ctx.db, course.id)
  const status: OnePageView['status'] = !stored ? 'missing' : fresh(stored, points) ? 'ready' : 'stale'
  const form = examFormOf(ctx, sc)
  let onepage: OnePageView['onepage'] = null
  if (stored) {
    // 排版顺序：必考 → 重点 → 低频；考点内按 定义 → 公式 → 方法 → 易错
    const wrong = wrongRates(ctx, course.id)
    const flat: { pointId: string; item: sheets.OnePageItemDraft; n: number }[] = []
    const ordered: { p: ExamPoint; items: { item: sheets.OnePageItemDraft; n: number }[] }[] = []
    for (const p of points) {
      const mine = stored.items.map((item, n) => ({ item, n, kind: item.kind })).filter((x) => x.item.pointId === p.id)
      if (!mine.length) continue
      const sorted = sheets.sortItemsInPoint(mine)
      ordered.push({ p, items: sorted })
      for (const x of sorted) flat.push({ pointId: p.id, item: x.item, n: x.n })
    }
    const ranks = sheets.dropRanks(
      flat.map((x) => x.item),
      points.map((p) => ({ id: p.id, tier: p.tier as sheets.SheetTier, avgScore: p.stats.avgScorePerPaper, wrongRate: wrong.get(p.id) ?? 0 })),
    )
    const rankOf = new Map(flat.map((x, i) => [x.n, ranks[i]]))
    const sections: OnePageSectionView[] = []
    for (const { p, items } of ordered) {
      const tier = p.tier as sheets.SheetTier
      let sec = sections.at(-1)
      if (!sec || sec.tier !== tier) sections.push((sec = { tier, label: sheets.TIER_TEXT[tier], points: [] }))
      sec.points.push({
        pointId: p.id,
        name: p.name,
        tier,
        items: items.map((x) => ({ id: `${p.id}:${x.n}`, kind: x.item.kind, text: x.item.text, rank: rankOf.get(x.n)! })),
      })
    }
    onepage = { createdAt: stored.createdAt, sections, total: flat.length }
  }
  const idx = form.value === 'open' ? bookIndex(ctx, sc, points) : []
  return {
    ready: r.ready,
    ...(r.reason ? { notReadyReason: r.reason } : {}),
    status,
    generating: generating(ctx, flightKey(course.id)),
    needKey: status !== 'ready' && !ctx.llm(),
    form,
    onepage,
    index: idx.length ? idx : null,
  }
}

/** POST：没有或考点变了就让模型写（regenerate 时也重写）；同一门课同时只写一次 */
export async function generateOnePage(ctx: AppContext, course: Course, opts: { regenerate?: boolean } = {}): Promise<{ view: OnePageView; created: boolean }> {
  const sc = sheetCtx(ctx, course)
  const points = pointsOf(sc)
  const r = readiness(ctx, sc, points)
  if (!r.ready) notReady(r.reason)
  const stored = readOnePage(ctx.db, course.id)
  if (stored && fresh(stored, points) && !opts.regenerate) return { view: onePageView(ctx, course, sc), created: false }
  const llm = jsonLlm(ctx, course.id)
  await once(ctx, flightKey(course.id), async () => {
    const input: sheets.SheetInput = { courseName: course.name, points: points.map((p) => pointInput(sc, p)) }
    const { user, pointRefs } = sheets.buildOnePageUser(input)
    const res = await withModel(
      () =>
        llm.chatJson({
          step: sheets.ONE_PAGE_STEP,
          promptVersion: sheets.ONE_PAGE_VERSION,
          system: sheets.ONE_PAGE_SYSTEM,
          user,
          validate: sheets.makeOnePageValidator(input, pointRefs),
          temperature: 0.3,
          maxTokens: 8000,
        }),
      ctx,
    )
    const s: StoredOnePage = {
      v: 1,
      pointsHash: tutor.pointsHash(points),
      promptVersion: sheets.ONE_PAGE_VERSION,
      model: res.usage.model,
      costYuan: res.costYuan,
      createdAt: ctx.now().toISOString(),
      items: res.data,
    }
    writeOnePage(ctx.db, course.id, s)
  })
  return { view: onePageView(ctx, course), created: true }
}
