/**
 * 自测单、一页纸共用的取数：先 GET（不调模型）；还没写过或考点变了，而且接上了 AI，就自动 POST 让 AI 写一次（只试一次，
 * 出错了由页面给「重试」）。开发模式下 effect 会跑两次：请求不取消，后端会把同时来的两次合成一次。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, errorMessage } from '../../api/client'
import { useApi } from '../../api/hooks'

interface SheetLike {
  ready: boolean
  status: 'missing' | 'stale' | 'ready'
  needKey: boolean
  generating: boolean
}

export function useSheet<T extends SheetLike>(
  courseId: string,
  get: (courseId: string, signal?: AbortSignal) => Promise<T>,
  generate: (courseId: string) => Promise<T>,
) {
  const q = useApi((s) => get(courseId, s), [courseId])
  const [writing, setWriting] = useState(false)
  const [genError, setGenError] = useState<ApiError | null>(null)
  const tried = useRef<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const { setData } = q
  const write = useCallback(async () => {
    setWriting(true)
    setGenError(null)
    try {
      const d = await generate(courseId)
      if (mounted.current) setData(d)
    } catch (e) {
      if (mounted.current) setGenError(e instanceof ApiError ? e : new ApiError(0, errorMessage(e)))
    } finally {
      if (mounted.current) setWriting(false)
    }
  }, [courseId, generate, setData])

  const d = q.data
  const needWrite = !!d && d.ready && d.status !== 'ready' && !d.needKey
  useEffect(() => {
    if (!needWrite || tried.current === courseId) return
    tried.current = courseId
    void write()
  }, [needWrite, courseId, write])

  return { data: d, error: q.error, reload: q.reload, setData, writing: writing || !!d?.generating, genError, retry: write }
}
