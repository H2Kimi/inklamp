/** 读取 JPEG 帧头：报价用实际像素尺寸，避免依赖浏览器自报或原生图像模块。 */
export function jpegSize(data: Uint8Array): { width: number; height: number } {
  const invalid = () => new Error('页面图不是有效的 JPEG')
  if (data[0] !== 0xff || data[1] !== 0xd8 || data.at(-2) !== 0xff || data.at(-1) !== 0xd9) throw invalid()
  const word = (i: number) => data[i] * 256 + data[i + 1]
  for (let i = 2; i + 3 < data.length;) {
    if (data[i++] !== 0xff) break
    while (data[i] === 0xff) i++
    const marker = data[i++]
    if (marker === 0xda || marker === 0xd9) break
    const length = word(i)
    if (!Number.isFinite(length) || length < 2 || i + length > data.length) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) break
      const width = word(i + 5)
      const height = word(i + 3)
      if (width > 0 && height > 0) return { width, height }
      break
    }
    i += length
  }
  throw invalid()
}
