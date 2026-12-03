import type { AnswerSpec } from '../../api/types'

/** 课堂会话的新增展示字段。旧记录仍能使用原有的 status 与题卡。 */
declare module '../../api/lesson' {
  interface LessonGate {
    inputKind?: AnswerSpec['type']
    phase?: 'teaching' | 'waiting' | 'remedy' | 'passed' | 'deferred'
    stem?: string
    retry?: boolean
    wrong?: number
    streak?: number
    required?: number
    stubborn?: boolean
    step?: { index: number; total: number }
  }
  interface LessonProgress { unpassed?: { key: string; title: string }[] }
  interface LessonTurn { voidedCheckId?: string }
  interface LessonCheckResult { voided?: boolean }
  interface LessonCheckCard {
    step?: { index: number; total: number }
    inputKind?: AnswerSpec['type']
  }
}
