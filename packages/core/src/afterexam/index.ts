// afterexam 模块对外导出：考后回忆（标记、命中率、提示时机）、补充文字对考点、转补考加权、课程包公开层
export {
  DEFAULT_EXAM_MINUTES,
  MARK_TEXT,
  RECALL_MARKS,
  RECALL_WINDOW_DAYS,
  examMonth,
  hitRate,
  hitRateText,
  predictedOf,
  recallDue,
  recallTitle,
  termLabel,
} from './recall.ts'
export type { HitRate, RecallKind, RecallMark, RecallPointMark, TierHit } from './recall.ts'
export {
  RECALL_ITEMS_MAX,
  RECALL_MATCH_STEP,
  RECALL_MATCH_SYSTEM,
  RECALL_MATCH_VERSION,
  RECALL_NOTES_MAX,
  buildMatchUser,
  makeMatchValidator,
  recallMatchRequest,
} from './match.ts'
export type { MatchItem, MatchPoint } from './match.ts'
export {
  BOOST_MAX,
  BOOST_MIN,
  MAKEUP_ASSUMED_DAYS,
  MAKEUP_BOOST,
  PACK_RECALL_CAP,
  PACK_RECALL_STEP,
  addDaysKey,
  assumedMakeupDate,
  clampBoost,
  recallBoost,
} from './makeup.ts'
export { RECALL_PACK_FILE, RECALL_PACK_MAX, toPackRecall } from './pack.ts'
export type { PackRecall } from './pack.ts'
