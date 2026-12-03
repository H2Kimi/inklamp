/**
 * 课程列表（侧栏、课程页头、各页面共用一份）。
 * - useCourses()：整个列表
 * - useCourse(id)：某一门；列表里找不到时先重取一次再判定「不存在」
 * - reloadCourses()：建课、导入、改名 / 考试时间、删除、分析完成后调用，侧栏和页头会跟着更新
 */
import { useEffect, useSyncExternalStore } from 'react'
import { ApiError, errorMessage, isAbort } from './client'
import { listCourses } from './index'
import type { Course } from './types'

interface CoursesState {
  courses: Course[] | undefined
  error: ApiError | null
  loading: boolean
}

let state: CoursesState = { courses: undefined, error: null, loading: false }
let inflight: Promise<void> | null = null
let started = false
const subs = new Set<() => void>()
/** 已经为「列表里没有」重取过的课程 id */
const checked = new Set<string>()

function set(patch: Partial<CoursesState>) {
  state = { ...state, ...patch }
  for (const f of subs) f()
}

let queued: Promise<void> | null = null

/** 重新取课程列表。同时只发一个请求；在途时再调用会在它结束后再取一次（拿到调用之后的最新数据） */
export function reloadCourses(): Promise<void> {
  if (inflight) {
    queued ??= inflight.then(() => {
      queued = null
      return reloadCourses()
    })
    return queued
  }
  started = true
  set({ loading: true })
  inflight = listCourses()
    .then((courses) => set({ courses, error: null, loading: false }))
    .catch((e: unknown) => {
      if (isAbort(e)) return set({ loading: false })
      set({ error: e instanceof ApiError ? e : new ApiError(0, errorMessage(e)), loading: false })
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => subs.delete(cb)
}
const snap = () => state

export function useCourses(): CoursesState & { reload: () => Promise<void> } {
  const s = useSyncExternalStore(subscribe, snap, snap)
  useEffect(() => {
    if (!started) void reloadCourses()
  }, [])
  return { ...s, reload: reloadCourses }
}

/** 某一门课。notFound = 列表已取到（并且为它重取过一次）仍然没有 */
export function useCourse(courseId: string | undefined): {
  course: Course | undefined
  loading: boolean
  error: ApiError | null
  notFound: boolean
} {
  const s = useCourses()
  const course = courseId ? s.courses?.find((c) => c.id === courseId) : undefined
  const missingId = courseId && s.courses && !course ? courseId : null
  useEffect(() => {
    if (missingId && !checked.has(missingId)) {
      checked.add(missingId)
      void reloadCourses()
    }
  }, [missingId])
  const notFound = !!missingId && checked.has(missingId) && !s.loading
  return { course, loading: !course && (s.loading || (!!missingId && !notFound)), error: course ? null : s.error, notFound }
}
