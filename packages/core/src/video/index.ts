// video 模块的对外导出：B 站片段的纯算法（分 P 匹配、章节定位、字幕窗口、排序、理由模板、链接白名单）
export {
  DEFAULT_STOP_PHRASES,
  bigrams,
  containment,
  courseAliases,
  dice,
  keywordIn,
  keywordMatch,
  lightNormalize,
  normalize,
  numeralConflict,
  prepareText,
  relevance,
  removePhrases,
  stripNumbering,
  stripTags,
  topicConflict,
  topicContext,
  uniqueKeywords,
} from './text.ts'
export type { PreparedText, Relevance, SegmentLike, TextMatchOptions, TopicContext } from './text.ts'
export { locateChapter, matchPages, meaningfulPart } from './match.ts'
export type { ChapterMatch, ChapterOptions, PageMatch, VideoPage, ViewPoint } from './match.ts'
export { parseSubtitleBody, segmentTerms, subtitleWindow } from './subtitle.ts'
export type { SubtitleLine, SubtitleWindow, Term, WindowOptions } from './subtitle.ts'
export { DEFAULT_RANK_WEIGHTS, durationFit, pickTop, popularityScore, rankCandidates, upEffectScores } from './rank.ts'
export type { ClipPrecision, PickOptions, RankBreakdown, RankCandidate, RankOptions, RankWeights, Ranked, UpEffectInput } from './rank.ts'
export { formatClock, formatSpan, templateReason } from './reason.ts'
export type { ReasonInput } from './reason.ts'
export { BVID_RE, isBvid, playerUrl, searchUrl, webUrl } from './url.ts'
export type { ClipLocation } from './url.ts'
export { CLIP_RANK_SYSTEM, buildClipRankUser, clipRankRequest, makeClipRankValidator } from './llm-rank.ts'
export type { ClipRankCandidate, ClipRankResult, ClipRankSegment } from './llm-rank.ts'
