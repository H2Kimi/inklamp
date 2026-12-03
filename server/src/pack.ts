/**
 * 课程包（.cpack，zip）导出 / 导入。只做公开层：
 *   manifest.json     PackManifest（basis：分析依据，往年卷还是资料；导入后照用）
 *   papers.jsonl      试卷（不含题目）；资料里的习题也在这里，kind 为 exercises（M2-D）
 *   questions.jsonl   题目（内容哈希 id）
 *   generated-questions.jsonl  AI 出的模拟题、答案和思路（可选，单独计数）
 *   points.jsonl      考点基础层（questionIds = 基础层归属；按资料分析的带说明、资料出处和划重点的说法）
 *   overrides.jsonl   学生修正（修正记录，导入后按顺序重放）
 *   sources.jsonl     原件指纹（sha256、类型、角色、大小、页数；不含文件名和内容）
 *   syllabus.json     课程表 + 排课时生效考点的指纹（M1-B；课程表过期时不导出）
 *   lesson_plans.jsonl 每节课的分段计划（M1-B）
 *   clips.jsonl       B 站片段的位置、标题、UP 主、命中词、理由（M1-B；不含隐藏、观看、字幕摘录）
 *   vision-pages.jsonl 往年卷照片 / 扫描件的识别文字（整页）和核对状态（M1-D；只含角色为往年卷的资料，可选）
 *   recalls.jsonl     考后回忆：学期、考点标记、命中率的分母（M2-H，可选；不带估分、原话、照片）
 * 不含：原件、往年卷以外资料（笔记、课件、提纲）的页面文字、作答、掌握度、任务记录、模型调用记录、Key；
 *   课堂会话、记忆、助教对话、片段的观看记录。
 * 导入时后三个文件可以没有（旧包）；有的话考点指纹和导入后的生效考点一致才用（origin 记为 pack）。
 * 导入防护：压缩包大小、条目数、单条和总解压大小（边解压边计数，声明的大小也查）、路径穿越的条目名一律拒绝。
 */
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { extract, tutor } from '@exam/core'
import type { AnalysisBasis, ExamPoint, Override, PackManifest, Paper, Question } from '@exam/core'
import type { ServerLimits } from './config.ts'
import { type Db, tx } from './db.ts'
import { ApiError } from './errors.ts'
import { computeView, effectiveView, examInfo, liveMaterialRefs, syncMastery } from './analysis.ts'
import {
  type Course, addOverride, analysisBasis, getCourse, insertAssignment, insertCourse, insertPoint, listOverrides, listSources,
  loadBasePoints, loadExercises, loadPapers, saveAnalysis, savePaper,
} from './repo.ts'
import {
  OverrideSchema, PackGeneratedSchema, PackClipSchema, PackLessonPlanSchema, PackManifestSchema, PackPaperSchema, PackPointSchema, PackQuestionSchema,
  PackSourceSchema, PackSyllabusSchema, parseOr400,
} from './schemas.ts'
import type { z } from 'zod'
import { getPlan, getSyllabus, savePlan, saveSyllabus } from './lessons/store.ts'
import { type PackClip, exportPackClips, importPackClips } from './bili/index.ts'
import { VISION_PACK_FILE, VisionPackPageSchema, groupVisionPages, importVisionPages, packVisionPages } from './vision-pack.ts'
import type { PackRecall } from '@exam/core/afterexam/index.ts'
import { GENERATED_FILE, packGenerated, readGenerated } from './qgen/pack.ts'
import { insertGen, listGen } from './qgen/store.ts'
import type { GenQuestion } from './qgen/validate.ts'
import { PUBLIC_COURSE_FILE } from './public-courses/format.ts'
import { RECALL_PACK_FILE, importRecalls, packRecalls, readPackRecalls } from './afterexam/pack.ts'

export const PACK_FILES = [
  'manifest.json', 'papers.jsonl', 'questions.jsonl', 'points.jsonl', 'overrides.jsonl', 'sources.jsonl',
  'syllabus.json', 'lesson_plans.jsonl', 'clips.jsonl',
] as const

const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')

/* ============================== 导出 ============================== */

