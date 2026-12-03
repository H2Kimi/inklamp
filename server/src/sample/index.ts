/**
 * 示例课：不传资料、不填 Key 也能先试。
 * - 示例课程包放在 server/assets/sample-linear-algebra.cpack（由 scripts/sample-course.ts 生成，全部自编）。
 *   便携包和 App 要把 server/assets/ 整个带上，放在和 server/src/ 同级的位置（这里按相对路径找）。
 * - 导入：复用课程包导入（importPack），课程的 pack（课程包的 manifest，存在 courses.pack_json）上多一个
 *   sample 标记 { id, version, lessonId }，前端据此在侧栏和页头标「示例」；lessonId 是录了回放的那节课。
 *   回放记录（包里的 sample-replay.json）存进 meta 表 sample_replay:<课程 id>，删课后留下的在下次导入或查询时清掉。
 * - 一台电脑上同时只有一门示例课：已经导入过就直接返回它（点两次不会导入两门）。
 * 课程包里的 manifest 由 zod 校验（未知字段会被去掉），所以学生自己导入的课程包带不进 sample 标记。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import JSZip from 'jszip'
import type { PackManifest } from '@exam/core'
import type { AppContext } from '../context.ts'
import { all, run, toJson, tx } from '../db.ts'
import { ApiError } from '../errors.ts'
import { type PackCounts, importPack } from '../pack.ts'
import { type Course, deleteCourse, getCourse, getMeta, listCourses, setMeta } from '../repo.ts'
import { syllabusView } from '../lessons/syllabus.ts'
import { loadLessonCtx, pastQuestionExcerpts } from '../lessons/common.ts'
import { type ReplayPayload, SAMPLE_REPLAY_FILE, type SampleReplay, SampleReplaySchema, replayPayload } from './replay.ts'

export { SAMPLE_REPLAY_FILE }

/** 示例课程包的位置：server/assets/（和 server/src/ 同级） */
export const SAMPLE_PACK_PATH = resolve(import.meta.dirname, '../../assets/sample-linear-algebra.cpack')

export const SAMPLE_ID = 'linear-algebra'
export const SAMPLE_VERSION = 1

/** 课程上的示例标记（在 course.pack.sample 里） */
export interface SampleMark {
  id: string
  version: number
  /** 录了课堂回放的那节课（第 1 课） */
  lessonId: string
}

const REPLAY_KEY = 'sample_replay:'
/** 回放记录解压后的上限（示例包是自己的，这只是防坏文件） */
const REPLAY_MAX_BYTES = 2 * 1024 * 1024

export function sampleMark(c: Course): SampleMark | null {
  const s = (c.pack as (PackManifest & { sample?: unknown }) | undefined)?.sample
  if (!s || typeof s !== 'object') return null
  const m = s as Partial<SampleMark>
  return typeof m.id === 'string' && typeof m.lessonId === 'string' && typeof m.version === 'number' ? (m as SampleMark) : null
}

/** 已经导入的示例课（最早导入的那一门）；没有为 undefined */
export function findSampleCourse(ctx: AppContext): Course | undefined {
  return listCourses(ctx.db).find((c) => sampleMark(c) !== null)
}

/** 删课后留下的回放记录清掉（删课的接口不归示例课管，这里顺手清） */
export function cleanupOrphanReplays(ctx: AppContext): number {
  const rows = all<{ key: string }>(ctx.db, 'SELECT key FROM meta WHERE substr(key, 1, ?) = ?', REPLAY_KEY.length, REPLAY_KEY)
  let n = 0
  for (const { key } of rows) {
    if (getCourse(ctx.db, key.slice(REPLAY_KEY.length))) continue
    run(ctx.db, 'DELETE FROM meta WHERE key = ?', key)
    n++
  }
  return n
}

/** 示例包在不在（便携包没带上时首页不给入口） */
export function sampleAvailable(path = SAMPLE_PACK_PATH): boolean {
  return existsSync(path)
}

