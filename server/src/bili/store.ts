/**
 * 片段的存取：clips、clip_views、clip_searches 三张表（迁移第 5 条）。
 * 链接（playerUrl / webUrl）在读出时由白名单函数现拼，库里不存 URL。
 */
import { randomBytes } from 'node:crypto'
import { video } from '@exam/core'
import type { Override } from '@exam/core'
import { effectiveView } from '../analysis.ts'
import { type Db, all, fromJson, get, run, toJson, tx } from '../db.ts'
import { mergedInto } from '../practice.ts'
import { listOverrides } from '../repo.ts'

export type ClipPrecision = video.ClipPrecision
export type ClipOrigin = 'search' | 'pack'

/** 存在 data_json 里的字段 */
export interface ClipData {
  title: string
  upName: string
  upMid: number | null
  partTitle: string | null
  pageCount: number
  durationSec: number | null
  playCount: number | null
  series: boolean
  seasonTitle: string | null
  chapterTitle: string | null
  hits: string[]
  reason: string
  reasonBy: 'template' | 'model'
  excerpt: string | null
  pointIds: string[]
  relevance?: number
  rankScore?: number
  /** 找片段时这位 UP 主的效果分（-1..1，已算进 rankScore）；读列表时用现在的效果分替换它重排 */
  upEffectAtRank?: number
}

/** 接口返回的片段 */
export interface Clip extends ClipData {
  id: string
  courseId: string
  lessonId: string
  segmentKey: string
  segmentTitle: string
  rank: number
  bvid: string
  page: number
  cid: number | null
  startSec: number | null
  endSec: number | null
  precision: ClipPrecision
  origin: ClipOrigin
  hidden: boolean
  /** 看过几次 */
  views: number
  lastViewedAt: string | null
  playerUrl: string
  webUrl: string
  createdAt: string
  /** 这门课里看过这位 UP 主的片段后复测的效果分（-1..1）；没有看过或没有复测时不带。只在片段列表里有 */
  upEffect?: number
}

/** 写库用：一个片段（不含 id、时间、观看） */
export interface NewClip {
  segmentKey: string
  segmentTitle: string
  rank: number
  bvid: string
  page: number
  cid: number | null
  startSec: number | null
  endSec: number | null
  precision: ClipPrecision
  data: ClipData
}

interface ClipRow {
  id: string
  course_id: string
  lesson_id: string
  segment_key: string
  segment_title: string
  rank: number
  bvid: string
  page: number
  cid: number | null
  start_sec: number | null
  end_sec: number | null
  precision: ClipPrecision
  data_json: string
  origin: ClipOrigin
  hidden: number
  created_at: string
  views?: number
  last_view?: string | null
}

export function newClipId(): string {
  return `clip_${randomBytes(9).toString('hex')}`
}

const EMPTY_DATA: ClipData = {
  title: '',
  upName: '',
  upMid: null,
  partTitle: null,
  pageCount: 1,
  durationSec: null,
  playCount: null,
  series: false,
  seasonTitle: null,
  chapterTitle: null,
  hits: [],
  reason: '',
  reasonBy: 'template',
  excerpt: null,
  pointIds: [],
}

/** 库里一行 → 接口对象；bvid 或分 P 不合法的行返回 null（不拼链接、不返回） */
function toClip(r: ClipRow): Clip | null {
  if (!video.isBvid(r.bvid) || !Number.isInteger(r.page) || r.page < 1) return null
  const data = { ...EMPTY_DATA, ...fromJson<Partial<ClipData>>(r.data_json, {}) }
  const start = r.start_sec === null ? null : Number(r.start_sec)
  let playerUrl: string
  let webUrl: string
  try {
    playerUrl = video.playerUrl({ bvid: r.bvid, page: r.page, startSec: start })
    webUrl = video.webUrl({ bvid: r.bvid, page: r.page, startSec: start })
  } catch {
    return null
  }
  return {
    ...data,
    id: r.id,
    courseId: r.course_id,
    lessonId: r.lesson_id,
    segmentKey: r.segment_key,
    segmentTitle: r.segment_title,
    rank: r.rank,
    bvid: r.bvid,
    page: r.page,
    cid: r.cid === null ? null : Number(r.cid),
    startSec: start,
    endSec: r.end_sec === null ? null : Number(r.end_sec),
    precision: r.precision,
    origin: r.origin,
    hidden: !!r.hidden,
    views: Number(r.views ?? 0),
    lastViewedAt: r.last_view ?? null,
    playerUrl,
    webUrl,
    createdAt: r.created_at,
  }
}