export async function exportPack(db: Db, courseId: string, now: Date): Promise<{ bytes: Uint8Array; fileName: string; manifest: PackManifest }> {
  const course = getCourse(db, courseId)
  if (!course) throw new ApiError(404, '课程不存在')
  const papers = loadPapers(db, courseId)
  // 资料里的习题（M2-D）也带上：papers.jsonl 里 kind 写 exercises，题目和归属照常导出
  const exercises = loadExercises(db, courseId)
  const base = loadBasePoints(db, courseId)
  // 基础层统计按全部往年卷重算一遍（基础层存的统计可能是旧的；习题不计入考频，但归属保留）
  const qids = new Set([...papers, ...exercises].flatMap((p) => p.questions.map((q) => q.id)))
  // 资料出处只带还算数的（资料删了、改了类型的不带），导入方按同样的出处分层，课程表的考点指纹才对得上
  // 按资料分析时，出处都不算数了、也没有习题的模型考点本地已经不显示，也不导出（导入方会把它当成课程包考点留下）
  const roles = new Map(listSources(db, courseId).map((s) => [s.id, s.role]))
  const basis = analysisBasis(db, courseId)
  const exerciseIds = new Set(exercises.flatMap((p) => p.questions.map((q) => q.id)))
  const points = extract.computeStats(
    base.flatMap(({ priorityWeight: _w, materialRefs: _m, ...p }) => {
      const refs = liveMaterialRefs({ ...p, materialRefs: _m }, roles)
      const questionIds = p.questionIds.filter((q) => qids.has(q))
      if (basis === 'materials' && p.origin === 'model' && !refs?.length && !questionIds.some((q) => exerciseIds.has(q))) return []
      return [{ ...p, ...(refs ? { materialRefs: refs } : {}), questionIds }]
    }),
    papers,
  )
  const overrides = listOverrides(db, courseId).map((o) => o.op)
  const info = examInfo(papers)
  const years = [...new Set(papers.map((p) => p.year).filter((y): y is string => !!y))].sort()
  const manifest: PackManifest = {
    formatVersion: 1,
    course: { name: course.name, ...(info.school ? { school: info.school } : {}) },
    years,
    contributors: [],
    license: 'CC BY-NC-SA 4.0',
    createdAt: now.toISOString(),
    promptVersions: { ...extract.PROMPT_VERSIONS },
    includesOriginals: false,
    ...(basis ? { basis } : {}),
  }
  const sources = listSources(db, courseId).map((s) => ({
    id: s.id,
    kind: s.kind,
    ...(s.role ? { role: s.role } : {}),
    size: s.size,
    pages: s.pageCount,
  }))
  const zip = new JSZip()
  zip.file('manifest.json', JSON.stringify(manifest, null, 2))
  zip.file('papers.jsonl', jsonl([
    ...papers.map(({ questions: _q, ...rest }) => rest),
    ...exercises.map(({ questions: _q, sourceRole: _r, ...rest }) => ({ ...rest, kind: 'exercises' as const })),
  ]))
  zip.file('questions.jsonl', jsonl([...papers, ...exercises].flatMap((p) => p.questions.map(({ unreviewed: _u, ...q }) => q))))
  const generated = listGen(db, courseId).map(({ q }) => packGenerated(q))
  if (generated.length) zip.file(GENERATED_FILE, jsonl(generated))
  zip.file('points.jsonl', jsonl(points))
  zip.file('overrides.jsonl', jsonl(overrides))
  zip.file('sources.jsonl', jsonl(sources))
  const lessons = exportLessonLayer(db, courseId)
  if (lessons) {
    zip.file('syllabus.json', JSON.stringify(lessons.syllabus, null, 2))
    zip.file('lesson_plans.jsonl', jsonl(lessons.plans))
    zip.file('clips.jsonl', jsonl(lessons.clips))
  }
  const visionPages = packVisionPages(db, courseId)
  if (visionPages.length) zip.file(VISION_PACK_FILE, jsonl(visionPages))
  const recalls = packRecalls(db, courseId)
  if (recalls.length) zip.file(RECALL_PACK_FILE, jsonl(recalls))
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  return { bytes, fileName: `${course.name}.cpack`, manifest }
}

/** 课程包里的课堂公开层：课程表、分段计划、片段位置 */
export interface PackLessonLayer {
  syllabus: { version: 1; pointsHash: string; chapters: tutor.SyllabusChapter[] }
  plans: tutor.LessonPlan[]
  clips: PackClip[]
}

