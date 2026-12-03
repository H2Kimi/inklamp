// mock 模块（M2-E 模拟冲刺）对外导出：卷子结构、组卷、判分、程序核对 AI 出的计算题、计时、成绩单。全是纯函数
export type {
  AssembleCandidate, AssembleInput, AssemblePoint, AssembleResult, AssembledItem, Blueprint, BlueprintSection, CandidateSource,
  ClockPause, ExamClock, GradeBy, ItemGrade, ItemKey, ItemKind, MatchKey, MockAnswer, MockLength, MockReport, ReportItem, RubricAward, RubricItem,
} from './types.ts'
export {
  DEFAULT_MINUTES, DEFAULT_TOTAL, LENGTH_LABEL, blueprintFor, compatible, defaultSections, kindOf, minutesFor, questionCount, scaleSections, sectionsOfPaper,
} from './blueprint.ts'
export { TIER_WEIGHT, assembleMock, blankFamily, needOf, sizeFit } from './assemble.ts'
export {
  CORRECT_RATIO, answerText, answered, blankMatrix, cellsText, evidenceFound, gradeItem, isCorrect, isSetExpr, matchBlank, matchChoice, normalizeBlank,
  normalizeSetExpr, scaleRubric, settleRubric, studentScore, type BlankMatch,
} from './grade.ts'
export type { CheckKind, CheckResult, CheckSpec } from './check.ts'
export { CHECK_KINDS, claimMatches, isCheckSpec, runCheck, stemHasMatrices } from './check.ts'
export { AUTO_PAUSE_SEC, newClock, overdueSec, pauseClock, pauseStats, remainingAt, resumeClock, settleClock, startClock, stopClock, touchClock, usedAt } from './clock.ts'
export { PASS_RATIO, buildReport, scoreDelta } from './report.ts'
