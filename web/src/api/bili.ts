import { request } from './client'

const BILI_SETTINGS = '/api/settings/bili'

export interface BiliSignedIn {
  configured: true
  status: 'signed_in'
  nickname: string | null
  relocating: boolean
}

export type BiliAccount = BiliSignedIn | { configured: false; status: 'signed_out' | 'expired' }

export type BiliQrStatus =
  | { status: 'waiting' | 'scanned' | 'expired' | 'failed' }
  | { status: 'success'; account: BiliSignedIn }

export const getBiliAccount = (signal?: AbortSignal) => request<BiliAccount>(BILI_SETTINGS, { signal })

export const startBiliQr = (signal: AbortSignal) =>
  request<{ id: string; qrContent: string }>(`${BILI_SETTINGS}/qr`, { method: 'POST', signal })

export const pollBiliQr = (id: string, signal: AbortSignal) =>
  request<BiliQrStatus>(`${BILI_SETTINGS}/qr/poll`, { body: { id }, signal })

export const logoutBili = () => request<BiliAccount>(BILI_SETTINGS, { method: 'DELETE' })