const SELECT_CLIPS = `SELECT c.*, (SELECT COUNT(*) FROM clip_views v WHERE v.clip_id = c.id) AS views,
  (SELECT MAX(at) FROM clip_views v WHERE v.clip_id = c.id) AS last_view FROM clips c`

/** 一节课的片段，按段、课程包优先、名次排；默认不含隐藏的 */
export function listLessonClips(db: Db, courseId: string, lessonId: string, opts: { includeHidden?: boolean } = {}): Clip[] {
  const rows = all<ClipRow>(
    db,
    `${SELECT_CLIPS} WHERE c.course_id = ? AND c.lesson_id = ? ${opts.includeHidden ? '' : 'AND c.hidden = 0'}
     ORDER BY c.segment_key, CASE c.origin WHEN 'pack' THEN 0 ELSE 1 END, c.rank`,
    courseId,
    lessonId,
  )
  return rows.map(toClip).filter((c): c is Clip => c !== null)
}

export function getClip(db: Db, id: string): Clip | null {
  const r = get<ClipRow>(db, `${SELECT_CLIPS} WHERE c.id = ?`, id)
  return r ? toClip(r) : null
}

/** 只取还没有时间、且学生仍保留的片段。 */
export function clipsToRelocate(db: Db): Clip[] {
  return all<ClipRow>(db, "SELECT * FROM clips WHERE precision = 'page' AND hidden = 0 ORDER BY course_id, lesson_id, segment_key, rank")
    .map(toClip).filter((clip): clip is Clip => clip !== null)
}

/** 原地补上时间。异步取字幕期间若已隐藏、定位或换了分集，跳过这一条。 */
export function locatePageClip(db: Db, clip: Clip, cid: number, window: video.SubtitleWindow): void {
  const key = [clip.id, clip.bvid, clip.page, clip.cid, clip.segmentKey] as const
  const eligible = "id = ? AND bvid = ? AND page = ? AND cid IS ? AND segment_key = ? AND precision = 'page' AND hidden = 0"
  const row = get<{ data_json: string }>(db, `SELECT data_json FROM clips WHERE ${eligible}`, ...key)
  if (!row || window.startSec < 0 || window.endSec > 86400 || window.startSec >= window.endSec) return
  const data = { ...EMPTY_DATA, ...fromJson<Partial<ClipData>>(row.data_json, {}) }
  data.hits = [...new Set([...window.hits, ...data.hits])]
  data.excerpt = window.excerpt
  data.reasonBy = 'template'
  data.reason = video.templateReason({
    precision: 'subtitle',
    videoTitle: data.title,
    partTitle: data.partTitle,
    pageCount: data.pageCount,
    series: data.series,
    seasonTitle: data.seasonTitle,
    startSec: window.startSec,
    endSec: window.endSec,
    hits: data.hits,
    hitCount: window.hitCount,
  })
  run(db, "UPDATE clips SET cid = ?, start_sec = ?, end_sec = ?, precision = 'subtitle', data_json = ? WHERE id = ?",
    cid, window.startSec, window.endSec, toJson(data), clip.id)
}

/** 课程里每段排第一、没隐藏的片段的 UP 主（算「前后讲法一致」的加分），可以排除某节课 */
export function topUpCounts(db: Db, courseId: string, exceptLessonId?: string): Map<number, number> {
  const rows = all<{ data_json: string; lesson_id: string }>(
    db,
    `SELECT c.data_json, c.lesson_id FROM clips c
     WHERE c.course_id = ? AND c.hidden = 0 AND c.rank = (
       SELECT MIN(rank) FROM clips d WHERE d.course_id = c.course_id AND d.lesson_id = c.lesson_id AND d.segment_key = c.segment_key AND d.hidden = 0)`,
    courseId,
  )
  const out = new Map<number, number>()
  for (const r of rows) {
    if (exceptLessonId && r.lesson_id === exceptLessonId) continue
    const mid = fromJson<Partial<ClipData>>(r.data_json, {}).upMid
    if (typeof mid === 'number') out.set(mid, (out.get(mid) ?? 0) + 1)
  }
  return out
}

