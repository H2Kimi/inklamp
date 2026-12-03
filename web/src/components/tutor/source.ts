/** 错题的出处（错题本列表、详情、助教栏共用）：课堂题写「第 n 课 · 课堂题」，其余同 learn/labels 的 mistakeSrc */
import { type MistakeItem, mistakeLesson } from '../../api'
import { mistakeSrc } from '../learn/labels'

export function mistakeSource(m: MistakeItem, familyLabel?: (f: string) => string | undefined): string {
  const l = mistakeLesson(m)
  if (l) return l.lessonNo ? `第 ${l.lessonNo} 课 · 课堂题` : '课堂题'
  return mistakeSrc(m, familyLabel)
}
