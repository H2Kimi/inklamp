/**
 * B 站登录凭证只存 SESSDATA 一项，放在本机库的 meta 表里。
 * 另记是否过期，让重启后也能提示重新扫码。
 */
import type { Db } from '../db.ts'
import { run, tx } from '../db.ts'
import { getMeta, setMeta } from '../repo.ts'

export const BILI_LOGIN_META_KEY = 'bili_login_sessdata'
const EXPIRED_KEY = 'bili_login_expired'

const SESSDATA_RE = /^[A-Za-z0-9%,*._-]{16,1024}$/
const revisions = new WeakMap<Db, number>()

export function loginRevision(db: Db): number {
  return revisions.get(db) ?? 0
}

export function loginExpired(db: Db): boolean {
  return getMeta(db, EXPIRED_KEY) === '1'
}

/**
 * 从用户粘贴的内容里取 SESSDATA：整段 cookie（「…; SESSDATA=xxx; bili_jct=…」）或者只有值。
 * 取不到或字符不对返回 null（报错时不要把输入带出去）。
 */
export function parseLoginCookie(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().replace(/^cookie:\s*/i, '')
  if (!s) return null
  let value: string | null = null
  if (s.includes('=')) {
    for (const part of s.split(';')) {
      const i = part.indexOf('=')
      if (i < 0) continue
      if (part.slice(0, i).trim() === 'SESSDATA') value = part.slice(i + 1).trim()
    }
  } else {
    value = s
  }
  if (value && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
  return value && SESSDATA_RE.test(value) ? value : null
}

export function getLoginSessdata(db: Db): string | null {
  try {
    const v = getMeta(db, BILI_LOGIN_META_KEY)
    return v && SESSDATA_RE.test(v) ? v : null
  } catch {
    return null
  }
}

export function loginConfigured(db: Db): boolean {
  return getLoginSessdata(db) !== null
}

/** 存登录 cookie；格式不对返回 false（不存） */
export function setLoginCookie(db: Db, raw: unknown): boolean {
  const v = parseLoginCookie(raw)
  if (!v) return false
  tx(db, () => {
    setMeta(db, BILI_LOGIN_META_KEY, v)
    run(db, 'DELETE FROM meta WHERE key = ?', EXPIRED_KEY)
    dropLoginCache(db)
  })
  revisions.set(db, loginRevision(db) + 1)
  return true
}

/** 带登录 cookie 拿到的播放器信息（字幕地址）跟账号走，换账号或清除时一起删 */
function dropLoginCache(db: Db): void {
  try {
    run(db, "DELETE FROM bili_cache WHERE key LIKE 'v1:player:%:login'")
  } catch {
    /* 没有缓存表也没关系 */
  }
}

export function clearLoginCookie(db: Db, expired = false): void {
  tx(db, () => {
    run(db, 'DELETE FROM meta WHERE key IN (?, ?)', BILI_LOGIN_META_KEY, EXPIRED_KEY)
    if (expired) setMeta(db, EXPIRED_KEY, '1')
    dropLoginCache(db)
  })
  revisions.set(db, loginRevision(db) + 1)
}
