// extract 模块的对外导出
export {
  extractPaper,
  validateExtract,
  buildPaper,
  resolveScores,
  gradingFor,
  type ExtractOptions,
  type RawExtract,
  type RawSection,
  type RawQuestion,
  type ThinkingOpt,
} from './paper.ts'
export {
  mergePoints,
  makeMergeValidator,
  applyMergeResult,
  consensusMerge,
  buildMergeUser,
  type MergeOptions,
  type MergeResult,
  type RawMerge,
  type GranularityOptions,
  type GranularityReport,
  type MergeCall,
} from './merge.ts'
export {
  checkGranularity,
  estimatePointRange,
  largeQuestionIds,
  LONG_RESPONSES,
  DEFAULT_SHARE_LIMIT,
  type GranularityCheck,
  type GranularityCheckOptions,
  type GranularityIssue,
  type GranularityQuestion,
  type PointRange,
} from './granularity.ts'
export { applySplit, buildSplitUser, makeSplitValidator, type SplitGroup } from './split.ts'
export { computeStats, tierFor, applyOverrides, DEFAULT_TIER_RULES, type TierRules } from './stats.ts'
export {
  normalizeStem,
  questionIdFor,
  pointIdFor,
  normalizePointName,
  stripOptionLabel,
  stripSectionNo,
  normalizeYear,
  clipMiddle,
} from './normalize.ts'
export { PROMPT_VERSIONS } from './prompts.ts'
export { classifySource, sourceRoleFromName, sourceRoleFromContent, sourceRoleSchema } from './classify.ts'
export {
  extractExercises, extractMaterialPoints, MATERIAL_MERGE_BATCH, materialTier, mergeMaterialPoints, mergeMaterialRefs, outlineLevel, outlineSignal,
  weightMaterialPoints,
  type MaterialCandidate, type MaterialGroup,
} from './materials.ts'
