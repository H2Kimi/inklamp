/**
 * OOXML 包（docx/pptx 都是 zip）读取：部件、关系（.rels）、路径解析。
 *
 * 压缩炸弹防护：上传的 docx/pptx 来自用户，几百 KB 的文件可以解压出几百 MB 的 XML。
 * 三道关：打开前按 zip 尾部目录记录查条目数；读部件前查声明的解压大小；
 * 解压时边读边计数（声明值可以造假）。单个部件和整包分别设上限，超限抛 ZipLimitError，
 * parseFile 把它转成 warning。
 */
import JSZip from 'jszip'
import { parseXml, kids, child, type XElement } from './xml.ts'

export interface ZipLimits {
  /** 包内条目数上限 */
  maxEntries: number
  /** 单个部件解压后的字节上限 */
  partBytes: number
  /** 本次解析读过的部件合计字节上限 */
  totalBytes: number
}

/** 默认上限。Word 公式嵌入件和正文共用总额度，预览图片不解压。 */
export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 10_000,
  partBytes: 20 * 1024 * 1024,
  totalBytes: 100 * 1024 * 1024,
}

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipLimitError'
  }
}

const MB = (n: number) => `${Math.round(n / 1024 / 1024)} MB`

/**
 * 从 zip 尾部的目录结束记录（EOCD）读条目总数；不是 zip 或读不到返回 null。
 * jszip 读中央目录时会核对条目数，EOCD 里的数字造假会直接报错，所以这里先查它就够了。
 */
export function zipEntryCount(buf: Uint8Array): number | null {
  const min = Math.max(0, buf.length - 22 - 0xffff)
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      return buf[i + 10] | (buf[i + 11] << 8)
    }
  }
  return null
}

