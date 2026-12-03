import type { getDocumentProxy, getResolvedPDFJS } from 'unpdf'

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>
type Page = Awaited<ReturnType<Pdf['getPage']>>
type Content = Awaited<ReturnType<Page['getTextContent']>>
type Library = Awaited<ReturnType<typeof getResolvedPDFJS>>

interface TextRun {
  x: number
  end: number
  baseline: number
  size: number
  text: string
}

/** 图片按单位正方形绘制。用变换后的页面尺寸比较字号，不用图片的像素数判断。 */
export async function hasInlineImages(page: Page, content: Content, { OPS, Util }: Library): Promise<boolean> {
  const runs: TextRun[] = []
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [a, b, c, d, x, baseline] = item.transform
    const size = Math.hypot(c, d)
    if (size > 0 && Math.abs(b) < Math.abs(a) * 0.15) runs.push({ x, end: x + item.width, baseline, size, text: item.str.trim() })
  }
  if (!runs.length) return false
  runs.sort((a, b) => a.baseline - b.baseline)
  const inline = (matrix: number[]) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity]
    Util.axialAlignedBoundingBox([0, 0, 1, 1], matrix, box)
    const [left, bottom, right, top] = box
    const width = right - left, height = top - bottom
    if (!(height > 0 && width > 0 && width < (page.view[2] - page.view[0]) * 0.75)) return false
    // 二分到图片附近的基线，避免逐图扫描全页文字。
    let lo = 0, hi = runs.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (runs[mid].baseline < bottom - 1.5 * height) lo = mid + 1
      else hi = mid
    }
    const before: TextRun[] = [], after: TextRun[] = []
    for (let i = lo; i < runs.length && runs[i].baseline <= top + 0.5 * height; i++) {
      const run = runs[i], em = run.size
      if (height < em * 0.35 || height > em * 3.6 || width < em * 0.15 || width > em * 30) continue
      const center = (bottom + top) / 2
      if (Math.abs(center - (run.baseline + 0.32 * em)) > Math.max(0.55 * em, height * 0.3)) continue
      if (run.end <= left + 0.28 * em && left - run.end <= 1.6 * em) before.push(run)
      if (run.x >= right - 0.28 * em && run.x - right <= 1.6 * em) after.push(run)
    }
    // 句中两侧有同一行文字；行首、行末则要求附近有数学语境，避免卷头徽标和项目符号。
    return before.some((a) => after.some((b) => Math.abs(a.baseline - b.baseline) < 0.5 * a.size)
      || /(?:[为是得求设令若即取有如由则等于满足=＝+<>≤≥(（]|\b(?:is|equals|where|let))$/i.test(a.text))
      || after.some((b) => /^[，。；、）=＝+<>≤≥]|^(?:其中|成立|的值)/.test(b.text))
  }

  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: 0 })
  let matrix = [1, 0, 0, 1, 0, 0]
  const stack: number[][] = []
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i], args = argsArray[i]
    switch (op) {
      case OPS.save:
        stack.push(matrix)
        break
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        matrix = stack.pop() ?? matrix
        break
      case OPS.transform:
        matrix = Util.transform(matrix, args)
        break
      case OPS.paintFormXObjectBegin:
        stack.push(matrix)
        if (args[0]) matrix = Util.transform(matrix, args[0])
        break
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
        if (inline(matrix)) return true
        break
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat: {
        const mask = op === OPS.paintImageMaskXObjectRepeat
        const positions = args[mask ? 5 : 3]
        for (let j = 0; j < positions.length; j += 2) {
          const m = [args[1], mask ? args[2] : 0, mask ? args[3] : 0, args[mask ? 4 : 2], positions[j], positions[j + 1]]
          if (inline(Util.transform(matrix, m))) return true
        }
        break
      }
      case OPS.paintImageMaskXObjectGroup:
      case OPS.paintInlineImageXObjectGroup:
        for (const image of args[op === OPS.paintImageMaskXObjectGroup ? 0 : 1]) {
          if (inline(Util.transform(matrix, image.transform))) return true
        }
        break
    }
  }
  return false
}