/**
 * 换掉一节课里搜索得到的片段（课程包来的不动）。
 * 同一段、同一视频、同一集的沿用原来的 id（前端拿着的 id 还能用）；学生隐藏过的保留为隐藏，不会再冒出来。
 */
export function replaceSearchClips(db: Db, courseId: string, lessonId: string, clips: readonly NewClip[], at: string): void {
  tx(db, () => {
    const old = all<{ id: string; segment_key: string; bvid: string; page: number; hidden: number; created_at: string }>(
      db,
      `SELECT id, segment_key, bvid, page, hidden, created_at FROM clips WHERE course_id = ? AND lesson_id = ? AND origin = 'search'`,
      courseId,
      lessonId,
    )
    const byKey = new Map(old.map((o) => [`${o.segment_key}|${o.bvid}|${o.page}`, o]))
    // 隐藏过的留着（学生点过「换一个」的视频，重新搜索也不再冒出来），其余的换掉
    run(db, `DELETE FROM clips WHERE course_id = ? AND lesson_id = ? AND origin = 'search' AND hidden = 0`, courseId, lessonId)
    for (const c of clips) {
      const prev = byKey.get(`${c.segmentKey}|${c.bvid}|${c.page}`)
      if (prev?.hidden) continue
      insertClip(db, courseId, lessonId, c, 'search', at, prev ? { id: prev.id, hidden: false, createdAt: prev.created_at } : undefined)
    }
  })
}

function insertClip(
  db: Db,
  courseId: string,
  lessonId: string,
  c: NewClip,
  origin: ClipOrigin,
  at: string,
  keep?: { id: string; hidden: boolean; createdAt: string },
): string {
  const id = keep?.id ?? newClipId()
  run(
    db,
    `INSERT INTO clips (id, course_id, lesson_id, segment_key, segment_title, rank, bvid, page, cid, start_sec, end_sec, precision,
       data_json, origin, hidden, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    courseId,
    lessonId,
    c.segmentKey,
    c.segmentTitle,
    c.rank,
    c.bvid,
    c.page,
    c.cid,
    c.startSec,
    c.endSec,
    c.precision,
    toJson(c.data),
    origin,
    keep?.hidden ? 1 : 0,
    keep?.createdAt ?? at,
  )
  return id
}

export function setClipHidden(db: Db, id: string, hidden: boolean): boolean {
  return run(db, 'UPDATE clips SET hidden = ? WHERE id = ?', hidden ? 1 : 0, id).changes > 0
}

/** 记一次观看；算效果要的字段（UP 主、考点）一起存，片段以后被替换也不丢 */
export function recordView(db: Db, clip: Clip, at: string, seconds: number | null): number {
  const label = clip.partTitle && clip.pageCount > 1 ? clip.partTitle : clip.title
  return run(
    db,
    `INSERT INTO clip_views (clip_id, course_id, lesson_id, segment_key, bvid, page, up_mid, up_name, label, point_ids, at, seconds)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    clip.id,
    clip.courseId,
    clip.lessonId,
    clip.segmentKey,
    clip.bvid,
    clip.page,
    clip.upMid,
    clip.upName,
    label.slice(0, 200),
    toJson(clip.pointIds),
    at,
    seconds,
  ).lastInsertRowid
}

/* ============================== 搜索状态 ============================== */

export type SearchStatus = 'running' | 'done' | 'failed'

export interface SearchRow {
  status: SearchStatus
  error: string | null
  planHash: string | null
  stats: Record<string, unknown>
  startedAt: string | null
  updatedAt: string
}

export function getSearch(db: Db, courseId: string, lessonId: string): SearchRow | null {
  const r = get<{ status: SearchStatus; error: string | null; plan_hash: string | null; stats_json: string; started_at: string | null; updated_at: string }>(
    db,
    'SELECT status, error, plan_hash, stats_json, started_at, updated_at FROM clip_searches WHERE course_id = ? AND lesson_id = ?',
    courseId,
    lessonId,
  )
  if (!r) return null
  return { status: r.status, error: r.error, planHash: r.plan_hash, stats: fromJson(r.stats_json, {}), startedAt: r.started_at, updatedAt: r.updated_at }
}

