/**
 * 给一节课找片段（后台跑，不阻塞上课）：
 *   读课程名、课程表里这节课的标题、分段计划 → 搜 B 站（课程名；课程名 + 课题；课程名 + 段标题）
 *   → 取视频详情 → 分 P 匹配到集 → 章节 / 字幕定位到时间 → 排序 → 每段存前 3 个进 clips。
 * 有模型 Key 且有字幕时，用便宜模型按字幕给前几个候选重排、写理由（step clip_rank）；没有或失败就用代码排序和模板理由。
 * 状态记在 clip_searches；同一节课同时只跑一个，找过且计划没变就不重跑（force 才重跑）。
 * 出错不抛到课堂：状态记 failed，片段列表退回「去 B 站搜」的链接。
 */
import { createHash } from 'node:crypto'
import { video } from '@exam/core'
import type { LlmClient } from '@exam/core'
import type { AppContext } from '../context.ts'
import { type Db, fromJson, get } from '../db.ts'
import { trackLlm } from '../llm.ts'
import { getCourse } from '../repo.ts'
import { BiliClient, BiliError, type BiliPlayerInfo, type BiliSearchItem, type BiliVideo, isChineseSubtitle } from './client.ts'
import { getLoginSessdata, loginRevision } from './cookie.ts'
import {
  type ClipData,
  type NewClip,
  clipsToRelocate,
  getSearch,
  hiddenVideoKeys,
  locatePageClip,
  replaceSearchClips,
  setSearch,
  topUpCounts,
  upEffectsForCourse,
} from './store.ts'

/* ============================== 课程表与分段计划 ============================== */

export interface LessonInfo {
  id: string
  title: string
  keywords: string[]
  pointIds: string[]
}

export interface PlanSegment {
  key: string
  title: string
  goal: string
  kind: string
  keywords: string[]
  pointIds: string[]
}

const strArr = (x: unknown, max = 20): string[] =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '').slice(0, max).map((s) => s.trim().slice(0, 60)) : []

/** 课程表 JSON 里的全部课（有 id 和 title 的对象；课程表结构是 chapters[].lessons[]，这里不依赖具体层级） */
export function syllabusLessonInfos(db: Db, courseId: string): LessonInfo[] {
  const row = get<{ json: string }>(db, 'SELECT json FROM syllabus WHERE course_id = ?', courseId)
  if (!row) return []
  const root = fromJson<unknown>(row.json, null)
  const stack: unknown[] = [root]
  const out: LessonInfo[] = []
  let guard = 0
  while (stack.length && guard++ < 10000) {
    const x = stack.pop()
    if (Array.isArray(x)) {
      stack.push(...[...x].reverse())
      continue
    }
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    if (typeof o.id === 'string' && typeof o.title === 'string') {
      out.push({ id: o.id, title: o.title.trim().slice(0, 80), keywords: strArr(o.keywords), pointIds: strArr(o.pointIds, 50) })
      continue
    }
    for (const v of Object.values(o).reverse()) if (v && typeof v === 'object') stack.push(v)
  }
  return out
}

/** 在课程表 JSON 里找这节课（按 id） */
export function findLesson(db: Db, courseId: string, lessonId: string): LessonInfo | null {
  return syllabusLessonInfos(db, courseId).find((l) => l.id === lessonId) ?? null
}

/** 分段计划（lesson_plans.json 的 segments）；没有或格式不对返回 null */
export function loadPlanSegments(db: Db, courseId: string, lessonId: string): PlanSegment[] | null {
  const row = get<{ json: string }>(db, 'SELECT json FROM lesson_plans WHERE course_id = ? AND lesson_id = ?', courseId, lessonId)
  if (!row) return null
  const plan = fromJson<{ segments?: unknown }>(row.json, {})
  if (!Array.isArray(plan.segments)) return null
  const out: PlanSegment[] = []
  const seen = new Set<string>()
  for (const s of plan.segments.slice(0, 8) as Record<string, unknown>[]) {
    const key = typeof s?.key === 'string' ? s.key.trim().slice(0, 32) : ''
    const title = typeof s?.title === 'string' ? s.title.trim().slice(0, 80) : ''
    if (!key || !title || seen.has(key)) continue
    seen.add(key)
    out.push({
      key,
      title,
      goal: typeof s.goal === 'string' ? s.goal.slice(0, 200) : '',
      kind: typeof s.kind === 'string' ? s.kind : 'concept',
      keywords: strArr(s.keywords),
      pointIds: strArr(s.pointIds, 50),
    })
  }
  return out.length ? out : null
}