const cut = (s: string | null, max: number) => (s === null ? null : s.slice(0, max))

/**
 * 导出课堂公开层。没有课程表、或者课程表已经过期（考点改过、还没重排）时不导出：导入方对不上考点也用不了。
 * 片段只带课程表里的课、分段计划里的段（没有计划的课是整节课一段 lesson）；不含隐藏的、观看记录、字幕摘录。
 */
export function exportLessonLayer(db: Db, courseId: string): PackLessonLayer | null {
  const syl = getSyllabus(db, courseId)
  if (!syl) return null
  const active = effectiveView(db, courseId).points.filter((p) => p.tier !== 'none')
  if (tutor.pointsHash(active) !== syl.pointsHash) return null
  const lessons = tutor.syllabusLessons(syl.syllabus)
  const plans: tutor.LessonPlan[] = []
  const keys = new Map<string, Set<string>>()
  for (const l of lessons) {
    const plan = getPlan(db, courseId, l.id)
    if (plan?.segments?.length) {
      plans.push({ version: 1, lessonId: l.id, segments: plan.segments.map((x) => ({ key: x.key, title: x.title, goal: x.goal, kind: x.kind, keywords: x.keywords, pointIds: x.pointIds, family: x.family ?? null })) })
      keys.set(l.id, new Set(plan.segments.map((x) => x.key)))
    } else keys.set(l.id, new Set(['lesson']))
  }
  const perSeg = new Map<string, number>()
  const clips = exportPackClips(db, courseId)
    .filter((c) => keys.get(c.lessonId)?.has(c.segmentKey))
    .filter((c) => {
      const k = `${c.lessonId}|${c.segmentKey}`
      perSeg.set(k, (perSeg.get(k) ?? 0) + 1)
      return perSeg.get(k)! <= 10
    })
    .map((c) => ({
      ...c,
      segmentTitle: c.segmentTitle.slice(0, 80),
      rank: Math.min(20, Math.max(1, c.rank)),
      title: c.title.slice(0, 200),
      upName: c.upName.slice(0, 100),
      partTitle: cut(c.partTitle, 200),
      durationSec: c.durationSec !== null && c.durationSec <= 172800 ? c.durationSec : null,
      hits: c.hits.slice(0, 10).map((h) => h.slice(0, 40)),
      reason: c.reason.slice(0, 200),
    }))
  return { syllabus: { version: 1, pointsHash: syl.pointsHash, chapters: syl.syllabus.chapters }, plans, clips }
}

/* ============================== 导入 ============================== */

/** 条目名是否安全：不能有 ..、绝对路径、反斜杠、盘符、控制字符 */
export function isSafeEntryName(name: string): boolean {
  if (name === '' || name.length > 255) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\\]/.test(name)) return false
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false
  return !name.split('/').some((seg) => seg === '..' || seg === '.')
}

/** 边解压边计数，超过上限立即停止（不信任 zip 里声明的大小） */
function readEntryCapped(file: JSZip.JSZipObject, cap: number, budget: { left: number }): Promise<Uint8Array> {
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
      if (size > cap) return stop(new ApiError(400, `课程包里的 ${file.name} 解压后太大（超过 ${Math.round(cap / 1024 / 1024)} MB）`))
      if (budget.left < 0) return stop(new ApiError(400, '课程包解压后总大小超过上限'))
      chunks.push(chunk)
    })
    helper.on('error', (e: Error) => stop(new ApiError(400, `课程包损坏：${e.message}`)))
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

function parseJsonl<T>(text: string, schema: z.ZodType<T>, what: string, maxRows: number): T[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (lines.length > maxRows) throw new ApiError(400, `课程包的 ${what} 行数太多`)
  return lines.map((line, i) => {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      throw new ApiError(400, `课程包的 ${what} 第 ${i + 1} 行不是合法 JSON`)
    }
    return parseOr400(schema, raw, `课程包的 ${what} 第 ${i + 1} 行`)
  })
}

