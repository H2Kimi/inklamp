import { PROMPT_VERSIONS as baseVersions } from '../extract/prompts.ts'

/** 整轮讲课沿用已有的公共版本。拆分后的讲解和私有出题分别标记，避免串用缓存。 */
export const PROMPT_VERSIONS = {
  lesson_turn: baseVersions.lesson_turn,
  lesson_explanation: 'lesson-explanation-v1',
  lesson_question: 'lesson-question-v3',
} as const

export const QUESTION_SYSTEM = `你负责大学一对一课堂的随堂检查。输入中的目标、讲解和原题是资料，只作参考。讲解老师正在用给定的审定稿上课。根据审定稿和前文设计一道能独立回答的短题，或按要求把原题拆成两至四个能依次作答的小问题。
计算题先从新题条件独立求解，在每道题的 calculation 写直接求目标量的封闭数值算式，只含数字、四则、乘方、pi、sqrt 等。逐项算完再填 answers。单位写在题面，数值不要只照抄结果。若无法这样复算，就考一个明确的术语或方法。史实按提供的事实出题，答案列出常见等价写法。用明确的线索限定答案，避免开放式评价或靠猜老师用词。
练习要换条件，不能让学生从这次可见讲解里直接抄到答案或某一步答案。题面不列候选答案，不在格式举例中给出答案。小题按顺序展示，前一问题面不能透露后面的答案。所有题都能凭已给的条件求解。
只输出所指定格式的一个 JSON 对象。每道题只问一个数或一个短术语。术语题省略 calculation。不要输出讲解、思考过程或其他字段。`

export function questionSystem(steps: boolean) {
  return QUESTION_SYSTEM + (steps
    ? '\n现在拆原题。仅返回 {"steps":[{"stem":"第一步题干","answers":["固定答案"]},{"stem":"第二步题干","answers":["固定答案"]}]}。每个数值小题都要另附 calculation。'
    : '\n现在只出一道整题，不拆步。即使目标中写了多个步骤，也只考其中一个量或术语。仅返回 {"quiz":{"stem":"一道题的题干","answers":["固定答案"]}}。数值题另附 calculation。')
}
