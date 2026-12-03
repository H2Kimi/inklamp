import readerAsset from '../../offline/inklamp-reader.ts?worker&url'
import { SCOPES, MAX_CODE, type Scope } from '../../../server/src/offline/format.ts'
import { planQuery } from '../lib/planPrefs'
import { attemptsChanged } from './attempts'
import { request, requestBlob, saveBlob } from './client'

export { SCOPES as offlineScopes, MAX_CODE as maxScoreCode }
export type { Scope as OfflineScope }
const path = (id: string) => `/api/courses/${encodeURIComponent(id)}/offline`

export async function downloadOfflinePack(id: string, scope: Scope) {
  const { blob, fileName } = await requestBlob(path(id) + '/export', {
    method: 'POST',
    body: { scope, ...(scope === 'today' ? { plan: planQuery() } : {}),
      ...(import.meta.env.PROD ? { asset: readerAsset.split('/').pop() } : {}) },
  })
  saveBlob(blob, fileName || '灯下－手机练习.html')
  return blob.size
}

export async function importOfflineScores(id: string, code: string) {
  const result = await request<{ added: number; duplicates: number }>(path(id) + '/import', { method: 'POST', body: { code: code.trim() } })
  if (result.added) attemptsChanged()
  return result
}