export function setSearch(
  db: Db,
  courseId: string,
  lessonId: string,
  s: { status: SearchStatus; error?: string | null; planHash?: string | null; stats?: Record<string, unknown>; startedAt?: string | null },
  at: string,
): void {
  run(
    db,
    `INSERT INTO clip_searches (course_id, lesson_id, status, error, plan_hash, stats_json, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(course_id, lesson_id) DO UPDATE SET status = excluded.status, error = excluded.error,
       plan_hash = COALESCE(excluded.plan_hash, clip_searches.plan_hash), stats_json = excluded.stats_json,
       started_at = COALESCE(excluded.started_at, clip_searches.started_at), updated_at = excluded.updated_at`,
    courseId,
    lessonId,
    s.status,
    s.error ?? null,
    s.planHash ?? null,
    toJson(s.stats ?? {}),
    s.startedAt ?? null,
    at,
  )
}

/* ============================== 效果（现算） ============================== */

export interface ClipViewEffect {
  viewId: number
  clipId: string
  lessonId: string
  segmentKey: string
  bvid: string
  page: number
  upMid: number | null
  upName: string
  label: string
  pointIds: string[]
  at: string
  /** 观看后 windowHours 内、这些考点的作答 */
  correct: number
  wrong: number
}

/**
 * 考点 id → 现在生效的考点 id：被学生合并掉的考点顺着合并修正找到还在的那个，其余原样返回。
 * 观看记录里存的是当时的考点 id，作答里可能有合并前的旧 id，算效果前两边都换成现在的 id。
 * 没有合并修正时不算生效视图（直接原样返回）。
 */
export function pointResolver(db: Db, courseId: string, live?: ReadonlySet<string>): (pointId: string) => string {
  const ops = listOverrides(db, courseId).map((o) => o.op).filter((o): o is Override => !!o)
  if (!ops.some((o) => o.op === 'merge')) return (id) => id
  const liveSet = new Set(live ?? effectiveView(db, courseId).points.map((p) => p.id))
  const memo = new Map<string, string>()
  return (id) => {
    let r = memo.get(id)
    if (r === undefined) {
      r = mergedInto(ops, id, liveSet) ?? id
      memo.set(id, r)
    }
    return r
  }
}

/**
 * 每次观看之后 2 小时内（可调）这一段对应考点的作答对错，现算、不存表。
 * 同一次作答落在两次观看的窗口里会两边都算。考点被合并过时按现在的考点 id 比对（见 pointResolver）。
 */
export function clipViewEffects(
  db: Db,
  courseId: string,
  opts: { windowHours?: number; pointIds?: readonly string[]; limit?: number; resolve?: (pointId: string) => string } = {},
): ClipViewEffect[] {
  const windowMs = (opts.windowHours ?? 2) * 3600 * 1000
  const views = all<{
    id: number
    clip_id: string
    lesson_id: string
    segment_key: string
    bvid: string
    page: number
    up_mid: number | null
    up_name: string
    label: string
    point_ids: string
    at: string
  }>(db, 'SELECT * FROM clip_views WHERE course_id = ? ORDER BY at DESC LIMIT ?', courseId, opts.limit ?? 500)
  if (views.length === 0) return []
  const oldest = views[views.length - 1].at
  const attempts = all<{ point_id: string; at: string; correct: number }>(
    db,
    'SELECT point_id, at, correct FROM attempts WHERE course_id = ? AND at >= ? ORDER BY at',
    courseId,
    oldest,
  )
  const resolve = opts.resolve ?? pointResolver(db, courseId)
  const filter = opts.pointIds ? new Set(opts.pointIds.map(resolve)) : null
  const out: ClipViewEffect[] = []
  for (const v of views) {
    const pids = [...new Set(fromJson<string[]>(v.point_ids, []).filter((p) => typeof p === 'string').map(resolve))]
    if (filter && !pids.some((p) => filter.has(p))) continue
    const set = new Set(pids)
    const t0 = new Date(v.at).getTime()
    let correct = 0
    let wrong = 0
    for (const a of attempts) {
      const t = new Date(a.at).getTime()
      if (t < t0 || t > t0 + windowMs || !set.has(resolve(a.point_id))) continue
      if (a.correct) correct++
      else wrong++
    }
    out.push({
      viewId: v.id,
      clipId: v.clip_id,
      lessonId: v.lesson_id,
      segmentKey: v.segment_key,
      bvid: v.bvid,
      page: v.page,
      upMid: v.up_mid === null ? null : Number(v.up_mid),
      upName: v.up_name,
      label: v.label,
      pointIds: pids,
      at: v.at,
      correct,
      wrong,
    })
  }
  return out
}