/** 打开 zip 前先查条目数（0xFFFF 表示 zip64，正常的 docx/pptx 用不到，一律当作太多） */
export async function loadZipChecked(buf: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<JSZip> {
  const n = zipEntryCount(buf)
  if (n !== null && (n === 0xffff || n > limits.maxEntries)) throw new ZipLimitError(`压缩包里的条目太多（超过 ${limits.maxEntries} 个），已拒绝解析`)
  const zip = await JSZip.loadAsync(buf, { createFolders: false })
  if (Object.keys(zip.files).length > limits.maxEntries) throw new ZipLimitError(`压缩包里的条目太多（超过 ${limits.maxEntries} 个），已拒绝解析`)
  return zip
}

/** 声明的解压大小（jszip 没把 _data 写进类型声明） */
function declaredSize(file: JSZip.JSZipObject): number | undefined {
  const v = (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
  return typeof v === 'number' ? v : undefined
}

/**
 * 有上限地读出一个条目：先查声明大小，再边解压边计数。
 * budget 是整包共享的剩余额度（会被扣减）。
 */
export function readEntryCapped(file: JSZip.JSZipObject, limits: ZipLimits, budget: { left: number }): Promise<Uint8Array> {
  const cap = limits.partBytes
  const declared = declaredSize(file)
  if (declared !== undefined && declared > cap) {
    return Promise.reject(new ZipLimitError(`${file.name} 解压后太大（超过 ${MB(cap)}），已拒绝解析`))
  }
  if (declared !== undefined && declared > budget.left) {
    return Promise.reject(new ZipLimitError(`文件解压后总大小超过 ${MB(limits.totalBytes)}，已拒绝解析`))
  }
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let size = 0
    let done = false
    // internalStream 在运行时存在，但没写进 jszip 的类型声明
    const helper = (file as unknown as { internalStream(t: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array')
    const stop = (err: Error) => {
      if (done) return
      done = true
      try {
        helper.pause()
      } catch {
        /* 已经停了 */
      }
      reject(err)
    }
    helper.on('data', (chunk: Uint8Array) => {
      if (done) return
      size += chunk.byteLength
      budget.left -= chunk.byteLength
      if (size > cap) return stop(new ZipLimitError(`${file.name} 解压后太大（超过 ${MB(cap)}），已拒绝解析`))
      if (budget.left < 0) return stop(new ZipLimitError(`文件解压后总大小超过 ${MB(limits.totalBytes)}，已拒绝解析`))
      chunks.push(chunk)
    })
    helper.on('error', (e: Error) => stop(e))
    helper.on('end', () => {
      if (done) return
      done = true
      const out = new Uint8Array(size)
      let off = 0
      for (const c of chunks) {
        out.set(c, off)
        off += c.byteLength
      }
      resolve(out)
    })
    helper.resume()
  })
}

const utf8 = new TextDecoder('utf-8')

/** 有上限地读出一个文本条目（UTF-8，去掉 BOM） */
export async function readEntryText(file: JSZip.JSZipObject, limits: ZipLimits, budget: { left: number }): Promise<string> {
  return utf8.decode(await readEntryCapped(file, limits, budget))
}

export interface Rel {
  id: string
  type: string // 关系类型 URI 的最后一段，例如 'image'、'notesSlide'、'officeDocument'
  target: string // 已解析成包内绝对路径（不带开头的 /）；外部链接保持原样
  external: boolean
}

/** 把相对目标解析成包内路径 */
export function resolvePartPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = (baseDir ? baseDir.split('/') : []).filter(Boolean)
  for (const seg of target.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

export class OoxmlPackage {
  readonly zip: JSZip
  readonly limits: ZipLimits
  private readonly lowerIndex = new Map<string, string>()
  /** 整包剩余的解压额度；同一部件重复读取会走缓存，不重复扣 */
  private readonly budget: { left: number }
  private readonly textCache = new Map<string, string>()

  constructor(zip: JSZip, limits: ZipLimits = DEFAULT_ZIP_LIMITS) {
    this.zip = zip
    this.limits = limits
    this.budget = { left: limits.totalBytes }
    for (const name of Object.keys(zip.files)) this.lowerIndex.set(name.toLowerCase().replace(/\\/g, '/'), name)
  }

  static async open(buf: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<OoxmlPackage> {
    const zip = await loadZipChecked(buf, limits)
    return new OoxmlPackage(zip, limits)
  }

  /** 包内路径（大小写不敏感、兼容反斜杠） */
  private realName(path: string): string | undefined {
    const p = path.replace(/^\//, '')
    if (this.zip.files[p] && !this.zip.files[p].dir) return p
    return this.lowerIndex.get(p.toLowerCase())
  }

  has(path: string): boolean {
    return this.realName(path) !== undefined
  }

  /** 二进制嵌入件与 XML 共用解压额度；明显超过用途上限的部件直接略过。 */
  async bytes(path: string, maxBytes: number): Promise<Uint8Array | null> {
    const name = this.realName(path)
    if (!name) return null
    const file = this.zip.files[name]
    if (file.dir || (declaredSize(file) ?? 0) > maxBytes) return null
    const limits = { ...this.limits, partBytes: Math.min(maxBytes, this.limits.partBytes) }
    return readEntryCapped(file, limits, this.budget)
  }

  async text(path: string): Promise<string | null> {
    const name = this.realName(path)
    if (!name) return null
    const hit = this.textCache.get(name)
    if (hit !== undefined) return hit
    const s = await readEntryText(this.zip.files[name], this.limits, this.budget)
    this.textCache.set(name, s)
    return s
  }

  async xml(path: string): Promise<XElement | null> {
    const s = await this.text(path)
    return s === null ? null : parseXml(s)
  }

  /** 读某个部件的关系表：word/document.xml → word/_rels/document.xml.rels */
  async rels(partPath: string): Promise<Map<string, Rel>> {
    const dir = dirOf(partPath)
    const file = partPath.slice(dir.length ? dir.length + 1 : 0)
    const relsPath = `${dir ? dir + '/' : ''}_rels/${file}.rels`
    const map = new Map<string, Rel>()
    const doc = await this.xml(relsPath)
    if (!doc) return map
    const root = child(doc, 'pr:Relationships') ?? kids(doc)[0]
    for (const r of kids(root)) {
      if (!r.name.endsWith('Relationship')) continue
      const id = r.attrs.Id ?? ''
      const typeUri = r.attrs.Type ?? ''
      const external = (r.attrs.TargetMode ?? '').toLowerCase() === 'external'
      const rawTarget = r.attrs.Target ?? ''
      map.set(id, {
        id,
        type: typeUri.slice(typeUri.lastIndexOf('/') + 1),
        target: external ? rawTarget : resolvePartPath(dir, rawTarget),
        external,
      })
    }
    return map
  }

  /** 主文档部件路径（_rels/.rels 里的 officeDocument） */
  async mainPart(fallback: string): Promise<string> {
    const rels = await this.rels('')
    for (const r of rels.values()) if (r.type === 'officeDocument' && !r.external) return r.target
    return fallback
  }
}
