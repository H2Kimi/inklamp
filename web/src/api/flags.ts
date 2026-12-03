import { request, requestBlob, saveBlob } from './client'

export interface ReplyFlag {
  kind: 'lesson' | 'tutor'
  courseId: string
  conversationId: string
  /** 空串表示记下了这条，但没写备注。 */
  note: string | null
  audit?: { status: 'ok' | 'error' | 'uncertain'; errors: { quote: string; reason: string; correction: string }[]; checkedAt: string }
}

export function auditReplyFlags() {
  return request<{ checked: number; failed?: number }>('/api/explanation-flags/audit', { method: 'POST' })
}

export async function changeReplyFlag(flag: ReplyFlag, seq: number, note: string | null) {
  const e = encodeURIComponent
  const path = `/api/courses/${e(flag.courseId)}/explanation-flags/${flag.kind}/${e(flag.conversationId)}/${seq}`
  if (note === null) {
    await request<void>(path, { method: 'DELETE' })
    return null
  }
  return (await request<{ note: string }>(path, { method: 'PUT', body: { note } })).note
}

export async function downloadReplyFlags(format: 'md' | 'json') {
  const { blob, fileName } = await requestBlob('/api/explanation-flags/export', { query: { format } })
  saveBlob(blob, fileName ?? `讲解问题.${format}`)
}
