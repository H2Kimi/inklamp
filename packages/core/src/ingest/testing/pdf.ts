/** 手写一个最小 PDF：每页一个内容流，字体是 Helvetica + WinAnsiEncoding（字节按 latin1 写入） */
export function makePdf(pages: string[]): Uint8Array {
  const objs: string[] = []
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
  const image = 4 + pages.length * 2, form = image + 1
  objs[image] = '<< /Type /XObject /Subtype /Image /Width 3 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 13 >>\nstream\n00FF0000FF00>\nendstream'
  const draw = 'q 2 0 0 1 0 0 cm /Im Do Q'
  objs[form] = `<< /Type /XObject /Subtype /Form /BBox [0 0 2 1] /Matrix [1 0 0 1 2 0] /Resources << /XObject << /Im ${image} 0 R >> >> /Length ${draw.length} >>\nstream\n${draw}\nendstream`
  pages.forEach((c, i) => {
    objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /Im ${image} 0 R /Fm ${form} 0 R >> >> /Contents ${5 + i * 2} 0 R >>`
    objs[5 + i * 2] = `<< /Length ${c.length} >>\nstream\n${c}\nendstream`
  })
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  for (let k = 1; k < objs.length; k++) {
    offsets[k] = out.length
    out += `${k} 0 obj\n${objs[k]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`
  for (let k = 1; k < objs.length; k++) out += `${String(offsets[k]).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Uint8Array.from(out, (ch) => ch.charCodeAt(0) & 0xff)
}

/** 文字行 → 内容流（字符串按单字节写） */
export function textStream(lines: string[]): string {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => '\\' + c)
  return `BT /F1 12 Tf 14 TL 72 760 Td ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`
}

/** 一行文字中间留四十点给位图，另一页只画普通正文。 */
export function inlineFormulaPdf() {
  return makePdf([
    textStream(['This ordinary page contains a full sentence and no embedded mathematical image.']),
    'BT /F1 12 Tf 1 0 0 1 72 700 Tm (A common rule is) Tj 1 0 0 1 216 700 Tm (, where the two variables are positive.) Tj ET q 48 0 0 13 166 698 cm /Im Do Q',
  ])
}
