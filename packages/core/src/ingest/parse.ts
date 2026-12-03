/**
 * parseFile：按文件头（魔数）和扩展名判断类型，分派到各格式解析器，组装 SourceDoc。
 * 文件损坏时不抛异常，返回带 warning 的空文档。
 */
import type { SourceDoc, SourceKind, SourceRole } from '../types.ts'
import { sha256Hex } from './util.ts'
import { parseDocx } from './docx.ts'
import { parsePptx } from './pptx.ts'
import { parsePdf } from './pdf.ts'
import { parseTextLike } from './text.ts'
import { readExamHeader } from './header.ts'
import { DEFAULT_ZIP_LIMITS, ZipLimitError, loadZipChecked, readEntryText } from './zip.ts'

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'heif', 'tif', 'tiff'])
const LEGACY_EXT = new Set(['doc', 'dot', 'ppt', 'pps', 'pot', 'wps', 'dps', 'rtf'])
const TEXT_EXT = new Set(['txt', 'text', 'tex', 'csv', 'log'])
const MD_EXT = new Set(['md', 'markdown', 'mdown'])

function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name)
  return m ? m[1].toLowerCase() : ''
}

function startsWith(buf: Uint8Array, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false
  return bytes.every((b, i) => buf[offset + i] === b)
}

function sniffImage(buf: Uint8Array): boolean {
  return (
    startsWith(buf, [0x89, 0x50, 0x4e, 0x47]) || // PNG
    startsWith(buf, [0xff, 0xd8, 0xff]) || // JPEG
    startsWith(buf, [0x47, 0x49, 0x46, 0x38]) || // GIF
    (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) || // WebP
    startsWith(buf, [0x42, 0x4d]) || // BMP
    (startsWith(buf, [0x66, 0x74, 0x79, 0x70], 4) && /^(heic|heix|mif1|msf1|avif)/.test(String.fromCharCode(...buf.subarray(8, 12)))) // HEIC/AVIF
  )
}

/** 判断文件类型（不完全信任扩展名：改了扩展名的 docx/doc 很常见） */
export async function detectKind(buf: Uint8Array, fileName: string): Promise<SourceKind> {
  const ext = extOf(fileName)
  const head = new TextDecoder('latin1').decode(buf.subarray(0, 1024))
  if (head.includes('%PDF-')) return 'pdf'
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) {
    try {
      const zip = await loadZipChecked(buf)
      const names = Object.keys(zip.files).map((n) => n.toLowerCase())
      if (names.includes('word/document.xml') || names.some((n) => /^word\/document\d*\.xml$/.test(n))) return 'docx'
      if (names.includes('ppt/presentation.xml')) return 'pptx'
      const ct = zip.file('[Content_Types].xml')
      if (ct) {
        const s = await readEntryText(ct, DEFAULT_ZIP_LIMITS, { left: DEFAULT_ZIP_LIMITS.partBytes })
        if (/wordprocessingml\.document\.main/.test(s)) return 'docx'
        if (/presentationml\.(presentation|slideshow|template)\.main/.test(s)) return 'pptx'
      }
    } catch {
      /* 不是合法 zip，往下按扩展名判断 */
    }
    return ext === 'docx' ? 'docx' : ext === 'pptx' ? 'pptx' : 'unsupported'
  }
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    // OLE 复合文档：.doc/.ppt/.wps/.dps；.xls/.et 等不支持
    return LEGACY_EXT.has(ext) || ext === 'docx' || ext === 'pptx' || ext === '' ? 'legacy_office' : 'unsupported'
  }
  if (head.startsWith('{\\rtf')) return 'legacy_office'
  if (sniffImage(buf)) return 'image'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (MD_EXT.has(ext)) return 'md'
  if (TEXT_EXT.has(ext)) return 'txt'
  if (LEGACY_EXT.has(ext)) return 'legacy_office'
  return 'unsupported'
}

function emptyDoc(id: string, fileName: string, kind: SourceKind, role: SourceRole | undefined, warnings: string[]): SourceDoc {
  const doc: SourceDoc = { id, fileName, kind, pages: [], blocks: [], warnings }
  if (role) doc.role = role
  return doc
}

export async function parseFile(buf: Uint8Array, fileName: string, opts: { role?: SourceRole } = {}): Promise<SourceDoc> {
  const id = sha256Hex(buf)
  const kind = await detectKind(buf, fileName)
  const role = opts.role
  try {
    let parts: { blocks: SourceDoc['blocks']; pages: SourceDoc['pages']; warnings: string[]; pageHeaderText?: string }
    switch (kind) {
      case 'docx':
        parts = await parseDocx(buf, id)
        break
      case 'pptx':
        parts = await parsePptx(buf, id)
        break
      case 'pdf':
        parts = await parsePdf(buf, id)
        break
      case 'txt':
      case 'md':
        parts = parseTextLike(buf, id, kind)
        break
      case 'image': {
        const doc = emptyDoc(id, fileName, kind, role, ['照片要让 AI 看图识别'])
        doc.pages = [{ page: 1, text: '', charCount: 0, garbled: false, needsVision: true }]
        doc.blocks = [{ id: `${id}:1:1`, kind: 'image', page: 1, order: 1, text: `![${fileName.replace(/[\[\]]/g, '')}](${fileName})`, from: 'text' }]
        return doc
      }
      case 'legacy_office': {
        const ext = extOf(fileName)
        const slides = /^(ppt|pps|pot|dps)$/.test(ext)
        const target = slides ? 'pptx' : 'docx'
        // 给学生看的：不提转换工具，只说怎么另存
        return emptyDoc(id, fileName, kind, role, [
          `这是旧版 ${slides ? 'PPT' : 'Word'} 文件${ext ? `（.${ext}）` : ''}，读不了。用 ${slides ? 'PowerPoint' : 'Word'} 或 WPS 打开 → 另存为 → 选「.${target}」，再传一次`,
        ])
      }
      default:
        return emptyDoc(id, fileName, 'unsupported', role, [`读不了这种文件（${extOf(fileName) ? '.' + extOf(fileName) : fileName}）。请传 Word、PDF、PPT 或照片`])
    }
    const doc: SourceDoc = { id, fileName, kind, pages: parts.pages, blocks: parts.blocks, warnings: parts.warnings }
    if (role) doc.role = role
    if (role === undefined || role === 'past_paper') {
      // readExamHeader 自己只在卷头范围里找学校、时长等，总分要看全文的大题标题；docx 的页眉放在最前面
      const body = parts.pages.map((p) => p.text).join('\n')
      const header = readExamHeader(parts.pageHeaderText ? `${parts.pageHeaderText}\n${body}` : body)
      if (Object.keys(header).length) doc.header = header
    }
    return doc
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (e instanceof ZipLimitError) return emptyDoc(id, fileName, kind, role, [`文件解压后过大，可能是压缩炸弹：${msg}`])
    return emptyDoc(id, fileName, kind, role, [`文件解析失败（可能已损坏）：${msg}`])
  }
}