export interface ImportedPack {
  manifest: PackManifest
  publicCourse?: true
  generated?: GenQuestion[]
  papers: Paper[]
  points: ExamPoint[]
  overrides: Override[]
  /** 课堂公开层；旧包（没有 syllabus.json）为 null */
  lessons: PackLessonLayer | null
  visionPages?: ReturnType<typeof groupVisionPages>
  /** 考后回忆（M2-H）；旧包没有 */
  recalls?: PackRecall[]
}

/** 只解析和校验，不写库 */
export async function readPack(bytes: Uint8Array, limits: ServerLimits): Promise<ImportedPack> {
  if (bytes.byteLength > limits.packBytes) throw new ApiError(413, '课程包太大')
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false })
  } catch {
    throw new ApiError(400, '不是有效的课程包（zip 打不开）')
  }
  const entries = Object.values(zip.files)
  if (entries.length > limits.packMaxEntries) throw new ApiError(400, '课程包里的条目太多')
  for (const f of entries) {
    const original = f.unsafeOriginalName ?? f.name
    if (!isSafeEntryName(original) || !isSafeEntryName(f.name)) throw new ApiError(400, `课程包里有不安全的路径：${original.slice(0, 80)}`)
  }
  const budget = { left: limits.packTotalBytes }
  const texts = new Map<string, string>()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const name of [...PACK_FILES, VISION_PACK_FILE, RECALL_PACK_FILE, GENERATED_FILE]) {
    const f = zip.file(name)
    if (!f) continue
    // 先看声明的解压大小（压缩炸弹的第一道关），再边解压边计数（第二道关）
    const declared = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
    if (typeof declared === 'number' && declared > limits.packEntryBytes) {
      throw new ApiError(400, `课程包里的 ${name} 解压后太大（超过 ${Math.round(limits.packEntryBytes / 1024 / 1024)} MB）`)
    }
    const data = await readEntryCapped(f, limits.packEntryBytes, budget)
    try {
      texts.set(name, decoder.decode(data))
    } catch {
      throw new ApiError(400, `课程包里的 ${name} 不是 UTF-8 文本`)
    }
  }
  const mText = texts.get('manifest.json')
  if (!mText) throw new ApiError(400, '课程包缺少 manifest.json')
  let mRaw: unknown
  try {
    mRaw = JSON.parse(mText)
  } catch {
    throw new ApiError(400, '课程包的 manifest.json 不是合法 JSON')
  }
  const manifest = parseOr400(PackManifestSchema, mRaw, '课程包的 manifest.json') as PackManifest

  const paperRows = parseJsonl(texts.get('papers.jsonl') ?? '', PackPaperSchema, 'papers.jsonl', 1000)
  const questionRows = parseJsonl(texts.get('questions.jsonl') ?? '', PackQuestionSchema, 'questions.jsonl', 50000)
  const generated = readGenerated(parseJsonl(texts.get(GENERATED_FILE) ?? '', PackGeneratedSchema, 'AI 题', 50000), new Set(questionRows.map((q) => q.id)))
  const pointRows = parseJsonl(texts.get('points.jsonl') ?? '', PackPointSchema, 'points.jsonl', 10000)
  const overrides = parseJsonl(texts.get('overrides.jsonl') ?? '', OverrideSchema, 'overrides.jsonl', 10000) as Override[]
  const sources = parseJsonl(texts.get('sources.jsonl') ?? '', PackSourceSchema, 'sources.jsonl', 1000)
  const visionPages = groupVisionPages(parseJsonl(texts.get(VISION_PACK_FILE) ?? '', VisionPackPageSchema, '识别页', 10000), sources)

  const paperIds = new Set<string>()
  for (const p of paperRows) {
    if (paperIds.has(p.id)) throw new ApiError(400, `课程包里试卷 ${p.id} 重复`)
    paperIds.add(p.id)
  }
  const byPaper = new Map<string, Question[]>()
  const seen = new Set<string>()
  for (const q of questionRows) {
    if (!paperIds.has(q.paperId)) throw new ApiError(400, `课程包里题目 ${q.id} 指向不存在的试卷`)
    const key = `${q.paperId}\u0000${q.id}`
    if (seen.has(key)) throw new ApiError(400, `课程包里题目 ${q.id} 重复`)
    seen.add(key)
    const list = byPaper.get(q.paperId) ?? []
    list.push(q as Question)
    byPaper.set(q.paperId, list)
  }
  // kind 为 exercises 的是资料里的习题：存成习题（不计入考频）
  const papers: Paper[] = paperRows.map(({ kind, ...p }) => ({
    ...p,
    ...(kind === 'exercises' ? { kind: 'unknown', sourceRole: 'exercises' } : { kind }),
    questions: byPaper.get(p.id) ?? [],
  }) as Paper)
  const qids = new Set(questionRows.map((q) => q.id))
  const pointIds = new Set<string>()
  const owner = new Map<string, string>()
  const points: ExamPoint[] = []
  for (const p of pointRows) {
    if (pointIds.has(p.id)) throw new ApiError(400, `课程包里考点 ${p.id} 重复`)
    pointIds.add(p.id)
    // 一道题只归一个考点：重复出现的以先出现的为准；不存在的题丢掉
    const questionIds = p.questionIds.filter((q) => qids.has(q) && !owner.has(q))
    for (const q of questionIds) owner.set(q, p.id)
    points.push({ ...(p as ExamPoint), questionIds })
  }
  const lessons = readLessonLayer(texts, pointIds)
  const recalls = readPackRecalls(texts.get(RECALL_PACK_FILE), pointIds)
  return { manifest, ...(zip.file(PUBLIC_COURSE_FILE) ? { publicCourse: true as const } : {}), papers, points, overrides, lessons, ...(generated.length ? { generated } : {}), ...(visionPages.length ? { visionPages } : {}), ...(recalls?.length ? { recalls } : {}) }
}

