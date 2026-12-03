/**
 * 全局提示（右下角，桌面在右下角，手机在上方）。
 * notifyError：取消的请求、需要登录（整页已经切走）不提示。
 */
import { toast } from 'sonner'
import { ApiError, errorMessage, isAbort } from '../api/client'

export function notifyError(e: unknown, fallback?: string) {
  if (isAbort(e)) return
  if (e instanceof ApiError && e.needLogin) return
  const msg = e === undefined || e === null ? (fallback ?? '出错了') : errorMessage(e)
  toast.error(msg, { duration: 6000 })
}

export function notify(message: string) {
  toast(message)
}
