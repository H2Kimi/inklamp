/**
 * 公共课包：自编的高数、线代、概率论、近代史课程包，一键导入就能上课和练习。
 * - 包放在 server/assets/public-courses/<id>.cpack（scripts/public-courses/build.ts 生成，全部自编）。
 *   便携包和 App 把 server/assets/ 整个带上（和 server/src/ 同级，这里按相对路径找），没带上时列表是空的。
 * - 导入：读包（复用 ../pack.ts 的 readPack 做校验和防护），自己写库，不走普通的课程包导入：
 *   - 题目按资料习题存（papers.kind = 'exercises'，没有对应的资料行），课程依据记为 materials（「没有往年卷」）；
 *   - 分层按包里的估计：重点 = 资料课程的默认（习题不少于 2 道就是重点），必考和了解各记一条 set_tier 修正
 *     （M2-D 的资料分层里，习题不少于 2 道的知识点至少是重点，「了解」只能靠修正表达），修正的序号记在课程标记里；
 *   - 答案和思路存进 meta（solutions.ts 的格式），没 Key 也能看着自评；按要点判分的题的参考答案存进 qgen_keys，
 *     模拟冲刺不用再花钱配答案；
 *   - 课程表和分段计划直接导入（考点指纹按导入后的生效视图现算，所以不会显示「考点有变化」）。
 * - 课程标记：course.pack.publicCourse = { id, version, name, note, tierSeqs }，前端据此标「公共课包」。
 *   一门公共课只导入一次：已经导入过就返回它（删了能再导入）。
 * - 和老师资料合并：学生再上传老师的资料走现有的增量分析（M2-D）。老师资料给某个知识点标了必考 / 不考 / 重点时，
 *   包里那条分层修正让位（reconcileTeacherTiers，挂在分析任务的「排课程表」一步前面，见 hooks.ts）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { tutor } from '@exam/core'
import type { ExamPoint, Override, PackManifest } from '@exam/core'
import type { AppContext } from '../context.ts'
import { get, run, toJson, tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { effectiveView, syncMastery } from '../analysis.ts'
import { readPack } from '../pack.ts'
import {
  type Course, addOverride, analysisSourceStamp, deleteOverride, getCourse, insertAssignment, insertCourse, insertPoint, listCourses,
  listOverrides, listSources, loadBasePoints, saveAnalysis, savePaper, setMeta,
} from '../repo.ts'
import { savePlan, saveSyllabus } from '../lessons/store.ts'
import { solutionKey } from '../solutions.ts'
import { upsertKey } from '../qgen/store.ts'
import { PUBLIC_COURSE_FILE, PUBLIC_FILE_MAX_BYTES, PUBLIC_SOURCE, type PublicCourseFile, PublicCourseFileSchema } from './format.ts'
import { readScripts, saveScripts } from './scripts.ts'

export { PUBLIC_COURSE_FILE, PUBLIC_SOURCE }

/** 公共课包的目录：server/assets/public-courses/（和 server/src/ 同级） */
export const PUBLIC_DIR = resolve(import.meta.dirname, '../../assets/public-courses')

/** 课程上的公共课标记（在 course.pack.publicCourse 里） */
export interface PublicMark {
  id: string
  version: number
  name: string
  /** 「按常见考法估计，以你们的教材和老师为准」 */
  note: string
  /** 导入时按包里的分层记的 set_tier 修正的序号（老师资料给了分层时让位） */
  tierSeqs: number[]
  mockPaperIds?: string[]
}

export function publicMark(c: Pick<Course, 'pack'>): PublicMark | null {
  const m = (c.pack as (PackManifest & { publicCourse?: unknown }) | undefined)?.publicCourse
  if (!m || typeof m !== 'object') return null
  const x = m as Partial<PublicMark>
  return typeof x.id === 'string' && typeof x.version === 'number' && typeof x.name === 'string'
    ? { id: x.id, version: x.version, name: x.name, note: typeof x.note === 'string' ? x.note : '', mockPaperIds: Array.isArray(x.mockPaperIds) ? x.mockPaperIds.filter((id) => typeof id === 'string') : undefined, tierSeqs: Array.isArray(x.tierSeqs) ? x.tierSeqs.filter(Number.isInteger) : [] }
    : null
}

/** 已经导入的这门公共课（最早导入的一门）；没有为 undefined */
export function findPublicCourse(ctx: AppContext, id: string): Course | undefined {
  return listCourses(ctx.db).find((c) => publicMark(c)?.id === id)
}