/** 读示例包里的回放记录 */
export async function readSampleReplay(bytes: Uint8Array): Promise<SampleReplay> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: true, createFolders: false })
  } catch {
    throw new ApiError(500, '示例课的文件坏了')
  }
  const f = zip.file(SAMPLE_REPLAY_FILE)
  const declared = (f as unknown as { _data?: { uncompressedSize?: number } } | null)?._data?.uncompressedSize
  if (!f || (typeof declared === 'number' && declared > REPLAY_MAX_BYTES)) throw new ApiError(500, '示例课的文件坏了')
  const text = await f.async('string')
  if (text.length > REPLAY_MAX_BYTES) throw new ApiError(500, '示例课的文件坏了')
  const parsed = SampleReplaySchema.safeParse(parseJson(text))
  if (!parsed.success) throw new ApiError(500, '示例课的文件坏了')
  return parsed.data
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** 同一个服务里同时只导入一次（点两次「先看看示例课」） */
const inflight = new WeakMap<AppContext, Promise<SampleImport>>()

export interface SampleImport {
  course: Course
  /** 新导入的（false：之前就导入过，直接返回） */
  created: boolean
  counts?: PackCounts
  lessonId: string
}

/** 导入示例课：复用课程包导入，课程标上 sample，回放记录存进 meta 表。已经有示例课就直接返回它 */
export function importSample(ctx: AppContext, path = SAMPLE_PACK_PATH): Promise<SampleImport> {
  const running = inflight.get(ctx)
  if (running) return running
  const p = doImport(ctx, path).finally(() => inflight.delete(ctx))
  inflight.set(ctx, p)
  return p
}

async function doImport(ctx: AppContext, path: string): Promise<SampleImport> {
  cleanupOrphanReplays(ctx)
  const existing = findSampleCourse(ctx)
  if (existing) return { course: existing, created: false, lessonId: sampleMark(existing)!.lessonId }
  if (!sampleAvailable(path)) throw new ApiError(404, '这个版本没有带示例课')
  const bytes = new Uint8Array(readFileSync(path))
  const replay = await readSampleReplay(bytes)
  const { course, counts } = await importPack(ctx.db, bytes, ctx.config.limits, { base: 'zero', now: ctx.now() })
  // 回放要对得上导入的课程表（同一份包生成的，正常一定对得上；对不上说明包坏了，不留半门课）
  const lessons = syllabusView(ctx, course).syllabus?.chapters.flatMap((c) => c.lessons) ?? []
  if (!lessons.some((l) => l.id === replay.lessonId)) {
    deleteCourse(ctx.db, course.id)
    throw new ApiError(500, '示例课的文件坏了')
  }
  const mark: SampleMark = { id: SAMPLE_ID, version: SAMPLE_VERSION, lessonId: replay.lessonId }
  const pack = { ...course.pack, sample: mark } as PackManifest
  tx(ctx.db, () => {
    run(ctx.db, 'UPDATE courses SET pack_json = ? WHERE id = ?', toJson(pack), course.id)
    setMeta(ctx.db, `${REPLAY_KEY}${course.id}`, JSON.stringify(replay))
  })
  return { course: { ...course, pack }, created: true, counts, lessonId: replay.lessonId }
}

/** 示例课堂回放（只读，不调模型）。不是示例课、或者录回放的那节课已经不在课程表里时 404 */
export function sampleReplay(ctx: AppContext, course: Course): ReplayPayload {
  const mark = sampleMark(course)
  const raw = mark ? getMeta(ctx.db, `${REPLAY_KEY}${course.id}`) : undefined
  if (!mark || !raw) throw new ApiError(404, '这门课没有示例课堂')
  const parsed = SampleReplaySchema.safeParse(parseJson(raw))
  if (!parsed.success) throw new ApiError(404, '这门课没有示例课堂')
  const lesson = syllabusView(ctx, course).syllabus?.chapters.flatMap((c) => c.lessons).find((l) => l.id === parsed.data.lessonId)
  if (!lesson) throw new ApiError(404, '示例课堂那节课已经不在课程表里了')
  // 旧示例包的回放没存出处：按这节课的往年题现算（录的时候就是这样编的 S1、S2…，示例课没有课件）
  const excerpts = parsed.data.excerpts
    ?? pastQuestionExcerpts(loadLessonCtx(ctx, course), lesson.pointIds, 3).map((x, i) => ({ ref: `S${i + 1}`, source: x.source }))
  return replayPayload(parsed.data, course.id, lesson, course.createdAt, excerpts)
}
