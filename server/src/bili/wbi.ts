/**
 * WBI 签名：nav 接口给的 img_key、sub_key 按固定表打乱取前 32 位得到 mixin_key，
 * 参数加 wts（秒）后按键名排序、编码、拼上 mixin_key 取 md5 作为 w_rid。
 * 值里的 !'()* 要先去掉（B 站前端就是这么做的）。
 */
import { createHash } from 'node:crypto'

export const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7,
  16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]

export function mixinKey(imgKey: string, subKey: string): string {
  const raw = imgKey + subKey
  return MIXIN_KEY_ENC_TAB.map((i) => raw[i] ?? '').join('').slice(0, 32)
}

/** 从 nav 接口的 wbi_img.img_url / sub_url 取文件名（不含扩展名）；格式不对返回 null */
export function keyFromUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const name = url.split('/').pop()?.split('.')[0] ?? ''
  return /^[0-9a-zA-Z]{16,64}$/.test(name) ? name : null
}

export type WbiParams = Record<string, string | number>

/** 返回签好名的查询串（含 wts 和 w_rid），直接拼在 ? 后面 */
export function signQuery(params: WbiParams, mixin: string, wts: number): string {
  const p: WbiParams = { ...params, wts }
  const query = Object.keys(p)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]).replace(/[!'()*]/g, ''))}`)
    .join('&')
  const wRid = createHash('md5').update(query + mixin).digest('hex')
  return `${query}&w_rid=${wRid}`
}
