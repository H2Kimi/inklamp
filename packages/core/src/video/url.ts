/**
 * B 站链接：只用白名单拼，不把接口返回的任意字符串塞进 URL。
 * bvid 必须是 BV1 + 9 位 base58（不含 0 O I l），分 P、秒数必须是范围内的整数。
 */

export const BVID_RE = /^BV1[1-9A-HJ-NP-Za-km-z]{9}$/

export function isBvid(s: unknown): s is string {
  return typeof s === 'string' && BVID_RE.test(s)
}

function checkPage(p: number): number {
  if (!Number.isInteger(p) || p < 1 || p > 9999) throw new RangeError('分 P 序号不对')
  return p
}

function checkSec(t: number | null | undefined): number | null {
  if (t === null || t === undefined) return null
  if (!Number.isFinite(t) || t < 0 || t > 86400) throw new RangeError('时间不对')
  return Math.floor(t)
}

function checkBvid(bvid: string): string {
  if (!isBvid(bvid)) throw new RangeError('视频编号不对')
  return bvid
}

export interface ClipLocation {
  bvid: string
  page: number
  startSec?: number | null
}

/** 官方嵌入播放器：https://player.bilibili.com/player.html?bvid=…&p=…&t=…&autoplay=0 */
export function playerUrl(c: ClipLocation): string {
  const q = new URLSearchParams({ bvid: checkBvid(c.bvid), p: String(checkPage(c.page)) })
  const t = checkSec(c.startSec)
  if (t !== null) q.set('t', String(t))
  q.set('autoplay', '0')
  return `https://player.bilibili.com/player.html?${q.toString()}`
}

/** 在 B 站打开：https://www.bilibili.com/video/<bvid>?p=…&t=… */
export function webUrl(c: ClipLocation): string {
  const q = new URLSearchParams({ p: String(checkPage(c.page)) })
  const t = checkSec(c.startSec)
  if (t !== null) q.set('t', String(t))
  return `https://www.bilibili.com/video/${checkBvid(c.bvid)}?${q.toString()}`
}

/** 兜底：在 B 站搜索 */
export function searchUrl(keyword: string): string {
  const k = keyword.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)
  return `https://search.bilibili.com/all?keyword=${encodeURIComponent(k)}`
}
