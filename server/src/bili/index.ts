/**
 * B 站片段模块的对外入口（整合、路由用）。
 *   queueClipSearch(ctx, { courseId, lessonId, force? })   后台给一节课找片段
 *   lessonClipsView(ctx, courseId, lessonId)                 GET 片段列表的数据
 *   topClipForLesson(ctx, courseId, lessonId, prefer?)      一节课的首选片段（开场回顾的「回看片段」）
 *   clipViewEffects / clipMemories / upEffectsForCourse      片段效果（现算）
 *   exportPackClips / importPackClips                       课程包公开层
 *   loginConfigured / setLoginCookie / clearLoginCookie     B 站登录 cookie
 */
import { video } from '@exam/core'
import type { AppContext } from '../context.ts'
import { getCourse } from '../repo.ts'
import { isSearching, lessonTarget } from './search.ts'
import { type Clip, getSearch, listLessonClips, upEffectsForCourse } from './store.ts'

export { BiliClient, BiliError } from './client.ts'
export type { BiliClientOptions, BiliPlayerInfo, BiliSearchItem, BiliSubtitleRef, BiliVideo } from './client.ts'
export { Limiter, sharedLimiter } from './limiter.ts'
export { clearLoginCookie, loginConfigured, parseLoginCookie, setLoginCookie } from './cookie.ts'
export {
  ClipSearchError,
  DEFAULT_TUNING,
  biliClientFor,
  clipSearchesIdle,
  findLesson,
  isSearching,
  lessonTarget,
  loadPlanSegments,
  queueClipSearch,
  searchLessonClips,
  setBiliClient,
} from './search.ts'
export type { LessonTarget, PlanSegment, QueueResult, SearchStats, SearchTuning } from './search.ts'
export {
  clipMemories,
  clipViewEffects,
  exportPackClips,
  getClip,
  importPackClips,
  listLessonClips,
  pointResolver,
  recordView,
  setClipHidden,
  upEffectsForCourse,
} from './store.ts'
export type { Clip, ClipData, ClipMemory, ClipViewEffect, PackClip } from './store.ts'

export type LessonClipsStatus = 'none' | 'running' | 'done' | 'failed' | 'stale'

export interface LessonClipsView {
  /** none：还没找过；running：正在找；done：找完了；failed：失败（error 里是原因）；stale：分段计划变了，片段是按旧计划找的 */
  status: LessonClipsStatus
  error: string | null
  updatedAt: string | null
  /** 段 key → 片段（没隐藏的，排序见 orderSegmentClips）；计划里的每一段都有一项，没找到是空数组 */
  segments: Record<string, Clip[]>
  /** 兜底：在 B 站搜这节课 */
  searchUrl: string
  /** 兜底：在 B 站搜每一段 */
  searchUrls: Record<string, string>
}

/** GET /api/courses/:id/clips?lessonId= 的数据；课程不存在返回 null（这节课不存在时也返回，状态 none） */
export function lessonClipsView(ctx: Pick<AppContext, 'db'>, courseId: string, lessonId: string): LessonClipsView | null {
  const course = getCourse(ctx.db, courseId)
  if (!course) return null
  const target = lessonTarget(ctx.db, courseId, lessonId)
  const row = getSearch(ctx.db, courseId, lessonId)
  let status: LessonClipsStatus = row?.status ?? 'none'
  let error = row?.error ?? null
  if (status === 'running' && !isSearching(ctx.db, courseId, lessonId)) {
    status = 'failed'
    error = '上次没找完（服务重启过），可以重新找'
  } else if (status === 'done' && target && row?.planHash && row.planHash !== target.planHash) {
    status = 'stale'
  }
  const segments: Record<string, Clip[]> = {}
  const searchUrls: Record<string, string> = {}
  for (const s of target?.segments ?? []) {
    segments[s.key] = []
    searchUrls[s.key] = video.searchUrl(`${course.name} ${s.title}`)
  }
  for (const c of listLessonClips(ctx.db, courseId, lessonId)) (segments[c.segmentKey] ??= []).push(c)
  const effects = upEffectsForCourse(ctx.db, courseId)
  for (const k of Object.keys(segments)) segments[k] = orderSegmentClips(segments[k], effects)
  return {
    status,
    error,
    updatedAt: row?.updatedAt ?? null,
    segments,
    searchUrl: video.searchUrl(`${course.name} ${target?.lesson.title ?? ''}`),
    searchUrls,
  }
}

/**
 * 一段里的片段怎么排（读列表时现排，库里的 rank 不变）：
 * 1. 这门课里看过这位 UP 主的片段、复测还是错多对少（效果分 < 0）的放到最后（「看完还错的换一位」）；
 * 2. 课程包来的在前；
 * 3. 搜来的按找片段时的综合分排，其中 UP 主效果一项换成现在的效果分（找完之后又看了、又做了题，顺序会跟着变）；
 * 4. 分数相同按 rank。
 * 有效果分的片段带上 upEffect。
 */
export function orderSegmentClips(clips: readonly Clip[], effects: ReadonlyMap<number, number>): Clip[] {
  const w = video.DEFAULT_RANK_WEIGHTS.upEffect
  const keyed = clips.map((c, i) => {
    const eff = c.upMid !== null ? effects.get(c.upMid) : undefined
    const clip: Clip = eff !== undefined ? { ...c, upEffect: eff } : c
    const score = (c.rankScore ?? 0) + w * ((eff ?? 0) - (c.upEffectAtRank ?? 0))
    return { clip, bad: eff !== undefined && eff < 0 ? 1 : 0, pack: c.origin === 'pack' ? 0 : 1, score, rank: c.rank, i }
  })
  keyed.sort((a, b) => a.bad - b.bad || a.pack - b.pack || b.score - a.score || a.rank - b.rank || a.i - b.i)
  return keyed.map((k) => k.clip)
}

/**
 * 一节课的首选片段（开场回顾里有问题的旧课旁边「回看片段」）：按分段计划的顺序，
 * 先找片段考点和 prefer 有交集的段，没有就取第一个有片段的段；每段取排第一的。没有片段返回 null。
 */
export function topClipForLesson(ctx: Pick<AppContext, 'db'>, courseId: string, lessonId: string, prefer: readonly string[] = []): Clip | null {
  const view = lessonClipsView(ctx, courseId, lessonId)
  if (!view) return null
  const lists = Object.values(view.segments).filter((l) => l.length > 0)
  if (lists.length === 0) return null
  const want = new Set(prefer)
  const hit = want.size ? lists.find((l) => l.some((c) => c.pointIds.some((p) => want.has(p)))) : undefined
  if (hit) return hit.find((c) => c.pointIds.some((p) => want.has(p))) ?? hit[0]
  return lists[0][0]
}
