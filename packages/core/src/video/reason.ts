/**
 * 推荐理由模板（没有字幕或没有模型时用）。一句话，说清楚凭什么对应这一段，不加客套。
 */
import type { ClipPrecision } from './rank.ts'

/** 秒 → m:ss 或 h:mm:ss */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** 时长 → 「5 分半」「12 分钟」「1 小时 20 分」 */
export function formatSpan(sec: number): string {
  const m = Math.round(sec / 30) / 2
  if (m < 1) return `${Math.max(1, Math.round(sec))} 秒`
  if (m < 60) return Number.isInteger(m) ? `${m} 分钟` : `${Math.floor(m)} 分半`
  const h = Math.floor(m / 60)
  const rest = Math.round(m - h * 60)
  return rest ? `${h} 小时 ${rest} 分` : `${h} 小时`
}

export interface ReasonInput {
  precision: ClipPrecision
  videoTitle: string
  /** 分 P 标题（多 P 视频） */
  partTitle?: string | null
  pageCount: number
  series: boolean
  seasonTitle?: string | null
  chapterTitle?: string | null
  startSec?: number | null
  endSec?: number | null
  hits: readonly string[]
  /** 字幕里命中的次数 */
  hitCount?: number
  /** 看过这位 UP 主的片段后复测的效果（> 0 好，< 0 差） */
  upEffect?: number
}

const quote = (s: string, max = 28) => `『${s.length > max ? `${s.slice(0, max)}…` : s}』`
const words = (hs: readonly string[], n = 3) => hs.slice(0, n).map((h) => `「${h}」`).join('')

export function templateReason(r: ReasonInput): string {
  const parts: string[] = []
  const range = r.startSec != null && r.endSec != null ? `${formatClock(r.startSec)}–${formatClock(r.endSec)}` : ''
  if (r.precision === 'subtitle') {
    parts.push(`字幕里 ${range} 集中讲到${words(r.hits) || '这一段的内容'}${r.hitCount ? `（提到 ${r.hitCount} 次）` : ''}`)
  } else if (r.precision === 'chapter' && r.chapterTitle) {
    parts.push(`UP 主设的章节${quote(r.chapterTitle)}${range ? `（${range}）` : ''}对应这一段`)
  } else if (r.pageCount > 1 && r.partTitle) {
    parts.push(`分 P 标题${quote(r.partTitle)}对应这一段`)
  } else {
    parts.push(`视频标题${quote(r.videoTitle)}对应这一段`)
  }
  if (r.precision !== 'subtitle' && r.hits.length) parts.push(`命中${words(r.hits)}`)
  if (r.series) parts.push(r.pageCount > 1 ? `同一位老师的整套课，共 ${r.pageCount} 集` : r.seasonTitle ? `出自合集${quote(r.seasonTitle, 20)}` : '同一位老师的整套课')
  if (r.upEffect !== undefined && r.upEffect > 0.2) parts.push('之前看这位老师的片段后复测做对过')
  if (r.upEffect !== undefined && r.upEffect < -0.2) parts.push('之前看这位老师的片段后复测仍然出错，可以换一个')
  return parts.join('；')
}