/** UP 主效果分（-1..1），给排序用：看完复测做对多的加分，看完还错的减分（只算这门课） */
export function upEffectsForCourse(db: Db, courseId: string, opts: { resolve?: (pointId: string) => string } = {}): Map<number, number> {
  return video.upEffectScores(
    clipViewEffects(db, courseId, opts)
      .filter((e) => e.upMid !== null && e.correct + e.wrong > 0)
      .map((e) => ({ mid: e.upMid as number, correct: e.correct, wrong: e.wrong })),
  )
}

export interface ClipMemory {
  /** clip_view:<观看 id> */
  id: string
  /** 看的是哪个片段（片段可能已经被重新搜索替换掉，GET /api/clips/:id 会 404） */
  clipId: string
  bvid: string
  page: number
  text: string
  at: string
  lessonId: string
  segmentKey: string
  pointIds: string[]
  upName: string
  correct: number
  wrong: number
}

/**
 * 看片段的效果，写成记忆的一句话（课堂开课取记忆时用，只读）：
 * 「看了 X 讲的『…』后，复测做对 2 次、做错 1 次」；还没复测的写「之后还没有复测」。
 */
export function clipMemories(
  db: Db,
  courseId: string,
  opts: { pointIds?: readonly string[]; limit?: number; resolve?: (pointId: string) => string } = {},
): ClipMemory[] {
  const limit = opts.limit ?? 5
  return clipViewEffects(db, courseId, { pointIds: opts.pointIds, ...(opts.resolve ? { resolve: opts.resolve } : {}) })
    .slice(0, limit)
    .map((e) => {
      const who = e.upName || '这位 UP 主'
      const what = e.label ? `『${e.label.length > 24 ? `${e.label.slice(0, 24)}…` : e.label}』` : '片段'
      const result =
        e.correct + e.wrong === 0 ? '之后还没有复测' : e.wrong === 0 ? `复测做对 ${e.correct} 次` : e.correct === 0 ? `复测仍然做错 ${e.wrong} 次` : `复测做对 ${e.correct} 次、做错 ${e.wrong} 次`
      return {
        id: `clip_view:${e.viewId}`,
        clipId: e.clipId,
        bvid: e.bvid,
        page: e.page,
        text: e.correct + e.wrong === 0 ? `看过 ${who} 讲的${what}，${result}` : `看了 ${who} 讲的${what}后，${result}`,
        at: e.at,
        lessonId: e.lessonId,
        segmentKey: e.segmentKey,
        pointIds: e.pointIds,
        upName: e.upName,
        correct: e.correct,
        wrong: e.wrong,
      }
    })
}

/* ============================== 课程包（公开层） ============================== */

/** 课程包里的片段位置：不含隐藏、观看、字幕摘录 */
export interface PackClip {
  lessonId: string
  segmentKey: string
  segmentTitle: string
  rank: number
  bvid: string
  page: number
  cid: number | null
  startSec: number | null
  endSec: number | null
  precision: ClipPrecision
  title: string
  upName: string
  upMid: number | null
  partTitle: string | null
  pageCount: number
  durationSec: number | null
  hits: string[]
  reason: string
}

