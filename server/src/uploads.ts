/**
 * 上传资料：原件按 sha256 存进 files/，解析后入库。
 * 文件名只当作显示用的字符串存库，从不拿来拼路径；老格式转换时临时文件名由程序自己定。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ingest } from '@exam/core'
import type { SourceDoc, SourceRole } from '@exam/core'
import type { Db } from './db.ts'
import { type SourceInfo, getSource, insertSource, isFileReferenced } from './repo.ts'

/** 显示用文件名：去掉路径部分和控制字符，限长 */
export function safeFileName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  const clean = last.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(-200)
  return clean === '' || clean === '.' || clean === '..' ? 'upload' : clean
}

function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name)
  return m ? m[1].toLowerCase() : ''
}

const LEGACY_EXT = new Set(['doc', 'dot', 'wps', 'rtf', 'ppt', 'pps', 'pot', 'dps'])

/** 原件路径：files/<前两位>/<sha256>（sha256 是程序算出来的十六进制串） */
export function filePath(dataDir: string, sha: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('非法的文件指纹')
  return join(dataDir, 'files', sha.slice(0, 2), sha)
}

export function storeFile(dataDir: string, sha: string, buf: Uint8Array): void {
  const p = filePath(dataDir, sha)
  if (existsSync(p)) return
  mkdirSync(join(dataDir, 'files', sha.slice(0, 2)), { recursive: true })
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, buf)
  renameSync(tmp, p)
}

export function removeFileIfUnused(db: Db, dataDir: string, sha: string): void {
  if (isFileReferenced(db, sha)) return
  try {
    rmSync(filePath(dataDir, sha), { force: true })
  } catch {
    /* 删不掉就留着 */
  }
}

/** 没指定角色时按文件名和卷头猜 */
export function guessRole(fileName: string, doc: SourceDoc): SourceRole {
  const n = fileName
  if (/重点|范围|大纲|考纲|提纲|复习要点|考点/.test(n)) return 'outline'
  if (/试卷|试题|真题|期末|期中|补考|考试|[AB]\s*卷|卷子|样卷|模拟/.test(n)) return 'past_paper'
  const h = doc.header
  if (h && (h.totalScore !== undefined || h.minutes !== undefined || /试|卷/.test(h.title ?? ''))) return 'past_paper'
  if (doc.kind === 'pptx' || /课件|第.{1,4}[章讲节]/.test(n)) return 'slides'
  return 'notes'
}

export interface UploadResult extends SourceInfo {
  duplicate: boolean
}

export interface IngestDeps {
  db: Db
  dataDir: string
  convertLegacy: boolean
  now: () => Date
}

/** 解析一份上传的文件并入库；同一课程里同样内容的文件只存一次 */
export async function ingestUpload(
  deps: IngestDeps,
  courseId: string,
  rawName: string,
  buf: Uint8Array,
  role?: SourceRole,
): Promise<UploadResult> {
  const fileName = safeFileName(rawName)
  const sha = ingest.sha256Hex(buf)
  const existing = getSource(deps.db, courseId, sha)
  if (existing) return { ...existing, duplicate: true }

  storeFile(deps.dataDir, sha, buf)
  let doc: SourceDoc
  let converted = false
  const kind = await ingest.detectKind(buf, fileName)
  if (kind === 'legacy_office' && deps.convertLegacy) {
    const conv = await convertLegacy(deps.dataDir, fileName, buf, role)
    if (conv) {
      doc = conv
      converted = true
    } else {
      doc = await parse(buf, fileName, role)
    }
  } else {
    doc = await parse(buf, fileName, role)
  }
  // 块 id 的前缀是来源指纹；转换过的文件要换回原件的 sha256
  const oldId = doc.id
  if (oldId !== sha) {
    doc.blocks = doc.blocks.map((b) => (b.id.startsWith(`${oldId}:`) ? { ...b, id: sha + b.id.slice(oldId.length) } : b))
  }
  doc.id = sha
  doc.fileName = fileName
  doc.role = role ?? guessRole(fileName, doc)
  if (doc.role !== 'past_paper') delete doc.header
  try {
    insertSource(deps.db, courseId, doc, { size: buf.byteLength, converted, at: deps.now().toISOString() })
  } catch (e) {
    // 同一份文件的两个上传请求并发时，后到的那个撞主键：当作重复
    const raced = getSource(deps.db, courseId, sha)
    if (raced) return { ...raced, duplicate: true }
    throw e
  }
  return { ...getSource(deps.db, courseId, sha)!, duplicate: false }
}

async function parse(buf: Uint8Array, fileName: string, role?: SourceRole): Promise<SourceDoc> {
  // 没指定角色时按往年卷读卷头，之后再按文件名和卷头猜角色
  return role ? ingest.parseFile(buf, fileName, { role }) : ingest.parseFile(buf, fileName)
}

/**
 * 老格式：在临时目录里写成 input.<扩展名>（扩展名来自白名单），调用 LibreOffice 转换后解析。
 * 没有 LibreOffice 或转换失败返回 null。
 */
async function convertLegacy(dataDir: string, fileName: string, buf: Uint8Array, role?: SourceRole): Promise<SourceDoc | null> {
  const ext = extOf(fileName)
  if (!LEGACY_EXT.has(ext) || !ingest.findSoffice()) return null
  const tmpRoot = join(dataDir, 'tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const dir = mkdtempSync(join(tmpRoot, 'conv-'))
  try {
    const input = join(dir, `input.${ext}`)
    writeFileSync(input, buf)
    const out = await ingest.convertLegacyOffice(input, join(dir, 'out'), { timeoutMs: 120_000 })
    if (!out) return null
    const convBuf = new Uint8Array(readFileSync(out))
    const newExt = /\.pptx$/i.test(out) ? 'pptx' : 'docx'
    const newName = fileName.replace(/\.[^.]+$/, `.${newExt}`)
    const doc = await parse(convBuf, newName, role)
    doc.warnings = [`原件是老格式（.${ext}），已用本机 LibreOffice 转成 .${newExt} 后解析，版式和公式可能有出入`, ...doc.warnings]
    return doc
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
