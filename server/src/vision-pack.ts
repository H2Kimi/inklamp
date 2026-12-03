/**
 * 课程包里的识别页（vision-pages.jsonl）：只带角色为「往年卷」的资料的生效文字和核对状态，导入后以无原件的资料显示。
 * 笔记、课件、提纲的识别文字不进包：课程包是发给同学的，这些页照抄了学生自己写的内容。
 * 往年卷的题目本来就在 questions.jsonl 里；带上整页文字是为了导入后能看原文、保留「未核对」标记。
 */
import { ingest, vision } from '@exam/core'
import type { SourceDoc } from '@exam/core'
import { z } from 'zod'
import { all, type Db, run, toJson } from './db.ts'
import { ApiError } from './errors.ts'
import { getPages, insertSource, listSources } from './repo.ts'

export const VISION_PACK_FILE = 'vision-pages.jsonl'

export const VisionPackPageSchema = z.object({
  sourceId: z.string().regex(/^[a-f0-9]{64}$/),
  page: z.number().int().positive().max(100_000),
  text: z.string().max(vision.MAX_VISION_TEXT),
  confirmed: z.boolean(),
}).superRefine(({ text }, ctx) => {
  try {
    vision.validateVisionText(text, true)
  } catch {
    ctx.addIssue({ code: 'custom', message: '识别页文字格式不对' })
  }
})

type PackPage = z.infer<typeof VisionPackPageSchema>
interface PackVisionSource {
  id: string
  kind: string
  role?: SourceDoc['role']
  size: number
}

export function packVisionPages(db: Db, courseId: string): PackPage[] {
  const pastPapers = new Set(listSources(db, courseId).filter((s) => s.role === 'past_paper').map((s) => s.id))
  const sources = all<{ source_id: string }>(db,
    'SELECT DISTINCT source_id FROM vision_pages WHERE course_id = ? AND result_json IS NOT NULL ORDER BY source_id', courseId)
    .filter(({ source_id }) => pastPapers.has(source_id))
  return sources.flatMap(({ source_id }) => getPages(db, courseId, source_id).flatMap((p) => p.vision?.recognized
    ? [{ sourceId: source_id, page: p.page, text: p.text, confirmed: p.vision.confirmed }] : [],
  ))
}

export function groupVisionPages(rows: PackPage[], sources: PackVisionSource[]) {
  const bySource = new Map(sources.map((s) => [s.id, s]))
  const groups = new Map<string, { source: PackVisionSource; pages: Map<number, PackPage> }>()
  for (const row of rows) {
    const source = bySource.get(row.sourceId)
    if (!source || !['image', 'pdf'].includes(source.kind)) throw new ApiError(400, '课程包的识别页指向无效的资料')
    const group = groups.get(source.id) ?? { source, pages: new Map<number, PackPage>() }
    if (group.pages.has(row.page)) throw new ApiError(400, '课程包有重复的识别页')
    group.pages.set(row.page, row)
    groups.set(source.id, group)
  }
  return [...groups.values()]
}

export function importVisionPages(db: Db, courseId: string, groups: ReturnType<typeof groupVisionPages>, at: string): void {
  let n = listSources(db, courseId).length
  for (const { source, pages } of groups) {
    const rows = [...pages.values()].sort((a, b) => a.page - b.page)
    const doc: SourceDoc = {
      id: source.id, fileName: `识别资料 ${++n}`, kind: source.kind === 'pdf' ? 'pdf' : 'image', role: source.role,
      warnings: [], pages: rows.map((p) => ({ page: p.page, text: '', charCount: 0, garbled: false, needsVision: false })), blocks: [],
    }
    for (const p of rows) vision.applyVisionPage(doc, p.page, p.text)
    if (doc.role === 'past_paper') doc.header = ingest.readExamHeader(rows.map((p) => p.text).join('\n'))
    insertSource(db, courseId, doc, { size: source.size, converted: false, at })
    run(db, 'UPDATE sources SET vision_text_only = 1 WHERE course_id = ? AND id = ?', courseId, doc.id)
    for (const p of rows) {
      run(db, 'INSERT INTO vision_pages (course_id, source_id, page, result_json, confirmed) VALUES (?, ?, ?, ?, ?)',
        courseId, doc.id, p.page, toJson({ header: {}, compared: false, differences: [] }), p.confirmed ? 1 : 0)
    }
  }
}