export function exportPackClips(db: Db, courseId: string): PackClip[] {
  const rows = all<ClipRow>(db, `${SELECT_CLIPS} WHERE c.course_id = ? AND c.hidden = 0 ORDER BY c.lesson_id, c.segment_key, c.rank`, courseId)
  return rows
    .map(toClip)
    .filter((c): c is Clip => c !== null)
    .map((c) => ({
      lessonId: c.lessonId,
      segmentKey: c.segmentKey,
      segmentTitle: c.segmentTitle,
      rank: c.rank,
      bvid: c.bvid,
      page: c.page,
      cid: c.cid,
      startSec: c.startSec,
      endSec: c.endSec,
      precision: c.precision,
      title: c.title,
      upName: c.upName,
      upMid: c.upMid,
      partTitle: c.partTitle,
      pageCount: c.pageCount,
      durationSec: c.durationSec,
      hits: c.hits,
      reason: c.reason,
    }))
}

const PRECISIONS = new Set(['subtitle', 'chapter', 'page'])
const s200 = (x: unknown, max = 200) => (typeof x === 'string' ? x.slice(0, max) : '')
const intOrNull = (x: unknown, max: number) => (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max ? x : null)

/**
 * 导入课程包里的片段（逐条校验，不合格的跳过）；返回导入条数。导入前清掉这门课已有的课程包片段。
 * 包里不带片段的考点：pointIdsOf 按包里的分段计划（没有计划的整节课一段 lesson 用课程表里这节课的考点）回填，
 * 和搜来的片段一样记 data.pointIds；不然观看记录的 point_ids 是空的，「看了 X 后复测做对」永远算不出来。
 */
export function importPackClips(
  db: Db,
  courseId: string,
  items: readonly unknown[],
  at: string,
  pointIdsOf: (lessonId: string, segmentKey: string) => readonly string[] = () => [],
): number {
  let n = 0
  tx(db, () => {
    run(db, `DELETE FROM clips WHERE course_id = ? AND origin = 'pack'`, courseId)
    for (const raw of items.slice(0, 2000)) {
      const x = raw as Partial<PackClip>
      if (!video.isBvid(x?.bvid)) continue
      const page = intOrNull(x.page, 9999)
      const lessonId = s200(x.lessonId, 128)
      const segmentKey = s200(x.segmentKey, 64)
      if (!page || !lessonId || !segmentKey) continue
      const precision = PRECISIONS.has(x.precision as string) ? (x.precision as ClipPrecision) : 'page'
      const startSec = intOrNull(x.startSec, 86400)
      const endSec = intOrNull(x.endSec, 86400)
      insertClip(
        db,
        courseId,
        lessonId,
        {
          segmentKey,
          segmentTitle: s200(x.segmentTitle),
          rank: intOrNull(x.rank, 100) ?? 1,
          bvid: x.bvid,
          page,
          cid: intOrNull(x.cid, Number.MAX_SAFE_INTEGER),
          startSec: precision === 'page' ? null : startSec,
          endSec: precision === 'page' ? null : endSec,
          precision: precision !== 'page' && startSec === null ? 'page' : precision,
          data: {
            ...EMPTY_DATA,
            title: s200(x.title, 300),
            upName: s200(x.upName, 100),
            upMid: intOrNull(x.upMid, Number.MAX_SAFE_INTEGER),
            partTitle: s200(x.partTitle) || null,
            pageCount: intOrNull(x.pageCount, 9999) ?? 1,
            durationSec: intOrNull(x.durationSec, 86400 * 2),
            hits: Array.isArray(x.hits) ? x.hits.filter((h): h is string => typeof h === 'string').slice(0, 10).map((h) => h.slice(0, 40)) : [],
            reason: s200(x.reason, 200),
            pointIds: [...pointIdsOf(lessonId, segmentKey)].slice(0, 50),
          },
        },
        'pack',
        at,
      )
      n++
    }
  })
  return n
}

/** 学生在某节课隐藏过的（段 + 视频），重新搜索时不再选 */
export function hiddenVideoKeys(db: Db, courseId: string, lessonId: string): Set<string> {
  const rows = all<{ segment_key: string; bvid: string }>(
    db,
    'SELECT segment_key, bvid FROM clips WHERE course_id = ? AND lesson_id = ? AND hidden = 1',
    courseId,
    lessonId,
  )
  return new Set(rows.map((r) => `${r.segment_key}|${r.bvid}`))
}