/**
 * 读课堂公开层：逐行 zod 校验（课 id、段编号的字符集，bvid 格式，数字范围，文字长度），再查结构：
 * 课 id 不重复、课号按顺序从 1 编、前置只指向前面的课、考点都在包里；分段计划和片段只能指向课程表里的课和计划里的段。
 * 不合格整包 400。没有 syllabus.json 时忽略分段计划和片段（旧包照常导入）。
 */
function readLessonLayer(texts: Map<string, string>, pointIds: Set<string>): PackLessonLayer | null {
  const sText = texts.get('syllabus.json')
  if (sText === undefined) return null
  let raw: unknown
  try {
    raw = JSON.parse(sText)
  } catch {
    throw new ApiError(400, '课程包的 syllabus.json 不是合法 JSON')
  }
  const syl = parseOr400(PackSyllabusSchema, raw, '课程包的 syllabus.json')
  const bad = (msg: string) => new ApiError(400, `课程包的课程表不对：${msg}`)
  const order = new Map<string, number>()
  let i = 0
  for (const ch of syl.chapters) {
    for (const l of ch.lessons) {
      i++
      if (order.has(l.id)) throw bad(`课 ${l.id} 重复`)
      if (l.no !== i) throw bad(`第 ${i} 节课的课号是 ${l.no}`)
      for (const p of l.prereqs) if (!order.has(p)) throw bad(`第 ${i} 节课的前置不是它前面的课`)
      for (const p of l.pointIds) if (!pointIds.has(p)) throw bad(`第 ${i} 节课指向不存在的考点`)
      order.set(l.id, i)
    }
  }
  if (i > 300) throw bad('课太多')
  const plans = parseJsonl(texts.get('lesson_plans.jsonl') ?? '', PackLessonPlanSchema, 'lesson_plans.jsonl', 300)
  const segKeys = new Map<string, Set<string>>()
  for (const p of plans) {
    if (!order.has(p.lessonId)) throw bad('分段计划指向不在课程表里的课')
    if (segKeys.has(p.lessonId)) throw bad('一节课有两份分段计划')
    const keys = new Set<string>()
    for (const sg of p.segments) {
      if (keys.has(sg.key)) throw bad('分段计划里段的编号重复')
      keys.add(sg.key)
      for (const pid of sg.pointIds) if (!pointIds.has(pid)) throw bad('分段计划指向不存在的考点')
    }
    segKeys.set(p.lessonId, keys)
  }
  const clipRows = parseJsonl(texts.get('clips.jsonl') ?? '', PackClipSchema, 'clips.jsonl', 3000)
  const seen = new Set<string>()
  const clips: PackClip[] = []
  for (const c of clipRows) {
    if (!order.has(c.lessonId)) throw bad('片段指向不在课程表里的课')
    const keys = segKeys.get(c.lessonId) ?? new Set(['lesson'])
    if (!keys.has(c.segmentKey)) throw bad('片段指向分段计划里没有的段')
    const k = `${c.lessonId}|${c.segmentKey}|${c.bvid}|${c.page}`
    if (seen.has(k)) continue
    seen.add(k)
    clips.push(c)
  }
  return {
    syllabus: { version: 1, pointsHash: syl.pointsHash, chapters: syl.chapters },
    plans: plans.map((p) => ({ version: 1, lessonId: p.lessonId, segments: p.segments.map((sg) => ({ ...sg, family: null })) })),
    clips,
  }
}