/* ============================== 读包 ============================== */

/** 读包里的 public-course.json（声明大小和实际大小都查） */
export async function readPublicFile(bytes: Uint8Array): Promise<PublicCourseFile> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: true, createFolders: false })
  } catch {
    throw new ApiError(500, '公共课包的文件坏了')
  }
  const f = zip.file(PUBLIC_COURSE_FILE)
  const declared = (f as unknown as { _data?: { uncompressedSize?: number } } | null)?._data?.uncompressedSize
  if (!f || (typeof declared === 'number' && declared > PUBLIC_FILE_MAX_BYTES)) throw new ApiError(500, '公共课包的文件坏了')
  const text = await f.async('string')
  if (text.length > PUBLIC_FILE_MAX_BYTES) throw new ApiError(500, '公共课包的文件坏了')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ApiError(500, '公共课包的文件坏了')
  }
  const parsed = PublicCourseFileSchema.safeParse(raw)
  if (!parsed.success) throw new ApiError(500, '公共课包的文件坏了')
  return parsed.data
}

/** 列表里一门课的样子 */
export interface PublicCourseInfo {
  id: string
  version: number
  name: string
  intro: string
  note: string
  chapters: number
  chapterTitles: string[]
  points: number
  questions: number
  lessons: number
  /** 包文件大小（字节） */
  bytes: number
}

interface CatalogEntry {
  info: PublicCourseInfo
  path: string
  stamp: string
}

const catalogCache = new Map<string, CatalogEntry>()

async function entryOf(path: string, id: string): Promise<CatalogEntry | null> {
  const st = statSync(path)
  const stamp = `${st.size}:${st.mtimeMs}`
  const hit = catalogCache.get(path)
  if (hit && hit.stamp === stamp) return hit
  try {
    const bytes = new Uint8Array(readFileSync(path))
    const file = await readPublicFile(bytes)
    if (file.id !== id) return null
    const zip = await JSZip.loadAsync(bytes)
    const lines = async (name: string) => ((await zip.file(name)?.async('string')) ?? '').split('\n').filter((l) => l.trim()).length
    const syl = await zip.file('syllabus.json')?.async('string')
    const lessons = syl ? (JSON.parse(syl) as { chapters: { lessons: unknown[] }[] }).chapters.reduce((n, c) => n + c.lessons.length, 0) : 0
    const entry: CatalogEntry = {
      path,
      stamp,
      info: {
        id: file.id,
        version: file.version,
        name: file.name,
        intro: file.intro,
        note: file.note,
        chapters: file.chapters.length,
        chapterTitles: file.chapters.map((c) => c.title),
        points: Object.keys(file.points).length,
        questions: await lines('questions.jsonl'),
        lessons,
        bytes: st.size,
      },
    }
    catalogCache.set(path, entry)
    return entry
  } catch {
    return null
  }
}

/** 这个版本带的公共课包（按文件名排；坏的包不列） */
export async function publicCatalog(dir = PUBLIC_DIR): Promise<CatalogEntry[]> {
  if (!existsSync(dir)) return []
  const names = readdirSync(dir).filter((n) => /^[a-z0-9][a-z0-9-]{1,39}\.cpack$/.test(n)).sort()
  const out: CatalogEntry[] = []
  for (const n of names) {
    const e = await entryOf(join(dir, n), n.slice(0, -'.cpack'.length))
    if (e) out.push(e)
  }
  return out.sort((a, b) => ORDER.indexOf(a.info.id) - ORDER.indexOf(b.info.id) || a.info.id.localeCompare(b.info.id))
}

/** 列表顺序：理工在前，思政在后（不在表里的排最后） */
const ORDER = ['calculus-1', 'calculus-2', 'linear-algebra', 'probability', 'physics-1', 'modern-history']

/* ============================== 导入 ============================== */

export interface PublicImportOptions {
  name?: string
  examAt?: string
  base: Course['base']
}

export interface PublicImportCounts {
  chapters: number
  points: number
  questions: number
  lessons: number
  plans: number
}

export interface PublicImport {
  course: Course
  created: boolean
  counts?: PublicImportCounts
}

const inflight = new WeakMap<AppContext, Map<string, Promise<PublicImport>>>()

