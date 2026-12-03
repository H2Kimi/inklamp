/**
 * 一节课的 B 站片段：取片段；还没找过（none）或分段计划变了（stale）时排队去找（不花钱，B 站限速，后台跑）；
 * 正在找时每 3 秒刷新一次。
 */
import { useCallback, useEffect, useRef } from 'react'
import { useApi } from '../../api/hooks'
import { getLessonClips, type LessonClipsPayload, searchLessonClips } from '../../api/lesson'
import { notifyError } from '../../lib/notify'

const POLL_MS = 3000

export function useLessonClips(courseId: string, lessonId: string, enabled: boolean) {
  const q = useApi((s) => getLessonClips(courseId, lessonId, s), [courseId, lessonId], { enabled })
  const asked = useRef<string | null>(null)
  const { data, reload } = q

  // 没找过、计划变了：排队去找（不花钱，B 站限速，后台跑）
  useEffect(() => {
    if (!enabled || !data) return
    if (data.status !== 'none' && data.status !== 'stale') return
    const key = `${lessonId}:${data.status}:${Object.keys(data.segments).join(',')}`
    if (asked.current === key) return
    asked.current = key
    searchLessonClips(courseId, lessonId)
      .then(() => reload())
      .catch(() => {
        /* 列表里照样有搜索链接兜底 */
      })
  }, [enabled, data, courseId, lessonId, reload])

  // 正在找：轮询
  useEffect(() => {
    if (!enabled || data?.status !== 'running') return
    const t = setTimeout(() => void reload(), POLL_MS)
    return () => clearTimeout(t)
  }, [enabled, data, reload])

  const research = useCallback(async () => {
    try {
      await searchLessonClips(courseId, lessonId, true)
      await reload()
    } catch (e) {
      notifyError(e)
    }
  }, [courseId, lessonId, reload])

  return { ...q, research }
}

/** 有片段的段数（标签上的数字） */
export function clipCount(data: LessonClipsPayload | undefined): number {
  return Object.values(data?.segments ?? {}).filter((l) => l.length > 0).length
}

export type LessonClipsState = ReturnType<typeof useLessonClips>
