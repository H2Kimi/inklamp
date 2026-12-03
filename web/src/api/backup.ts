import { isStudyPreference, STUDY_COPY_COOKIE, studyPreferences } from '../../../server/src/backup/preferences.ts'
import { ApiError, isAbort, offlineMessage, request, requestBlob, saveBlob, toError } from './client'

export interface BackupPreview {
  id: string
  courseCount: number
  createdAt: string
}

function preferences() {
  const values: Record<string, string> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && isStudyPreference(key)) values[key] = localStorage.getItem(key) ?? ''
    }
  } catch { /* 浏览器未开放偏好存储 */ }
  return values
}

export async function downloadBackup() {
  const { blob, fileName } = await requestBlob('/api/backup/export', { method: 'POST', body: { preferences: preferences() } })
  saveBlob(blob, fileName ?? 'Inklamp.inklamp-backup')
}

export async function inspectBackup(file: File, signal: AbortSignal): Promise<BackupPreview> {
  if (file.size > 1024 ** 3) throw new ApiError(413, '备份太大，最多支持 1 GB。')
  let res
  try {
    res = await fetch('/api/backup/inspect', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new ApiError(0, offlineMessage())
  }
  if (!res.ok) throw await toError(res)
  return res.json()
}

export function discardPreview(id: string) {
  return request('/api/backup/preview/' + encodeURIComponent(id), { method: 'DELETE' })
}

interface RestoredSettings {
  revision: string
  preferences: Record<string, string>
}
const appliedRevision = 'inklamp.appliedStudyCopy'

function applyPreferences(result: RestoredSettings) {
  const current = preferences()
  const values = studyPreferences(result.preferences)
  let changed = false
  for (const key of Object.keys(current)) {
    if (!Object.hasOwn(values, key)) { localStorage.removeItem(key); changed = true }
  }
  for (const [key, value] of Object.entries(values)) {
    if (current[key] !== value) { localStorage.setItem(key, value); changed = true }
  }
  localStorage.setItem(appliedRevision, result.revision)
  return changed
}

export async function restoreBackup(id: string) {
  const result = await request<RestoredSettings>('/api/backup/restore', {
    method: 'POST', body: { id, confirm: true, preferences: preferences() },
  })
  try { applyPreferences(result) } catch { /* 学习记录已经恢复，浏览器可能限制偏好存储 */ }
}

/** 桌面版重开时端口可能改变，新地址首次登录时补回这份备份的学习偏好。 */
async function applyAfterLogin() {
  try {
    const revision = document.cookie.split('; ').find(item => item.startsWith(STUDY_COPY_COOKIE + '='))?.split('=')[1]
    if (!revision || localStorage.getItem(appliedRevision) === revision) return
    const res = await fetch('/api/backup/preferences', { credentials: 'same-origin' })
    if (!res.ok) return
    const result: RestoredSettings = await res.json()
    if (result.revision === revision && applyPreferences(result)) window.location.reload()
  } catch { /* 下次打开时可以继续 */ }
}

if (typeof document !== 'undefined') void applyAfterLogin()