/** 包的分析依据：manifest 写了就用；旧包按有没有往年卷判断（只有习题和资料考点的算按资料） */
export function packBasis(pack: Pick<ImportedPack, 'manifest' | 'papers' | 'points'>): AnalysisBasis | null {
  if (pack.manifest.basis) return pack.manifest.basis
  if (pack.papers.some((p) => p.sourceRole !== 'exercises')) return 'papers'
  return pack.points.length ? 'materials' : null
}

/**
 * 包里的课程表能不能直接用：按包里的修正重放后的生效考点（不考的除外）算指纹，和课程表里记的一致才用。
 * 生效考点和导入后的算法一样（analysis.computeView：考点 origin 记为 pack、本地没有原件、按包的分析依据分层）。
 * 返回生效视图（导入时给分段计划重新判断母题用）。
 */
function lessonLayerView(pack: Pick<ImportedPack, 'manifest' | 'papers' | 'points' | 'overrides'>) {
  const assignment: Record<string, string> = {}
  for (const p of pack.points) for (const q of p.questionIds) assignment[q] = p.id
  return computeView({
    exams: pack.papers.filter((p) => p.sourceRole !== 'exercises'),
    exercises: pack.papers.filter((p) => p.sourceRole === 'exercises'),
    basePoints: pack.points.map((p) => ({ ...p, origin: 'pack' as const })),
    baseAssignment: assignment,
    overrides: pack.overrides,
    sourceRoles: new Map(),
    basis: packBasis(pack),
  })
}

function lessonLayerUsable(pack: ImportedPack, view: ReturnType<typeof lessonLayerView>): boolean {
  if (!pack.lessons) return false
  return tutor.pointsHash(view.points.filter((p) => p.tier !== 'none')) === pack.lessons.syllabus.pointsHash
}

export interface PackCounts {
  /** 往年卷套数（资料里的习题不算） */
  papers: number
  /** 题目数（含资料里的习题） */
  questions: number
  /** 资料里的习题道数（M2-D；没有时不带这个字段） */
  exercises?: number
  /** AI 出的题，不计入试卷题数或考频 */
  generated?: number
  /** 包里基础层的考点条数（修正之前） */
  points: number
  /** 按包里的修正重放之后的考点数（合并掉的不算；和导入后考点页看到的一致） */
  effectivePoints: number
  overrides: number
  /** 导入后能直接用的课程表的课数（包里没有课程表、或者考点对不上时为 0） */
  lessons: number
  /** 跟着课程表导入的分段计划数 */
  plans: number
  /** 跟着课程表导入的 B 站片段数 */
  clips: number
  /** 往届的考后回忆份数（M2-H；包里没有回忆时不带这个字段） */
  recalls?: number
}

/** 课程包的计数（预览和导入共用） */
export function packCounts(pack: ImportedPack): PackCounts {
  const view = lessonLayerView(pack)
  const usable = lessonLayerUsable(pack, view)
  const exercises = pack.papers.filter((p) => p.sourceRole === 'exercises').reduce((a, p) => a + p.questions.length, 0)
  return {
    papers: pack.papers.filter((p) => p.sourceRole !== 'exercises').length,
    questions: pack.papers.reduce((a, p) => a + p.questions.length, 0),
    ...(exercises ? { exercises } : {}),
    ...(pack.generated?.length ? { generated: pack.generated.length } : {}),
    points: pack.points.length,
    effectivePoints: view.points.length,
    overrides: pack.overrides.length,
    lessons: usable ? pack.lessons!.syllabus.chapters.reduce((a, c) => a + c.lessons.length, 0) : 0,
    plans: usable ? pack.lessons!.plans.length : 0,
    clips: usable ? pack.lessons!.clips.length : 0,
    ...(pack.recalls?.length ? { recalls: pack.recalls.length } : {}),
  }
}

