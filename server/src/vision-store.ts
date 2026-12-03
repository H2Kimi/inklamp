/** 页面底稿、识别状态和学生覆盖层的存取。 */
import { ingest, vision } from '@exam/core'
import { inlineImageWarning, parsePdf } from '@exam/core/ingest/pdf.ts'
import type { ExamHeader, LlmClient, SourceDoc, VisionDifference } from '@exam/core'
import { all, type Db, fromJson, get, run, toJson, tx } from './db.ts'
import { ApiError } from './errors.ts'
import { getPages, getSource, type PageWithBlocks, type SourceInfo } from './repo.ts'
import type { AppContext } from './context.ts'

/** 同一份旧 PDF 再上传时只补标记，保留已识别的页和学生的改稿。 */
export async function refreshPdfFormulaPages(ctx: AppContext, source: SourceInfo, buf: Uint8Array): Promise<SourceInfo> {
  if (source.kind !== 'pdf' || !source.pageCount || source.visionTextOnly || source.warnings.some(w => w.includes('文字里夹着小图'))) return source
  const { inlineImagePages } = await parsePdf(buf, source.id)
  if (!inlineImagePages.length) return source
  const { db } = ctx
  const { courseId, id } = source
  if (ctx.jobs.activeJobFor(courseId)) throw new ApiError(409, '等分析结束后再添加资料')
  const current = getSource(db, courseId, id)
  if (!current) throw new ApiError(404, '这份资料已经删除')
  if (current.visionTextOnly) return current
  const warning = inlineImageWarning(inlineImagePages)
  tx(db, () => {
    for (const p of inlineImagePages) {
      run(db, `UPDATE pages SET needs_vision = 1, math_heavy = 1 WHERE course_id = ? AND source_id = ? AND page = ?
        AND NOT EXISTS (SELECT 1 FROM vision_pages v WHERE v.course_id = pages.course_id
          AND v.source_id = pages.source_id AND v.page = pages.page AND v.result_json IS NOT NULL)`, courseId, id, p)
    }
    if (!current.warnings.includes(warning)) run(db, 'UPDATE sources SET warnings_json = ? WHERE course_id = ? AND id = ?',
      toJson([...current.warnings, warning]), courseId, id)
  })
  return getSource(db, courseId, id)!
}

interface PageAsset {
  page: number
  original_sha: string | null
  image_sha: string | null
  width: number | null
  height: number | null
  jpeg: Uint8Array | null
}

export function getPageAsset(db: Db, courseId: string, sourceId: string, page: number): PageAsset | undefined {
  return get<PageAsset>(db, `SELECT page, original_sha, image_sha, width, height, jpeg
    FROM vision_pages WHERE course_id = ? AND source_id = ? AND page = ?`, courseId, sourceId, page)
}

export function originalVisionFiles(db: Db, courseId: string, sourceId?: string): string[] {
  const rows = sourceId === undefined
    ? all<{ original_sha: string }>(db, 'SELECT DISTINCT original_sha FROM vision_pages WHERE course_id = ? AND original_sha IS NOT NULL', courseId)
    : all<{ original_sha: string }>(db, 'SELECT DISTINCT original_sha FROM vision_pages WHERE course_id = ? AND source_id = ? AND original_sha IS NOT NULL', courseId, sourceId)
  return rows.map((r) => r.original_sha)
}

export interface PreparedImage {
  jpeg: Uint8Array
  sha: string
  width: number
  height: number
}

export function prepareImage(jpeg: Uint8Array): PreparedImage {
  if (jpeg.byteLength > vision.MAX_VISION_IMAGE_BYTES) throw new ApiError(413, '每张页面图最多 2 MB')
  let size: { width: number; height: number }
  try {
    size = vision.jpegSize(jpeg)
  } catch {
    throw new ApiError(400, '页面图不是有效的 JPEG')
  }
  if (Math.max(size.width, size.height) > 2048) throw new ApiError(400, '页面图的长边最多 2048 像素')
  return { ...size, jpeg, sha: ingest.sha256Hex(jpeg) }
}

export function attachPageImage(
  db: Db, courseId: string, sourceId: string, page: number, image: PreparedImage, originalSha?: string,
): void {
  run(db, `INSERT INTO vision_pages (course_id, source_id, page, original_sha, image_sha, jpeg, width, height)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(course_id, source_id, page) DO NOTHING`,
  courseId, sourceId, page, originalSha ?? null, image.sha, image.jpeg, image.width, image.height)
}

interface StoredResult {
  header: ExamHeader
  compared: boolean
  differences: VisionDifference[]
}