export interface LessonTarget {
  courseName: string
  lesson: LessonInfo
  segments: PlanSegment[]
  /** 课程表里别的课的标题和关键词（判断候选是不是在讲别的课，见 video.topicConflict） */
  otherTerms: string[]
  /** 没有分段计划时用整节课当一段（key = 'lesson'） */
  fromPlan: boolean
  planHash: string
}

/** 这节课要找片段的分段；课程或课都找不到返回 null */
export function lessonTarget(db: Db, courseId: string, lessonId: string): LessonTarget | null {
  const course = getCourse(db, courseId)
  if (!course) return null
  const all = syllabusLessonInfos(db, courseId)
  const lesson = all.find((l) => l.id === lessonId) ?? null
  const otherTerms = all.filter((l) => l.id !== lessonId).flatMap((l) => [l.title, ...l.keywords])
  const plan = loadPlanSegments(db, courseId, lessonId)
  if (!lesson && !plan) return null
  const info: LessonInfo = lesson ?? { id: lessonId, title: plan?.[0]?.title ?? '', keywords: [], pointIds: [] }
  const segments = plan ?? [{ key: 'lesson', title: info.title, goal: '', kind: 'concept', keywords: info.keywords, pointIds: info.pointIds }]
  const planHash = createHash('sha256')
    .update(JSON.stringify([SEARCH_VERSION, course.name, info.title, segments.map((s) => [s.key, s.title, s.keywords])]))
    .digest('hex')
    .slice(0, 16)
  return { courseName: course.name, lesson: info, segments, otherTerms, fromPlan: !!plan, planHash }
}

/**
 * 搜索算法的版本：改了选片逻辑就加一，已有的结果会在下次排队时重找。
 * 3：讲别的课的候选降分（只命中几节课通用的词、又出现别的课的专有词，见 video.topicConflict）
 */
export const SEARCH_VERSION = 3

/* ============================== 选片 ============================== */

export interface SearchTuning {
  /** 课程级搜索里取几个长视频（整套课）看分 P，默认 4 */
  seriesFromCourse: number
  /** 课级搜索里再取几个长视频，默认 2 */
  seriesFromLesson: number
  /** 每段按搜索结果预打分后取几个看详情，默认 4 */
  detailPerSegment: number
  /** 每段对前几个候选取章节 / 字幕定位时间，默认 3 */
  locatePerSegment: number
  /** 每段存几个，默认 3 */
  keepPerSegment: number
  /** 字幕窗口（秒） */
  windowMinSec: number
  windowMaxSec: number
  rank: video.RankOptions['weights']
}

export const DEFAULT_TUNING: SearchTuning = {
  seriesFromCourse: 4,
  seriesFromLesson: 2,
  detailPerSegment: 4,
  locatePerSegment: 3,
  keepPerSegment: 3,
  windowMinSec: 120,
  windowMaxSec: 600,
  rank: undefined,
}

interface Candidate extends video.RankCandidate {
  segKey: string
  page: number
  cid: number | null
  startSec: number | null
  endSec: number | null
  data: ClipData
  hitCount?: number
}

export interface SearchStats {
  segments: number
  searches: number
  details: number
  players: number
  subtitles: number
  requests: number
  cacheHits: number
  blocked: number
  candidates: number
  saved: number
  precision: { subtitle: number; chapter: number; page: number }
  segmentsWithClips: number
  model: { used: boolean; ok: boolean; costYuan: number }
  errors: string[]
  ms: number
}

const LONG_SEC = 90 * 60

