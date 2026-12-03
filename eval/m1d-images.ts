/** 生成 M1-D 私有评测图。外部命令只在本评测脚本里使用。 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { vision } from '@exam/core'

export const fixtureRoot = resolve(import.meta.dirname, '../fixtures/private/linear-algebra')
export const variants = ['clean', 'phone-a', 'phone-b'] as const
export type Variant = typeof variants[number]
export interface ImageInput {
  paper: number
  page: number
  variant: Variant
  path: string
}

const imageEnv = { ...process.env }
delete imageEnv.DEEPSEEK_API_KEY

function convert(dir: string, args: string[]) {
  execFileSync('convert', args, { env: { ...imageEnv, MAGICK_TMPDIR: dir, MAGICK_THREAD_LIMIT: '2' }, stdio: 'pipe' })
}

export function prepareImages(dir: string): ImageInput[] {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const cleaned = readdirSync(join(fixtureRoot, 'pdf')).filter((f) => f.endsWith('.pdf')).sort()
  return cleaned.flatMap((name, i) => {
    const paper = i + 1
    const prefix = `paper-${paper}`
    if (!readdirSync(dir).some((f) => f.startsWith(`${prefix}-`) && f.endsWith('.png'))) {
      execFileSync('pdftoppm', ['-r', '158', '-png', join(fixtureRoot, 'pdf', name), join(dir, prefix)], { env: imageEnv, stdio: 'pipe' })
    }
    const pages = readdirSync(dir).filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.png')).sort()
    const inputs = pages.flatMap((file, j) => {
      const page = j + 1
      const input = join(dir, file)
      const dims = readFileSync(input)
      const w = dims.readUInt32BE(16)
      const h = dims.readUInt32BE(20)
      return variants.map((variant) => {
        const path = join(dir, `${prefix}-${page}-${variant}.jpg`)
        if (!existsSync(path)) {
          const a = variant === 'phone-a'
          const distortion = a
            ? `0,0 12,8  ${w},0 ${w - 16},1  ${w},${h} ${w - 2},${h - 20}  0,${h} 2,${h - 4}`
            : `0,0 2,14  ${w},0 ${w - 31},0  ${w},${h} ${w - 6},${h - 12}  0,${h} 15,${h - 24}`
          const effects = variant === 'clean' ? [] : [
            '-seed', String(100 * paper + 3 * page + (a ? 1 : 2)),
            '-virtual-pixel', 'white', '-distort', 'Perspective', distortion,
            '(', '-size', `${w}x${h}`, a ? 'gradient:#ffffff-#e7e7e7' : 'gradient:#e0e0e0-#fafafa', ')',
            '-compose', 'Multiply', '-composite', '-background', 'white', '-rotate', a ? '0.8' : '-1.3',
            '-blur', a ? '0x0.46' : '0x0.68', '-attenuate', a ? '0.19' : '0.27', '+noise', 'Gaussian',
          ]
          convert(dir, [input, ...effects, '-strip', '-sampling-factor', '4:2:0', '-quality', variant === 'clean' ? '88' : a ? '72' : '61', path])
        }
        return { paper, page, variant, path }
      })
    })
    const cleanImages = inputs.filter((x) => x.variant === 'clean').map((x) => readFileSync(x.path))
    const scan = join(dir, `paper-${paper}-scan.pdf`)
    if (!existsSync(scan)) writeFileSync(scan, imagePdf(cleanImages), { mode: 0o600 })
    return inputs
  })
}

/** 只嵌 JPEG，生成无文字层的扫描 PDF，供浏览器验收。 */
function imagePdf(images: Buffer[]): Buffer {
  const objects: Buffer[] = []
  const ascii = (s: string) => Buffer.from(s, 'ascii')
  const stream = (dict: string, buf: Buffer) =>
    Buffer.concat([ascii(`<< ${dict} /Length ${buf.length} >>\nstream\n`), buf, ascii('\nendstream')])
  objects.push(ascii('<< /Type /Catalog /Pages 2 0 R >>'))
  objects.push(ascii(`<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`))
  for (const jpeg of images) {
    const { width, height } = vision.jpegSize(jpeg)
    const index = objects.length + 1
    const w = 595
    const h = Math.round(595 * height / width)
    objects.push(ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Scan ${index + 1} 0 R >> >> /Contents ${index + 2} 0 R >>`))
    objects.push(stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, jpeg))
    objects.push(stream('', ascii(`q ${w} 0 0 ${h} 0 0 cm /Scan Do Q`)))
  }
  const chunks = [ascii('%PDF-1.4\n')]
  let offset = chunks[0].length
  const offsets = [0]
  objects.forEach((obj, i) => {
    const chunk = Buffer.concat([ascii(`${i + 1} 0 obj\n`), obj, ascii('\nendobj\n')])
    offsets.push(offset)
    chunks.push(chunk)
    offset += chunk.length
  })
  const entries = offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  chunks.push(ascii(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`))
  return Buffer.concat(chunks)
}
