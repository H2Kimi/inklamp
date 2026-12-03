/**
 * 新版网页字幕列表的 Protobuf 结构：外层字段 1 是数据，数据内重复字段 3 是轨道。
 * 轨道的字段 3、4、5 分别是语言代码、语言名、字幕地址。
 * https://github.com/ccBilly-aipm/bilibili-ai-subtitle/blob/main/docs/FLOW_CN.md
 * https://github.com/ymt200120/bili-subtitle/blob/main/docs/PROTOCOL.md
 */

function* messageFields(bytes: Uint8Array): Generator<[number, Uint8Array]> {
  let offset = 0
  const invalid = () => new RangeError('B 站返回的字幕列表不完整')
  const varint = () => {
    let value = 0
    for (let i = 0; i < 10 && offset < bytes.length; i++) {
      const b = bytes[offset++]
      value += (b & 0x7f) * 2 ** (i * 7)
      if (b < 0x80) return value
    }
    throw invalid()
  }

  while (offset < bytes.length) {
    const tag = varint()
    if (tag < 8 || tag > 0xffffffff) throw invalid()
    switch (tag & 7) {
      case 0: varint(); break
      case 1: offset += 8; break
      case 2: {
        const length = varint()
        if (length > bytes.length - offset) throw invalid()
        const end = offset + length
        yield [tag >>> 3, bytes.subarray(offset, end)]
        offset = end
        break
      }
      case 5: offset += 4; break
      default: throw invalid()
    }
    if (offset > bytes.length) throw invalid()
  }
}

export function readWebSubtitleTracks(bytes: Uint8Array): { lan: string; lan_doc: string; subtitle_url: string }[] {
  if (bytes.length > 1024 * 1024) throw new RangeError('B 站返回的字幕列表太大')
  const decoder = new TextDecoder()
  const tracks = []
  for (const [field, data] of messageFields(bytes)) {
    if (field !== 1) continue
    for (const [key, track] of messageFields(data)) {
      if (key !== 3) continue
      let lan = ''
      let lan_doc = ''
      let subtitle_url = ''
      for (const [tag, value] of messageFields(track)) {
        if (tag === 3) lan = decoder.decode(value)
        if (tag === 4) lan_doc = decoder.decode(value)
        if (tag === 5) subtitle_url = decoder.decode(value)
      }
      if (lan && subtitle_url) tracks.push({ lan, lan_doc, subtitle_url })
    }
  }
  return tracks
}
