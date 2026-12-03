// sheets 模块（M2-G）：自测单与一页纸的提示词、校验、典型题挑选、删减优先级、开卷索引、自评规则（都是纯函数）。
// 不从 core 的 index.ts 汇总导出：server 用 '@exam/core/sheets/index.ts' 直接引。
export * from './types.ts'
export { TIER_TEXT, MATERIAL_OPEN, MATERIAL_CLOSE, DEFAULT_LIMITS, buildSheetUser, pointLine, refToId, type MaterialLimits } from './prompt.ts'
export { cleanLine, cleanLines, visibleLength } from './text.ts'
export {
  SELF_TEST_LIMITS,
  SELF_TEST_STEP,
  SELF_TEST_SYSTEM,
  SELF_TEST_VERSION,
  buildSelfTestUser,
  isSheetTier,
  makeSelfTestValidator,
  sheetTargets,
} from './selftest.ts'
export {
  ONE_PAGE_KINDS,
  ONE_PAGE_LIMITS,
  ONE_PAGE_STEP,
  ONE_PAGE_SYSTEM,
  ONE_PAGE_VERSION,
  buildOnePageUser,
  dropRanks,
  itemPriority,
  layoutOrder,
  makeOnePageValidator,
  onePageTarget,
  sortItemsInPoint,
  type RankPoint,
} from './onepage.ts'
export { LONG_STEM, exampleSeed, pickExample, shortAnswer, type ExampleCandidate } from './example.ts'
export { EXAM_FORM_TEXT, isExamForm, parseExamForm } from './form.ts'
export { openBookIndex, shortSourceName, type IndexEntry, type IndexOptions, type IndexPage, type IndexPoint, type IndexRef } from './book-index.ts'
export { SHEET_QID_PREFIX, isSelfMark, isSheetQuestionId, markAttempt, markSeconds, remarkAction, sheetQuestionId, type StoredMark } from './marks.ts'
