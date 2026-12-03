/**
 * 乱码检测：文字层是否不可用（私用区字符、替换符、(cid:N)、控制字符、编码错位等）。
 * 只做保守判断：正常的中英文、公式符号不应命中。
 */

let gbkMojibakeSet: Set<string> | null = null

/**
 * UTF-8 中文被当成 GBK 解码后，几乎每个字都落在 GBK 首字节 0xE4–0xE9 的区段（都是生僻字）。
 * 这里用 TextDecoder 现场生成这个区段的字表；运行环境不支持 GBK 时退回一个小字表。
 */
function mojibakeSet(): Set<string> {
  if (gbkMojibakeSet) return gbkMojibakeSet
  const set = new Set<string>()
  try {
    const dec = new TextDecoder('gbk')
    for (let lead = 0xe4; lead <= 0xe9; lead++) {
      for (let trail = 0x40; trail <= 0xfe; trail++) {
        if (trail === 0x7f) continue
        const s = dec.decode(new Uint8Array([lead, trail]))
        if (s.length === 1 && s >= '一' && s <= '鿿') set.add(s)
      }
    }
  } catch {
    for (const c of '锛涓屽紝鐨璁鍒闃樀鍚鐭鏈閲粍璇柟湡瀛澶鎬垯悜缁級嚎佸銆棰瘯殑紟勪屾紙勮忕鏃浠绾鏁') set.add(c)
  }
  gbkMojibakeSet = set
  return set
}

export interface GarbledReport {
  garbled: boolean
  reasons: string[]
}

/** 详细版：返回命中的原因，便于写 warning */
export function analyzeGarbled(text: string): GarbledReport {
  const reasons: string[] = []
  let nonSpace = 0
  let pua = 0
  let replacement = 0
  let control = 0
  let cjk = 0
  let mojibake = 0
  let latin1Letters = 0
  const moj = mojibakeSet()
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (/\s/.test(ch)) continue
    nonSpace++
    if ((cp >= 0xe000 && cp <= 0xf8ff) || cp >= 0xf0000) pua++
    else if (cp === 0xfffd) replacement++
    else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) control++
    else if (cp >= 0x4e00 && cp <= 0x9fff) {
      cjk++
      if (moj.has(ch)) mojibake++
    } else if (cp >= 0xc0 && cp <= 0xff && cp !== 0xd7 && cp !== 0xf7) latin1Letters++
  }
  if (nonSpace === 0) return { garbled: false, reasons }
  if (pua >= 3 && pua / nonSpace > 0.02) reasons.push(`私用区字符 ${pua} 个`)
  if (replacement >= 3 && replacement / nonSpace > 0.01) reasons.push(`替换符 � ${replacement} 个`)
  if (control >= 3 && control / nonSpace > 0.01) reasons.push(`控制字符 ${control} 个`)
  const cid = text.match(/\(cid:\d+\)/g)?.length ?? 0
  if (cid >= 3) reasons.push(`(cid:N) 占位 ${cid} 处`)
  if (mojibake >= 5 && mojibake / Math.max(cjk, 1) > 0.2) reasons.push('疑似 UTF-8 被当成 GBK 解码')
  if (/锟斤拷|烫烫烫|屯屯屯/.test(text)) reasons.push('出现「锟斤拷/烫烫烫」')
  // UTF-8 被当成 Latin-1 / Windows-1252 解码：首字节变成 Ã Â ä å æ ç è é ï，后面跟续字节对应的符号
  const latin1Moji = text.match(/[ÃÂâäåæçèéï][\u0080-¿ŒœŠšŸŽžƒˆ˜–-›€™]/g)?.length ?? 0
  if (latin1Moji >= 3 && latin1Moji / nonSpace > 0.01) reasons.push('疑似 UTF-8 被当成 Latin-1/Windows-1252 解码')
  // 几乎全是 À–ÿ 字母（正常的法语、德语里带重音的字母比例低得多）
  if (latin1Letters >= 10 && latin1Letters / nonSpace > 0.15 && cjk === 0) reasons.push(`Latin-1 字母比例过高（${latin1Letters} 个）`)
  // 中文为主的文字里大量出现 À–ÿ 这类字母：多半是数学字体（MathType 等）映射丢失
  if (cjk / nonSpace > 0.3 && latin1Letters >= 5 && latin1Letters / nonSpace > 0.03) reasons.push(`数学字体映射丢失（Latin-1 字母 ${latin1Letters} 个）`)
  return { garbled: reasons.length > 0, reasons }
}

/** 文字层看起来是乱码 */
export function detectGarbled(text: string): boolean {
  return analyzeGarbled(text).garbled
}
