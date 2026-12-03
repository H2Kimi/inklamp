/**
 * 公共课包的接口和小工具。形状见 server/README.md「公共课包」。
 * 课程上的标记在 course.pack.publicCourse（{ id, version, name, note, tierSeqs }）。
 * 接口放在这里，没进 web/src/api/（同示例课的做法）。
 */
import { request } from '../../api/client'
import type { Base, Course } from '../../api/types'

export interface PublicCourseInfo {
  id: string
  version: number
  name: string
  intro: string
  /** 「知识点和分层按常见考法估计，以你们的教材和老师为准」 */
  note: string
  chapters: number
  chapterTitles: string[]
  points: number
  questions: number
  lessons: number
  bytes: number
  /** 已经导入的那门课；没有为 null */
  courseId: string | null
}

export interface PublicImported {
  course: Course
  /** false：以前就导入过，直接返回那一门 */
  created: boolean
  counts?: { chapters: number; points: number; questions: number; lessons: number; plans: number }
}

export interface PublicMark {
  id: string
  version: number
  name: string
  note: string
}

/** 课程上的公共课标记；不是公共课为 null */
export function publicMark(course: Pick<Course, 'pack'> | undefined): PublicMark | null {
  const m = (course?.pack as { publicCourse?: Partial<PublicMark> } | undefined)?.publicCourse
  return m && typeof m.id === 'string' && typeof m.name === 'string'
    ? { id: m.id, version: m.version ?? 1, name: m.name, note: typeof m.note === 'string' ? m.note : '' }
    : null
}

export const listPublicCourses = (signal?: AbortSignal) => request<{ courses: PublicCourseInfo[] }>('/api/public-courses', { signal })

export const importPublicCourse = (id: string, body: { name?: string; examAt?: string; base: Base }) =>
  request<PublicImported>(`/api/public-courses/${encodeURIComponent(id)}/import`, { method: 'POST', body })

/** 「7 章 · 17 节课 · 38 个知识点 · 114 道题」 */
export function statsText(c: Pick<PublicCourseInfo, 'chapters' | 'lessons' | 'points' | 'questions'>): string {
  return [`${c.chapters} 章`, c.lessons ? `${c.lessons} 节课` : '', `${c.points} 个知识点`, `${c.questions} 道题`].filter(Boolean).join(' · ')
}
