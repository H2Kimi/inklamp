// photo-grade 模块（M2-L 拍照作答判分）：配要点、判分的提示词和校验，程序答案列要点，整理判分结果（证据、程序核对），报价估算。
// 全是纯函数。不从 core 的 index.ts 汇总导出：server 用 '@exam/core/photo-grade/index.ts' 直接引。
export type { PhotoGradeOutput, PhotoGradeResult, PhotoRubric, ProgramCheck, RubricAward, RubricFrom, RubricItem } from './types.ts'
export {
  PHOTO_GRADE_STEP, PHOTO_GRADE_SYSTEM, PHOTO_GRADE_VERSION, PHOTO_RUBRIC_STEP, PHOTO_RUBRIC_SYSTEM, PHOTO_RUBRIC_VERSION, STUDENT_TEXT_MAX,
  buildPhotoGradeUser, buildRubricUser, cleanBlock, cleanStudentText, joinTranscripts, makePhotoGradeValidator, makeRubricValidator, responseText,
  type GradePromptInput, type RubricOutput, type RubricPromptInput,
} from './prompt.ts'
export { FINAL_SHARE, MAX_STEP_ITEMS, groupSteps, programRubric, splitScore } from './rubric.ts'
export { bareFinal, checkFinal, instructionLike, settlePhotoGrade, tidyMath, tidyResult, type SettleInput } from './settle.ts'
export { TOKENS_PER_PHOTO, gradeTokens, rubricTokens, type TokenEstimate } from './quote.ts'