function cleanQuery(s: string): string {
  return s
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[{}^_$\\|<>"'`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
}

export interface RunOptions {
  tuning?: Partial<SearchTuning>
  llm?: LlmClient | null
  now?: () => Date
}

/**
 * 找一节课的片段并落库（同步等完）。不处理并发和状态，queueClipSearch 负责那些。
 * 返回统计；某一段出错只记在 stats.errors 里，所有段都失败才抛错。
 */
export async function searchLessonClips(db: Db, client: BiliClient, courseId: string, target: LessonTarget, opts: RunOptions = {}): Promise<SearchStats> {
  const t0 = Date.now()
  const tune = { ...DEFAULT_TUNING, ...(opts.tuning ?? {}) }
  const now = opts.now ?? (() => new Date())
  const before = { ...client.stats }
  const stats: SearchStats = {
    segments: target.segments.length,
    searches: 0,
    details: 0,
    players: 0,
    subtitles: 0,
    requests: 0,
    cacheHits: 0,
    blocked: 0,
    candidates: 0,
    saved: 0,
    precision: { subtitle: 0, chapter: 0, page: 0 },
    segmentsWithClips: 0,
    model: { used: false, ok: false, costYuan: 0 },
    errors: [],
    ms: 0,
  }
  const stop = [...video.courseAliases(target.courseName), ...video.DEFAULT_STOP_PHRASES]
  const login = getLoginSessdata(db) !== null
  const hidden = hiddenVideoKeys(db, courseId, target.lesson.id)
  const upEffect = upEffectsForCourse(db, courseId)
  const teacherCounts = topUpCounts(db, courseId, target.lesson.id)

  const errText = (e: unknown) => (e instanceof BiliError ? e.message : '找片段时出错')
  const search = async (q: string): Promise<BiliSearchItem[]> => {
    const kw = cleanQuery(q)
    if (!kw) return []
    stats.searches++
    try {
      return (await client.searchVideos(kw)).filter((x) => !x.restricted && (x.durationSec === null || x.durationSec >= 60))
    } catch (e) {
      stats.errors.push(errText(e))
      return []
    }
  }
  const details = new Map<string, BiliVideo | null>()
  const detail = async (bvid: string): Promise<BiliVideo | null> => {
    if (details.has(bvid)) return details.get(bvid) ?? null
    stats.details++
    let v: BiliVideo | null = null
    try {
      v = await client.videoInfo(bvid)
      if (v.restricted || v.pages.length === 0) v = null
    } catch (e) {
      stats.errors.push(errText(e))
    }
    details.set(bvid, v)
    return v
  }

  // 1. 搜索：课程名（找整套课）、课程名 + 课题、课程名 + 每段标题
  const courseHits = await search(target.courseName)
  const lessonQ = target.lesson.title ? `${target.courseName} ${target.lesson.title}` : ''
  const lessonHits = lessonQ ? await search(lessonQ) : []
  const segHits = new Map<string, BiliSearchItem[]>()
  for (const seg of target.segments) {
    const q = `${target.courseName} ${seg.title}`
    segHits.set(seg.key, cleanQuery(q) === cleanQuery(lessonQ) ? lessonHits : await search(q))
  }
  if (stats.searches > 0 && courseHits.length + lessonHits.length + [...segHits.values()].flat().length === 0 && stats.errors.length) {
    throw new BiliError('network', stats.errors[0])
  }

  // 2. 详情：整套课（长视频）+ 每段预打分靠前的
  const seriesIds = [
    ...courseHits.filter((x) => (x.durationSec ?? 0) >= LONG_SEC).slice(0, tune.seriesFromCourse),
    ...lessonHits.filter((x) => (x.durationSec ?? 0) >= LONG_SEC).slice(0, tune.seriesFromLesson),
  ].map((x) => x.bvid)
  for (const id of new Set(seriesIds)) await detail(id)

  const byBvid = new Map<string, BiliSearchItem>()
  for (const x of [...courseHits, ...lessonHits, ...[...segHits.values()].flat()]) if (!byBvid.has(x.bvid)) byBvid.set(x.bvid, x)

  const segDetailIds = new Map<string, string[]>()
  for (const seg of target.segments) {
    const pool = new Map<string, { item: BiliSearchItem; pre: number }>()
    const consider = (items: BiliSearchItem[], bonus: number) => {
      items.forEach((it, pos) => {
        const rTitle = video.relevance(seg, it.title, { stop }).score
        const rTag = video.relevance(seg, it.tag.replace(/,/g, ' '), { stop }).score * 0.5
        const pre = Math.max(rTitle, rTag) + bonus - pos * 0.005 + 0.05 * video.popularityScore(it.play)
        const prev = pool.get(it.bvid)
        if (!prev || prev.pre < pre) pool.set(it.bvid, { item: it, pre })
      })
    }
    consider(segHits.get(seg.key) ?? [], 0.1)
    consider(lessonHits, 0.03)
    const ids = [...pool.values()]
      .filter((x) => x.pre >= 0.15 && !hidden.has(`${seg.key}|${x.item.bvid}`))
      .sort((a, b) => b.pre - a.pre)
      .slice(0, tune.detailPerSegment)
      .map((x) => x.item.bvid)
    segDetailIds.set(seg.key, ids)
    for (const id of ids) await detail(id)
  }

  // 3. 每段的候选：多 P 的按分 P 标题匹配到集；单 P 的看视频标题
  const players = new Map<string, BiliPlayerInfo | null>()
  const player = async (bvid: string, cid: number): Promise<BiliPlayerInfo | null> => {
    const k = `${bvid}:${cid}`
    if (players.has(k)) return players.get(k) ?? null
    stats.players++
    let p: BiliPlayerInfo | null = null
    try {
      p = await client.playerInfo(bvid, cid, { login })
    } catch (e) {
      stats.errors.push(errText(e))
    }
    players.set(k, p)
    return p
  }

  const llm = opts.llm ?? null
  const saved: NewClip[] = []
  const ownTexts = [target.lesson.title, ...target.segments.map((x) => x.title)]
  const ownKeywords = [...target.lesson.keywords, ...target.segments.flatMap((x) => x.keywords)]
  for (const seg of target.segments) {
    try {
      const cands: Candidate[] = []
      const topic = video.topicContext(seg, { texts: ownTexts, keywords: ownKeywords }, target.otherTerms ?? [], stop)
      const videoIds = new Set([...seriesIds, ...(segDetailIds.get(seg.key) ?? [])])
      for (const bvid of videoIds) {
        if (hidden.has(`${seg.key}|${bvid}`)) continue
        const v = details.get(bvid)
        if (!v) continue
        const c = candidateFor(seg, v, byBvid.get(bvid), stop, topic)
        if (c) cands.push(c)
      }
      stats.candidates += cands.length
      const teacher = new Map<number, number>()
      for (const [mid, n] of teacherCounts) teacher.set(mid, Math.min(1, n / 3))
      let ranked = video.rankCandidates(cands, { upEffect, teacher, weights: tune.rank })

      // 4. 定位时间：前几个候选取章节和字幕
      for (const r of ranked.slice(0, tune.locatePerSegment)) {
        // rankCandidates 返回的是副本，改原来的候选（同一段里一个视频只有一个候选）
        const c = cands.find((x) => x.bvid === r.bvid)
        if (!c || c.cid === null) continue
        const info = await player(c.bvid, c.cid)
        if (!info) continue
        await locate(seg, c, info, client, stop, tune, stats)
      }
      ranked = video.rankCandidates(cands, { upEffect, teacher, weights: tune.rank })
      let picks = video.pickTop(ranked, { n: Math.max(tune.keepPerSegment, 4) })

      // 5. 有字幕的候选够两个、有模型时，让模型按字幕重排并写理由
      if (llm && picks.filter((p) => p.data.excerpt).length >= 2) {
        stats.model.used = true
        try {
          const ids = picks.map((_, i) => `c${i + 1}`)
          const req = video.clipRankRequest(
            { title: seg.title, goal: seg.goal, keywords: seg.keywords, courseName: target.courseName, lessonTitle: target.lesson.title },
            picks.map((p, i) => ({
              id: ids[i],
              title: p.data.title,
              upName: p.data.upName,
              partTitle: p.data.pageCount > 1 ? p.data.partTitle : null,
              startSec: p.startSec,
              endSec: p.endSec,
              chapterTitle: p.data.chapterTitle,
              excerpt: p.data.excerpt,
            })),
          )
          const r = await llm.chatJson(req)
          stats.model.ok = true
          stats.model.costYuan += r.costYuan
          const order = r.data.ranked
          const byId = new Map(picks.map((p, i) => [ids[i], p]))
          const reordered = order.map((o) => {
            const p = byId.get(o.id)!
            p.data.reason = o.reason
            p.data.reasonBy = 'model'
            return p
          })
          if (reordered.length) picks = reordered
        } catch {
          /* 模型失败：用代码排序和模板理由 */
        }
      }

      picks = picks.slice(0, tune.keepPerSegment)
      picks.forEach((p, i) => {
        if (p.data.reasonBy !== 'model') {
          p.data.reason = video.templateReason({
            precision: p.precision,
            videoTitle: p.data.title,
            partTitle: p.data.partTitle,
            pageCount: p.data.pageCount,
            series: p.series,
            seasonTitle: p.data.seasonTitle,
            chapterTitle: p.data.chapterTitle,
            startSec: p.startSec,
            endSec: p.endSec,
            hits: p.data.hits,
            hitCount: p.hitCount,
            upEffect: p.upMid !== null ? upEffect.get(p.upMid) : undefined,
          })
        }
        p.data.rankScore = p.rankScore
        // 记下这时 UP 主的效果分：读列表时换成现在的效果分重排（看完还错的往后放，见 lessonClipsView）
        p.data.upEffectAtRank = p.breakdown.upEffect
        saved.push({
          segmentKey: seg.key,
          segmentTitle: seg.title,
          rank: i + 1,
          bvid: p.bvid,
          page: p.page,
          cid: p.cid,
          startSec: p.startSec,
          endSec: p.endSec,
          precision: p.precision,
          data: { ...p.data, pointIds: seg.pointIds },
        })
        stats.precision[p.precision]++
      })
      if (picks.length) {
        stats.segmentsWithClips++
        // 这节课后面的段也优先同一位老师
        const mid = picks[0].upMid
        if (mid !== null) teacherCounts.set(mid, (teacherCounts.get(mid) ?? 0) + 1)
      }
    } catch (e) {
      stats.errors.push(errText(e))
    }
  }

  // 一个都没找到又有出错：多半是 B 站暂时拦了，保留原来的片段，记失败
  if (saved.length === 0 && stats.errors.length > 0) throw new BiliError('network', stats.errors[0])
  replaceSearchClips(db, courseId, target.lesson.id, saved, now().toISOString())
  stats.saved = saved.length
  stats.requests = client.stats.requests - before.requests
  stats.cacheHits = client.stats.cacheHits - before.cacheHits
  stats.blocked = client.stats.blocked - before.blocked
  stats.errors = [...new Set(stats.errors)].slice(0, 5)
  stats.ms = Date.now() - t0
  return stats
}

/** 一个视频对一段的候选（只到集）；对不上返回 null */
function candidateFor(
  seg: PlanSegment,
  v: BiliVideo,
  item: BiliSearchItem | undefined,
  stop: string[],
  topic?: video.TopicContext,
): Candidate | null {
  const series = v.pageCount >= 5 || (v.season !== null && v.season.epCount >= 5)
  const titleRel = video.relevance(seg, v.title, { stop })
  let page = v.pages[0]
  let rel: video.Relevance
  /** 打分用的那段文字（分 P 名或视频标题；按标签打分时为 null） */
  let matched: string | null
  if (v.pageCount > 1) {
    const best = video.matchPages(seg, v.pages, { stop })[0]
    if (!best || best.score < 0.25) return null
    page = v.pages.find((p) => p.page === best.page) ?? page
    rel = { ...best, score: Math.min(1, best.score + 0.1 * titleRel.score) }
    matched = best.part
  } else {
    const part = video.meaningfulPart(page.part) ? video.relevance(seg, page.part, { stop }) : null
    rel = part && part.score > titleRel.score ? part : titleRel
    matched = part && part.score > titleRel.score ? page.part : v.title
    if (item) {
      const tagRel = video.relevance(seg, item.tag.replace(/,/g, ' '), { stop })
      if (tagRel.score * 0.5 > rel.score) {
        rel = { ...tagRel, score: tagRel.score * 0.5 }
        matched = null
      }
    }
  }
  // 讲的是别的课（只命中几节课通用的词，又出现别的课的专有词）：相关度减半，多半掉到门槛以下，宁可少一个候选
  if (topic && matched !== null && video.topicConflict(topic, matched, stop)) rel = { ...rel, score: Math.round(rel.score * 500) / 1000 }
  return {
    segKey: seg.key,
    bvid: v.bvid,
    page: page.page,
    cid: page.cid,
    startSec: null,
    endSec: null,
    relevance: rel.score,
    series,
    playCount: v.playCount ?? item?.play ?? null,
    clipSec: page.durationSec || null,
    precision: 'page',
    upMid: v.owner.mid,
    data: {
      title: v.title,
      upName: v.owner.name || item?.author || '',
      upMid: v.owner.mid,
      partTitle: v.pageCount > 1 ? page.part : video.meaningfulPart(page.part) && page.part !== v.title ? page.part : null,
      pageCount: v.pageCount,
      durationSec: page.durationSec || null,
      playCount: v.playCount ?? item?.play ?? null,
      series,
      seasonTitle: v.season?.title ?? null,
      chapterTitle: null,
      hits: rel.hits,
      reason: '',
      reasonBy: 'template',
      excerpt: null,
      pointIds: seg.pointIds,
      relevance: rel.score,
    },
  }
}

/** 用章节和字幕给候选定位时间（改 c） */
async function locate(
  seg: PlanSegment,
  c: Candidate,
  info: BiliPlayerInfo,
  client: BiliClient,
  stop: string[],
  tune: SearchTuning,
  stats: SearchStats,
): Promise<void> {
  const ch = video.locateChapter(seg, info.viewPoints, { stop, durationSec: c.clipSec ?? undefined })
  if (ch) {
    c.precision = 'chapter'
    c.startSec = ch.from
    c.endSec = ch.to
    c.clipSec = ch.to - ch.from
    c.data.chapterTitle = ch.content
    c.data.hits = [...new Set([...c.data.hits, ...ch.hits])]
    c.relevance = Math.max(c.relevance, 0.5 * c.relevance + 0.5 * ch.score)
  }
  if (c.cid === null) return
  const w = await findSubtitleWindow(seg, c.bvid, c.cid, info, client, stop, tune, stats)
  if (!w) return
  c.precision = 'subtitle'
  c.startSec = w.startSec
  c.endSec = w.endSec
  c.clipSec = w.endSec - w.startSec
  c.hitCount = w.hitCount
  c.data.hits = [...new Set([...w.hits, ...c.data.hits])]
  c.data.excerpt = w.excerpt
  c.relevance = Math.max(c.relevance, 0.6 * c.relevance + 0.4 * w.score)
}

async function findSubtitleWindow(
  seg: PlanSegment,
  bvid: string,
  cid: number,
  info: BiliPlayerInfo,
  client: BiliClient,
  stop: string[],
  tune: SearchTuning,
  stats?: SearchStats,
): Promise<video.SubtitleWindow | null> {
  const terms = video.segmentTerms(seg, stop)
  if (!terms.length) return null
  const tracks = info.subtitles
    .filter((s) => isChineseSubtitle(s) && (info.withLogin || !s.ai))
    .sort((a, b) => Number(a.ai) - Number(b.ai))
  for (const ref of tracks) {
    if (stats) stats.subtitles++
    try {
      const lines = await client.subtitleLines(bvid, cid, ref)
      const window = video.subtitleWindow(terms, lines, { minSec: tune.windowMinSec, maxSec: tune.windowMaxSec })
      if (window && window.score >= 0.3) return window
    } catch (e) {
      stats?.errors.push(e instanceof BiliError ? e.message : '取字幕时出错')
    }
  }
  return null
}

/* ============================== 后台排队 ============================== */

const running = new WeakMap<Db, Map<string, Promise<void>>>()
const clients = new WeakMap<Db, BiliClient>()
const relocations = new WeakMap<Db, { revision: number; promise: Promise<void> }>()

function runningMap(db: Db): Map<string, Promise<void>> {
  let m = running.get(db)
  if (!m) {
    m = new Map()
    running.set(db, m)
  }
  return m
}

/** 这个库用的 B 站客户端（默认用真实 fetch 和全局限速队列；测试或整合时可以换） */
export function biliClientFor(ctx: Pick<AppContext, 'db' | 'now'>): BiliClient {
  let c = clients.get(ctx.db)
  if (!c) {
    c = new BiliClient({ db: ctx.db, now: ctx.now, loginSessdata: () => getLoginSessdata(ctx.db) })
    clients.set(ctx.db, c)
  }
  return c
}

export function setBiliClient(ctx: Pick<AppContext, 'db'>, client: BiliClient): void {
  clients.set(ctx.db, client)
}

/** 某节课是不是正在找（本进程里） */
export function isSearching(db: Db, courseId: string, lessonId: string): boolean {
  return runningMap(db).has(`${courseId}\u0000${lessonId}`)
}

async function waitForSearches(db: Db): Promise<void> {
  const m = runningMap(db)
  while (m.size) await Promise.allSettled([...m.values()])
}

/** 等搜索和登录后的字幕定位结束（测试、评测用）。 */
export async function clipSearchesIdle(db: Db): Promise<void> {
  do {
    await waitForSearches(db)
    await relocations.get(db)?.promise
  } while (runningMap(db).size || relocations.has(db))
}

export function isRelocatingClips(db: Db): boolean {
  return relocations.get(db)?.revision === loginRevision(db)
}

/** 登录后给已有整集片段补时间，沿用片段、名次和观看记录。 */
export function queueClipRelocation(ctx: Pick<AppContext, 'db' | 'now'>): void {
  const { db } = ctx
  const revision = loginRevision(db)
  const previous = relocations.get(db)
  if (previous?.revision === revision) return
  const clips = runningMap(db).size ? null : clipsToRelocate(db)
  if (clips?.length === 0) return
  const promise = Promise.resolve(previous?.promise).then(async () => {
    // 登录前就开始找的课也要补，等它们先把整集片段写入库。
    await waitForSearches(db)
    if (loginRevision(db) !== revision) return
    await relocatePageClips(ctx, revision, clips ?? clipsToRelocate(db))
  }).catch(() => {
    /* 后台定位失败时保留已有片段。 */
  }).finally(() => {
    if (relocations.get(db)?.revision === revision) relocations.delete(db)
  })
  relocations.set(db, { revision, promise })
}

async function relocatePageClips(ctx: Pick<AppContext, 'db' | 'now'>, revision: number, clips: ReturnType<typeof clipsToRelocate>): Promise<void> {
  const { db } = ctx
  const client = biliClientFor(ctx)
  const targets = new Map<string, LessonTarget | null>()
  const players = new Map<string, BiliPlayerInfo | null>()
  for (const clip of clips) {
    if (loginRevision(db) !== revision) return
    const key = `${clip.courseId}\u0000${clip.lessonId}`
    if (!targets.has(key)) targets.set(key, lessonTarget(db, clip.courseId, clip.lessonId))
    const target = targets.get(key)
    const segment = target?.segments.find((seg) => seg.key === clip.segmentKey)
    if (!target || !segment) continue
    try {
      // 旧课程包只有分 P 没有 cid，按原视频和分 P 补查。
      const cid = clip.cid ?? (await client.videoInfo(clip.bvid)).pages.find((page) => page.page === clip.page)?.cid
      if (!cid || loginRevision(db) !== revision) continue
      const playerKey = `${clip.bvid}:${cid}`
      if (!players.has(playerKey)) {
        const info = await client.playerInfo(clip.bvid, cid, { login: true }).catch((error: unknown) => {
          if (!(error instanceof BiliError)) throw error
          return null
        })
        players.set(playerKey, info)
      }
      const info = players.get(playerKey)
      if (!info || loginRevision(db) !== revision) continue
      const stop = [...video.courseAliases(target.courseName), ...video.DEFAULT_STOP_PHRASES]
      const window = await findSubtitleWindow(segment, clip.bvid, cid, info, client, stop, DEFAULT_TUNING)
      if (window && loginRevision(db) === revision && !isSearching(db, clip.courseId, clip.lessonId)) locatePageClip(db, clip, cid, window)
    } catch (error) {
      if (!(error instanceof BiliError)) throw error
    }
  }
}

export interface QueueResult {
  /** running：开始找了或者已经在找；done：找过且计划没变，没重跑；failed：刚失败过（10 分钟内不自动重试） */
  status: 'running' | 'done' | 'failed'
  /** 这次新开了一个后台任务 */
  started: boolean
  promise?: Promise<void>
}

export class ClipSearchError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/**
 * 给一节课排队找片段（整合用的入口）。不抛 B 站的错，失败记在 clip_searches。
 * - 正在找：直接返回 running；
 * - 找过（done）且分段计划没变：返回 done，不重跑；force 才重跑；
 * - 刚失败（10 分钟内）：返回 failed，不自动重试；force 才重跑；
 * - 课程或这节课不存在：抛 ClipSearchError(404)。
 */
export function queueClipSearch(
  ctx: Pick<AppContext, 'db' | 'now' | 'llm'>,
  args: { courseId: string; lessonId: string; force?: boolean; tuning?: Partial<SearchTuning> },
): QueueResult {
  const { db } = ctx
  const target = lessonTarget(db, args.courseId, args.lessonId)
  if (!target) throw new ClipSearchError(404, getCourse(db, args.courseId) ? '这节课不存在' : '课程不存在')
  const key = `${args.courseId}\u0000${args.lessonId}`
  const m = runningMap(db)
  const cur = m.get(key)
  if (cur) return { status: 'running', started: false, promise: cur }
  const prev = getSearch(db, args.courseId, args.lessonId)
  if (!args.force && prev) {
    if (prev.status === 'done' && prev.planHash === target.planHash) return { status: 'done', started: false }
    if (prev.status === 'failed' && prev.planHash === target.planHash && ctx.now().getTime() - new Date(prev.updatedAt).getTime() < 10 * 60 * 1000) {
      return { status: 'failed', started: false }
    }
  }
  const startedAt = ctx.now().toISOString()
  setSearch(db, args.courseId, args.lessonId, { status: 'running', planHash: target.planHash, startedAt, stats: {} }, startedAt)
  const inner = ctx.llm()
  const llm = inner ? trackLlm(inner, db, { courseId: args.courseId, now: ctx.now }) : null
  const p = (async () => {
    try {
      const stats = await searchLessonClips(db, biliClientFor(ctx as AppContext), args.courseId, target, { llm, now: ctx.now, tuning: args.tuning })
      setSearch(db, args.courseId, args.lessonId, { status: 'done', planHash: target.planHash, stats: stats as unknown as Record<string, unknown> }, ctx.now().toISOString())
    } catch (e) {
      const msg = e instanceof BiliError ? e.message : '找片段时出错'
      try {
        setSearch(db, args.courseId, args.lessonId, { status: 'failed', error: msg, planHash: target.planHash }, ctx.now().toISOString())
      } catch {
        /* 库已关闭 */
      }
    } finally {
      m.delete(key)
    }
  })()
  m.set(key, p)
  return { status: 'running', started: true, promise: p }
}
