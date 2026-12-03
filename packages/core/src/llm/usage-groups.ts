/** 设置页和用量接口共用的用途名称及显示顺序。 */
export const USAGE_GROUP_LABEL = {
  paper: '分析资料', lesson: '上课', tutor: '助教', mock: '模拟冲刺', sheet: '自测单', onepage: '一页纸',
  vision: '照片识别', solution: '看答案', recall: '考后回忆', public: '公共课', other: '其他',
} as const

export type UsageGroupKey = keyof typeof USAGE_GROUP_LABEL

const USE_OF: Record<string, UsageGroupKey> = {
  classify_source: 'paper',
  extract_paper: 'paper',
  extract_material: 'paper',
  extract_exercises: 'paper',
  merge_points: 'paper',
  merge_split: 'paper',
  merge_material: 'paper',
  syllabus: 'paper',
  lesson_plan: 'lesson',
  lesson_turn: 'lesson',
  lesson_finish: 'lesson',
  clip_rank: 'lesson',
  tutor_turn: 'tutor',
  photo_grade: 'vision',
  photo_rubric: 'vision',
  public_draft: 'public',
  public_cross: 'public',
  public_judge: 'public',
  public_facts: 'public',
  vision_page: 'vision',
  past_solution: 'solution',
  mock_question: 'mock',
  mock_key: 'mock',
  mock_grade: 'mock',
  self_test: 'sheet',
  one_page: 'onepage',
  recall_match: 'recall',
}

export function usageGroupOf(step: string): UsageGroupKey {
  const name = step.split(/[:#]/, 1)[0]
  return Object.hasOwn(USE_OF, name) ? USE_OF[name] : 'other'
}
