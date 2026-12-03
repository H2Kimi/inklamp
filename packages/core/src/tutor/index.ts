// tutor 模块：课程表、分段计划、记忆选择、开场回顾、每轮提示词、META 切分与解析、下课写回、错题本助教（都是纯函数）
export * from './types.ts'
export {
  BASE_TEXT,
  SYLLABUS_STEP,
  SYLLABUS_SYSTEM,
  SYLLABUS_VERSION,
  buildSyllabusUser,
  carryOverIds,
  finalizeSyllabus,
  lessonRange,
  makeSyllabusValidator,
  pointsHash,
  prereqDepths,
  sanitizeMaterial,
  syllabusLessons,
  type DraftLesson,
  type SyllabusDraft,
  type SyllabusPrompt,
} from './syllabus.ts'
export { PLAN_STEP, PLAN_SYSTEM, PLAN_VERSION, assignFamilies, buildPlanUser, makePlanValidator, toLessonPlan, type PlanInput, type PlanPrompt } from './plan.ts'
export { keywordHits, memoryKindLabel, memoryLine, scoreMemory, selectMemories, type MemoryContext, type SelectOptions } from './memory.ts'
export { buildRecap, recapLine, type Recap, type RecapInput } from './recap.ts'
export {
  LESSON_SYSTEM,
  TEACHER_MODEL,
  TURN_STEP,
  TURN_VERSION,
  buildLessonContext,
  byMaterials,
  buildTurnMessages,
  historyMetaLine,
  renderAction,
  trimHistory,
  type ActionInput,
  type LessonContextInput,
  type TrimOptions,
} from './prompt.ts'
export { clipMath, mathBalanced, repairMath, wrapBareMath } from './mathtext.ts'
export { META_MARK, MetaSplitter, parseLessonMeta, parseMeta, splitMeta, type ParseMetaOptions, type ParsedMeta, type SplitResult } from './meta.ts'
export { FINISH_STEP, FINISH_SYSTEM, FINISH_VERSION, buildFinishUser, finishFromProgress, makeFinishValidator, type FinishInput, type FinishOutput } from './finish.ts'
export {
  MODEL_ANSWER_NOTE,
  TUTOR_QUICK_TEXT,
  TUTOR_STEP,
  TUTOR_SYSTEM,
  TUTOR_VERSION,
  buildTutorContext,
  renderTutorMessage,
  type TutorContextInput,
  type TutorMode,
  type TutorQuestionInput,
  type TutorQuick,
} from './assistant.ts'
export * from './audit.ts'
export * from './script.ts'
