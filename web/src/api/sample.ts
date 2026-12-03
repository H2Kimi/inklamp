/**
 * 示例课的接口和小工具。形状见 server/README.md「示例课」。（原来在 components/sample/sample.ts）
 * - 课程上的示例标记在 course.pack.sample（{ id, version, lessonId }），lessonId 是录了课堂回放的第 1 课；
 * - 回放的形状同课堂会话全貌（LessonSessionPayload），多 replay: true，用上课的对话组件画。
 */
import { request } from './client'
import type { LessonSessionPayload } from './lesson'
import type { Course } from './types'

export interface SampleMark {
  id: string
  version: number
  /** 录了课堂回放的那节课 */
  lessonId: string
}

export interface SampleStatus {
  /** 这个版本带了示例课 */
  available: boolean
  /** 已经导入的示例课；没有为 null */
  courseId: string | null
  lessonId: string | null
}

export interface SampleImported {
  course: Course
  lessonId: string
  /** false：以前就导入过，直接返回那一门 */
  created: boolean
}

export type SampleReplayPayload = LessonSessionPayload & { replay: true }

/** 课程上的示例标记；不是示例课为 null */
export function sampleMark(course: Pick<Course, 'pack'> | undefined): SampleMark | null {
  const s = (course?.pack as { sample?: Partial<SampleMark> } | undefined)?.sample
  return s && typeof s.lessonId === 'string' && typeof s.id === 'string' ? (s as SampleMark) : null
}

export const isSampleCourse = (course: Pick<Course, 'pack'> | undefined): boolean => sampleMark(course) !== null

/** 要不要另外标「示例」：示例课，并且课程名里还没写（兼容旧包和自己改过的课程名） */
export const showSampleMark = (course: Pick<Course, 'pack' | 'name'>): boolean => isSampleCourse(course) && !course.name.includes('示例')

/** 这门课录了课堂回放的那节课（不是示例课为 null） */
export const replayLessonId = (course: Pick<Course, 'pack'> | undefined): string | null => sampleMark(course)?.lessonId ?? null

export const getSampleStatus = (signal?: AbortSignal) => request<SampleStatus>('/api/sample', { signal })

/** 导入示例课（已经有了就返回它） */
export const importSampleCourse = () => request<SampleImported>('/api/sample', { method: 'POST', body: {} })

/** 示例课堂回放（只读，不花钱） */
export const getSampleReplay = (courseId: string, signal?: AbortSignal) =>
  request<SampleReplayPayload>(`/api/courses/${encodeURIComponent(courseId)}/sample/replay`, { signal })
