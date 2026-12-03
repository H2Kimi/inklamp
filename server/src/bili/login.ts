import { randomUUID } from 'node:crypto'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { BiliError } from './client.ts'
import { clearLoginCookie, getLoginSessdata, loginExpired, loginRevision, setLoginCookie } from './cookie.ts'
import { biliClientFor, isRelocatingClips, queueClipRelocation } from './search.ts'

const QR_TTL_MS = 180_000
const MIN_POLL_MS = 1800
const PROFILE_TTL_MS = 60_000
const PROFILE_RETRY_MS = 10_000

type SignedIn = { configured: true; status: 'signed_in'; nickname: string | null; relocating: boolean }
export type BiliAccount = SignedIn | { configured: false; status: 'signed_out' | 'expired' }
type PollResult = { status: 'waiting' | 'scanned' | 'expired' | 'failed' } | { status: 'success'; account: SignedIn }

interface QrAttempt {
  id: string
  key: string | null
  expiresAt: number
  nextPollAt: number
  result: PollResult
  pending?: Promise<PollResult>
}

/** 本机共用一个扫码流程。二维码密钥、一次性回调和昵称都只在进程内使用。 */
export class BiliLogin {
  private ctx: Pick<AppContext, 'db' | 'now'>
  private qr: QrAttempt | null = null
  private qrVersion = 0
  private profile: { revision: number; nickname: string | null; nextCheckAt: number } | null = null
  private checking: { revision: number; promise: Promise<void> } | null = null

  constructor(ctx: Pick<AppContext, 'db' | 'now'>) {
    this.ctx = ctx
  }

  async start(): Promise<{ id: string; qrContent: string }> {
    this.invalidateQr()
    const version = this.qrVersion
    const qr = await biliClientFor(this.ctx).generateQr().catch(() => {
      throw new ApiError(502, '二维码没能生成，请重试')
    })
    if (version !== this.qrVersion) throw new ApiError(409, '二维码已更换，请重试')
    const id = randomUUID()
    this.qr = { id, key: qr.key, expiresAt: this.now() + QR_TTL_MS, nextPollAt: 0, result: { status: 'waiting' } }
    return { id, qrContent: qr.qrContent }
  }

  async poll(id: string): Promise<PollResult> {
    const qr = this.qr
    if (!qr || qr.id !== id) return { status: 'expired' }
    if (qr.pending) return qr.pending
    if (this.now() >= qr.expiresAt) {
      this.invalidateQr()
      return { status: 'expired' }
    }
    if (!qr.key || this.now() < qr.nextPollAt) return qr.result
    qr.nextPollAt = this.now() + MIN_POLL_MS
    qr.pending = this.advance(qr, qr.key).then((result) => {
      if (result.status !== 'waiting' && result.status !== 'scanned') qr.key = null
      qr.result = result
      return result
    }).finally(() => {
      qr.pending = undefined
    })
    return qr.pending
  }

  private async advance(qr: QrAttempt, key: string): Promise<PollResult> {
    try {
      const result = await biliClientFor(this.ctx).pollQr(key)
      if (this.qr !== qr) return { status: 'expired' }
      if (result.status !== 'success') return result
      if (!setLoginCookie(this.ctx.db, result.sessdata)) return { status: 'failed' }
      const revision = loginRevision(this.ctx.db)
      const account = await this.account()
      // 确认后换码只作废二维码，已经生效的登录仍需补时间。
      if (account.configured && loginRevision(this.ctx.db) === revision) queueClipRelocation(this.ctx)
      if (this.qr !== qr) return { status: 'expired' }
      if (!account.configured) return { status: 'failed' }
      return { status: 'success', account: { ...account, relocating: isRelocatingClips(this.ctx.db) } }
    } catch {
      return this.qr === qr ? { status: 'failed' } : { status: 'expired' }
    }
  }

  /** 明确失效才清除凭证，网络不通时保留上次查到的昵称。 */
  async account(): Promise<BiliAccount> {
    const { db } = this.ctx
    const sessdata = getLoginSessdata(db)
    if (!sessdata) return this.signedOut()
    const revision = loginRevision(db)
    if (this.profile?.revision !== revision || this.now() >= this.profile.nextCheckAt) {
      if (this.checking?.revision !== revision) {
        const promise = this.checkProfile(sessdata, revision).finally(() => {
          if (this.checking?.revision === revision) this.checking = null
        })
        this.checking = { revision, promise }
      }
      await this.checking.promise
    }
    // 检查期间可能退出、过期，或有新的登录。
    return getLoginSessdata(db) ? this.signedIn() : this.signedOut()
  }

  saveDevelopmentCookie(raw: unknown): boolean {
    if (!setLoginCookie(this.ctx.db, raw)) return false
    this.invalidateQr()
    this.profile = null
    return true
  }

  logout(): BiliAccount {
    this.invalidateQr()
    this.profile = null
    clearLoginCookie(this.ctx.db)
    return this.signedOut()
  }

  private async checkProfile(sessdata: string, revision: number): Promise<void> {
    let account
    try {
      account = await biliClientFor(this.ctx).loginProfile(sessdata)
    } catch (error) {
      if (loginRevision(this.ctx.db) !== revision) return
      if (error instanceof BiliError && error.status === 401) {
        clearLoginCookie(this.ctx.db, true)
        this.profile = null
      } else {
        const nickname = this.profile?.revision === revision ? this.profile.nickname : null
        this.profile = { revision, nickname, nextCheckAt: this.now() + PROFILE_RETRY_MS }
      }
      return
    }
    if (loginRevision(this.ctx.db) !== revision) return
    if (account.loggedIn) {
      this.profile = { revision, nickname: account.nickname, nextCheckAt: this.now() + PROFILE_TTL_MS }
    } else {
      clearLoginCookie(this.ctx.db, true)
      this.profile = null
    }
  }

  private signedIn(): SignedIn {
    const { db } = this.ctx
    const nickname = this.profile?.revision === loginRevision(db) ? this.profile.nickname : null
    return { configured: true, status: 'signed_in', nickname, relocating: isRelocatingClips(db) }
  }

  private signedOut(): BiliAccount {
    return { configured: false, status: loginExpired(this.ctx.db) ? 'expired' : 'signed_out' }
  }

  private invalidateQr(): void {
    this.qrVersion++
    this.qr = null
  }

  private now(): number {
    return this.ctx.now().getTime()
  }
}