/** 导入一门公共课；已经导入过就直接返回那一门。同一门课同时点两次只导入一次 */
export async function importPublicCourse(ctx: AppContext, id: string, opts: PublicImportOptions, dir = PUBLIC_DIR): Promise<PublicImport> {
  let m = inflight.get(ctx)
  if (!m) inflight.set(ctx, (m = new Map()))
  const running = m.get(id)
  if (running) return running
  const p = doImport(ctx, id, opts, dir).finally(() => m.delete(id))
  m.set(id, p)
  return p
}

const ZERO_STATS: ExamPoint['stats'] = { papersHit: 0, papersTotal: 0, totalScore: 0, avgScorePerPaper: 0, responseTypes: [] }

async function doImport(ctx: AppContext, id: string, opts: PublicImportOptions, dir: string): Promise<PublicImport> {
  const existing = findPublicCourse(ctx, id)
  if (existing && get(ctx.db, 'SELECT 1 FROM lesson_scripts WHERE course_id=? LIMIT 1', existing.id)) return { course: existing, created: false }
  const entry = (await publicCatalog(dir)).find((e) => e.info.id === id)
  if (existing && !entry) return { course: existing, created: false }
  if (!entry) throw new ApiError(404, '没有这门公共课')
  const bytes = new Uint8Array(readFileSync(entry.path))
  const pack = await readPack(bytes, ctx.config.limits)
  const file = await readPublicFile(bytes)
  checkConsistent(pack, file)
  const scripts = await readScripts(bytes, id, pack.lessons ? { version: 1, chapters: pack.lessons.syllabus.chapters } : undefined, pack.lessons?.plans ?? [])
  if (existing) {
    tx(ctx.db, () => saveScripts(ctx.db, existing.id, scripts))
    return { course: existing, created: false }
  }

  const { db } = ctx
  const at = ctx.now().toISOString()
  const course: Course = {
    id: randomUUID(),
    name: opts.name?.trim() || file.name,
    examAt: opts.examAt ?? null,
    base: opts.base,
    passOnly: false,
    weight: 1,
    origin: 'pack',
    pack: pack.manifest,
    createdAt: at,
    updatedAt: at,
  }
  const questions = pack.papers.flatMap((p) => p.questions)
  const byId = new Map(pack.points.map((p) => [p.id, p]))
  // 章节顺序就是考点的顺序（考点页、练习页按它排同层的知识点）
  const ordered = [...new Set([...file.chapters.flatMap((c) => c.pointIds), ...pack.points.map((p) => p.id)])].map((pid) => byId.get(pid)!)
  let counts: PublicImportCounts = { chapters: file.chapters.length, points: ordered.length, questions: questions.length, lessons: 0, plans: 0 }

  tx(db, () => {
    insertCourse(db, course)
    saveScripts(db, course.id, scripts)
    for (const p of pack.papers) savePaper(db, course.id, { ...p, kind: 'unknown', sourceRole: 'exercises' }, at)
    const tierSeqs: number[] = []
    for (const p of ordered) {
      const meta = file.points[p.id]
      insertPoint(db, course.id, { ...p, origin: 'pack', tier: meta.tier, stats: ZERO_STATS, slideRefs: [], ...(meta.description ? { description: meta.description } : {}) }, at)
      for (const q of p.questionIds) insertAssignment(db, course.id, q, p.id)
      if (meta.tier !== 'key') tierSeqs.push(addOverride(db, course.id, { op: 'set_tier', pointId: p.id, tier: meta.tier }, at))
    }
    const mark: PublicMark = { id: file.id, version: file.version, name: file.name, note: file.note, tierSeqs, mockPaperIds: file.mockPaperIds }
    course.pack = { ...pack.manifest, publicCourse: mark } as PackManifest
    run(db, 'UPDATE courses SET pack_json = ? WHERE id = ?', toJson(course.pack), course.id)
    // 依据：没有往年卷（按资料估计）。资料指纹按现在（没有资料）记，学生以后传了资料，分析会照常读新资料
    saveAnalysis(db, course.id, { basis: 'materials', sourceStamp: analysisSourceStamp(db, course.id) })

    const promptVersion = `${PUBLIC_SOURCE}-v${file.version}`
    for (const [qid, text] of Object.entries(file.solutions)) {
      setMeta(db, solutionKey(course.id, qid), JSON.stringify({ v: 1, questionId: qid, text, model: PUBLIC_SOURCE, promptVersion, costYuan: 0, createdAt: at }))
    }
    for (const [qid, k] of Object.entries(file.keys)) {
      upsertKey(db, course.id, { v: 1, questionId: qid, answer: k.answer, ...(k.reference ? { reference: k.reference } : {}), ...(k.rubric ? { rubric: k.rubric } : {}) },
        { model: PUBLIC_SOURCE, promptVersion, costYuan: 0, at })
    }

    // 课程表和分段计划：指纹按导入后的生效视图算；分段计划的母题由代码重新判断（同普通课程包）
    if (pack.lessons) {
      const view = effectiveView(db, course.id)
      const active = view.points.filter((p) => p.tier !== 'none')
      const { chapters } = pack.lessons.syllabus
      saveSyllabus(db, course.id, { version: 1, chapters }, tutor.pointsHash(active), 'pack', at)
      const stems = new Map<string, string[]>()
      for (const q of questions) {
        const pid = view.assignment[q.id]
        if (!pid) continue
        const list = stems.get(pid) ?? []
        if (list.length < 3) list.push(q.stem)
        stems.set(pid, list)
      }
      const pts = view.points.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, stems: stems.get(p.id) ?? [] }))
      for (const plan of pack.lessons.plans) {
        savePlan(db, course.id, plan.lessonId, tutor.toLessonPlan(plan.lessonId, tutor.assignFamilies(plan.segments, pts)), 'pack', at)
      }
      counts = { ...counts, lessons: chapters.reduce((n, c) => n + c.lessons.length, 0), plans: pack.lessons.plans.length }
    }
  })
  syncMastery(db, course.id, at, effectiveView(db, course.id))
  return { course: getCourse(db, course.id) ?? course, created: true, counts }
}

