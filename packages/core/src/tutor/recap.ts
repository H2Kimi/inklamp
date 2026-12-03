/**
 * 开场回顾（结构化，界面画成卡片，不让模型写列表）：这节课直接用到的前几课，每课一行，带状态。
 * 「有问题」的原因由调用方从数据里算好传进来（易错点记忆、相关考点的错题），这里只负责拼。
 */
import type { LessonStatus, RecapItem, SyllabusLesson } from './types.ts'

export interface RecapInput {
  lesson: SyllabusLesson
  lessons: SyllabusLesson[]
  status: (lessonId: string) => LessonStatus
  /** 这节前置课有问题时的一句原因；没问题返回 undefined */
  problem: (lessonId: string) => string | undefined
}

export interface Recap {
  /** 只列直接前置课，按课号排 */
  items: RecapItem[]
  goal: string
}

export function buildRecap(input: RecapInput): Recap {
  const byId = new Map(input.lessons.map((l) => [l.id, l]))
  const items: RecapItem[] = input.lesson.prereqs
    .map((id) => byId.get(id))
    .filter((l): l is SyllabusLesson => !!l && l.no < input.lesson.no)
    .sort((a, b) => a.no - b.no)
    .map((l) => {
      const st = input.status(l.id)
      const base = { lessonId: l.id, no: l.no, title: l.title }
      if (st === 'skip') return { ...base, state: 'skip' as const, note: '跳过了' }
      if (st !== 'done') return { ...base, state: 'todo' as const, note: st === 'doing' ? '没上完' : '还没上' }
      const p = input.problem(l.id)
      return p ? { ...base, state: 'problem' as const, note: p } : { ...base, state: 'ok' as const }
    })
  return { items, goal: input.lesson.goal }
}

/** 提示词里的一行摘要：「第 3 课「…」（会了）」 */
export function recapLine(r: Recap): string {
  if (!r.items.length) return '（没有前置课）'
  const st = (x: RecapItem) => (x.state === 'ok' ? '会了' : x.state === 'problem' ? `有问题：${x.note}` : x.note ?? '')
  return r.items.map((x) => `第 ${x.no} 课「${x.title}」（${st(x)}）`).join('；')
}