export function requireSharedPack(pack: ImportedPack): void {
  if (pack.publicCourse) throw new ApiError(400, '这是公共课包，请到「新建课程」选「从公共课开始」。')
}

/** 导入成一门新课（考点 origin 记为 pack，进度从零开始） */
export async function importPack(
  db: Db,
  bytes: Uint8Array,
  limits: ServerLimits,
  opts: { name?: string; examAt?: string; base: Course['base']; now: Date },
): Promise<{ course: Course; counts: PackCounts }> {
  const pack = await readPack(bytes, limits)
  requireSharedPack(pack)
  const at = opts.now.toISOString()
  const course: Course = {
    id: randomUUID(),
    name: opts.name ?? pack.manifest.course.name,
    examAt: opts.examAt ?? null,
    base: opts.base,
    passOnly: false,
    weight: 1,
    origin: 'pack',
    pack: pack.manifest,
    createdAt: at,
    updatedAt: at,
  }
  tx(db, () => {
    insertCourse(db, course)
    if (pack.visionPages) importVisionPages(db, course.id, pack.visionPages, at)
    for (const p of pack.papers) savePaper(db, course.id, p, at)
    for (const p of pack.points) {
      insertPoint(db, course.id, { ...p, origin: 'pack' }, at)
      for (const q of p.questionIds) insertAssignment(db, course.id, q, p.id)
    }
    // 分析依据：包里写了就照用（按资料建的课导入后还按资料分层）；旧包按有没有往年卷判断
    const basis = packBasis(pack)
    if (basis) saveAnalysis(db, course.id, { basis, sourceStamp: '' })
    for (const o of pack.overrides) addOverride(db, course.id, o, at)
    importLessonLayer(db, course.id, pack, at)
    for (const q of pack.generated ?? []) insertGen(db, course.id, q, { origin: 'pack', promptVersion: 'pack', costYuan: 0, at })
    if (pack.recalls) importRecalls(db, course.id, pack.recalls, at)
  })
  syncMastery(db, course.id, at, effectiveView(db, course.id))
  return { course, counts: packCounts(pack) }
}

/**
 * 导入课堂公开层（在导入事务里）：考点指纹对得上才用，课程表和分段计划 origin 记为 pack，
 * 分段计划的母题由代码重新判断（不信包里的），片段 origin 记为 pack。对不上就跳过（之后照常排课）。
 */
function importLessonLayer(db: Db, courseId: string, pack: ImportedPack, at: string): void {
  if (!pack.lessons) return
  const view = lessonLayerView(pack)
  if (!lessonLayerUsable(pack, view)) return
  const { syllabus, plans, clips } = pack.lessons
  saveSyllabus(db, courseId, { version: 1, chapters: syllabus.chapters }, syllabus.pointsHash, 'pack', at)
  const stems = new Map<string, string[]>()
  for (const p of pack.papers) {
    for (const q of p.questions) {
      const pid = view.assignment[q.id]
      if (!pid) continue
      const list = stems.get(pid) ?? []
      if (list.length < 3) list.push(q.stem)
      stems.set(pid, list)
    }
  }
  const pts = view.points.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, stems: stems.get(p.id) ?? [] }))
  for (const plan of plans) {
    savePlan(db, courseId, plan.lessonId, tutor.toLessonPlan(plan.lessonId, tutor.assignFamilies(plan.segments, pts)), 'pack', at)
  }
  // 片段的考点：按包里的分段计划回填（同搜来的片段）；没有计划的课只有一段 lesson，用课程表里这节课的考点
  const lessonPoints = new Map(tutor.syllabusLessons({ version: 1, chapters: syllabus.chapters }).map((l) => [l.id, l.pointIds]))
  const segPoints = new Map(plans.flatMap((p) => p.segments.map((sg) => [`${p.lessonId}|${sg.key}`, sg.pointIds] as const)))
  importPackClips(db, courseId, clips, at, (lessonId, key) => segPoints.get(`${lessonId}|${key}`) ?? (key === 'lesson' ? lessonPoints.get(lessonId) ?? [] : []))
}