/** 包里各部分对得上（生成脚本的错，正常不会出现）；对不上整包不导入 */
function checkConsistent(pack: Awaited<ReturnType<typeof readPack>>, file: PublicCourseFile): void {
  const bad = () => new ApiError(500, '公共课包的文件坏了')
  const pointIds = new Set(pack.points.map((p) => p.id))
  const qids = new Set(pack.papers.flatMap((p) => p.questions.map((q) => q.id)))
  const paperIds = new Set(pack.papers.map((p) => p.id))
  if (pack.points.some((p) => !file.points[p.id])) throw bad()
  if (Object.keys(file.points).some((id) => !pointIds.has(id))) throw bad()
  if (file.chapters.some((c) => c.pointIds.some((id) => !pointIds.has(id)))) throw bad()
  if ([...Object.keys(file.solutions), ...Object.keys(file.keys)].some((id) => !qids.has(id))) throw bad()
  if (file.mockPaperIds.some((id) => !paperIds.has(id))) throw bad()
  if (pack.overrides.length) throw bad()
}

/* ============================== 和老师的资料合并 ============================== */

/** 老师资料里给了分层信号（划重点说必考 / 不考、课件标了重点）的知识点 */
function teacherSignals(ctx: AppContext, courseId: string): Set<string> {
  const sources = new Set(listSources(ctx.db, courseId).map((s) => s.id))
  const out = new Set<string>()
  for (const p of loadBasePoints(ctx.db, courseId)) {
    if (p.materialRefs?.some((r) => sources.has(r.sourceId) && (r.signal === 'must' || r.signal === 'exclude' || r.signal === 'emphasis'))) out.add(p.id)
  }
  return out
}

/**
 * 老师的划重点优先：包里按常见考法记的分层修正，遇到老师资料给了分层的知识点就撤掉，让资料分层（M2-D）说了算。
 * 学生自己改的分层（不在 tierSeqs 里）不动。返回撤掉了几条。
 */
export function reconcileTeacherTiers(ctx: AppContext, courseId: string): number {
  const course = getCourse(ctx.db, courseId)
  const mark = course ? publicMark(course) : null
  if (!course || !mark || mark.tierSeqs.length === 0) return 0
  const signals = teacherSignals(ctx, courseId)
  if (signals.size === 0) return 0
  const mine = new Set(mark.tierSeqs)
  let n = 0
  tx(ctx.db, () => {
    for (const row of listOverrides(ctx.db, courseId)) {
      const op = row.op as Override
      if (!mine.has(row.seq) || op.op !== 'set_tier' || !signals.has(op.pointId)) continue
      if (deleteOverride(ctx.db, courseId, row.seq)) n++
    }
  })
  if (n) syncMastery(ctx.db, courseId, ctx.now().toISOString())
  return n
}