export function refreshVisionHeader(db: Db, courseId: string, sourceId: string): boolean {
  const source = get<{ role: string; text_header_json: string | null; header_json: string | null }>(
    db, 'SELECT role, text_header_json, header_json FROM sources WHERE course_id = ? AND id = ?', courseId, sourceId,
  )
  if (source?.role !== 'past_paper') return false
  const pages = all<{ text: string; result_json: string | null }>(db,
    `SELECT COALESCE(v.override_text,p.text) AS text, v.result_json
       FROM pages p LEFT JOIN vision_pages v USING(course_id,source_id,page)
      WHERE p.course_id = ? AND p.source_id = ? ORDER BY p.page`, courseId, sourceId)
  let header = fromJson<ExamHeader>(source.text_header_json, {})
  for (const p of pages.slice().reverse()) {
    if (p.result_json) header = { ...header, ...fromJson<StoredResult>(p.result_json, { header: {}, compared: false, differences: [] }).header }
  }
  const read = ingest.readExamHeader(pages.map((p) => p.text).join('\n'))
  header = { ...header, ...read }
  const value = Object.keys(header).length ? toJson(header) : null
  if (value === source.header_json) return false
  run(db, 'UPDATE sources SET header_json = ? WHERE course_id = ? AND id = ?', value, courseId, sourceId)
  return true
}

function markVisionDirty(db: Db, courseId: string, sourceId: string): void {
  run(db, 'UPDATE sources SET vision_dirty = 1 WHERE course_id = ? AND id = ?', courseId, sourceId)
}

export function saveVisionPage(
  db: Db, courseId: string, sourceId: string, page: PageWithBlocks, primary: vision.VisionTranscript, secondary?: vision.VisionTranscript,
): number {
  const doc: SourceDoc = { id: sourceId, fileName: '', kind: 'image', warnings: [], pages: [{ ...page }], blocks: [] }
  const differences = vision.applyVisionPage(doc, page.page, primary.text, secondary?.text)
  const revised = doc.pages[0]
  const result: StoredResult = { header: primary.header, compared: secondary !== undefined, differences }
  tx(db, () => {
    // 页图一旦附上就固定；重新识别只替换模型底稿，改稿和基于改稿的确认继续生效。
    const keepConfirmation = page.vision?.baseText !== undefined || page.text === primary.text
    run(db, `UPDATE vision_pages SET result_json = ?, revision = revision + 1,
       confirmed = CASE WHEN ? THEN confirmed ELSE 0 END WHERE course_id = ? AND source_id = ? AND page = ?`,
    toJson(result), keepConfirmation ? 1 : 0, courseId, sourceId, page.page)
    run(db, `UPDATE pages SET text = ?, char_count = ?, garbled = 0, needs_vision = 0, blocks_json = ?
      WHERE course_id = ? AND source_id = ? AND page = ?`,
    revised.text, revised.charCount, toJson(doc.blocks), courseId, sourceId, page.page)
    const headerChanged = refreshVisionHeader(db, courseId, sourceId)
    if (headerChanged || !page.vision?.recognized || (page.vision.baseText === undefined && page.text !== primary.text)) {
      markVisionDirty(db, courseId, sourceId)
    }
  })
  return differences.length
}

export function reviewVisionPage(
  db: Db, courseId: string, sourceId: string, page: PageWithBlocks, review: { revision: number; text?: string; confirmed: boolean },
): PageWithBlocks {
  if (!page.vision?.recognized) throw new ApiError(409, '这一页还没识别')
  if (review.revision !== page.vision.revision) throw new ApiError(409, '这一页已经更新，刷新后再核对')
  const changed = review.text !== undefined && review.text !== page.text
  tx(db, () => {
    const result = run(db, `UPDATE vision_pages SET override_text = COALESCE(?, override_text), confirmed = ?, revision = revision + 1
      WHERE course_id = ? AND source_id = ? AND page = ? AND revision = ?`,
    changed ? review.text! : null, review.confirmed ? 1 : 0, courseId, sourceId, page.page, review.revision)
    if (!result.changes) throw new ApiError(409, '这一页已经更新，刷新后再核对')
    if (changed) {
      markVisionDirty(db, courseId, sourceId)
      refreshVisionHeader(db, courseId, sourceId)
    }
  })
  return getPages(db, courseId, sourceId).find((p) => p.page === page.page)!
}

export async function recognizeStoredPage(
  db: Db, llm: LlmClient, courseId: string, sourceId: string, pageNo: number, double: boolean,
): Promise<{ page: number; differences: number; compared: boolean; costYuan: number; cached: boolean }> {
  const source = getSource(db, courseId, sourceId)
  const page = getPages(db, courseId, sourceId).find((p) => p.page === pageNo)
  const asset = getPageAsset(db, courseId, sourceId, pageNo)
  if (!source || !page || !asset?.jpeg) throw new Error('页面图不存在，请重新准备这份资料')
  const first = await vision.recognizePage(llm, asset.jpeg)
  const second = double && (page.mathHeavy || vision.hasPageFormula(first.data.text))
    ? await vision.recognizePage(llm, asset.jpeg, 2)
    : undefined
  const n = saveVisionPage(db, courseId, sourceId, page, first.data, second?.data)
  return { page: pageNo, differences: n, compared: !!second, costYuan: first.costYuan + (second?.costYuan ?? 0), cached: first.cached && (second?.cached ?? true) }
}
