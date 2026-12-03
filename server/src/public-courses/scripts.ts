import { Readable } from 'node:stream'
import JSZip from 'jszip'
import { math, tutor } from '@exam/core'
import { all, run, type Db } from '../db.ts'
import { ApiError } from '../errors.ts'
import { SCRIPT_FILE, ScriptFileSchema, type ScriptFile } from './format.ts'

/** 只有随软件分发的公共课能带审定稿；整个文件缺席是合法旧包，存在则必须完整匹配。 */
export async function readScripts(bytes: Uint8Array, courseId: string, syllabus: tutor.Syllabus | undefined, plans: tutor.LessonPlan[]): Promise<ScriptFile | undefined> {
  const entry = (await JSZip.loadAsync(bytes)).file(SCRIPT_FILE)
  if (!entry) return undefined
  const bad = () => new ApiError(500, '公共课讲解稿和分段计划不一致')
  const cap = 4 * 1024 * 1024
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of new Readable().wrap(entry.nodeStream())) {
    length += chunk.length
    if (length > cap) throw bad()
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  let raw: unknown
  try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw bad() }
  const parsed = ScriptFileSchema.safeParse(raw)
  if (!parsed.success || parsed.data.courseId !== courseId || !syllabus) throw bad()
  const lessons = new Map(tutor.syllabusLessons(syllabus).map(l => [l.id, l]))
  if (plans.length !== lessons.size) throw bad()
  const expected = new Map<string, string>()
  const seen = new Set<string>()
  for (const plan of plans) {
    const lesson = lessons.get(plan.lessonId)
    if (!lesson || seen.has(lesson.id)) throw bad()
    seen.add(lesson.id)
    for (const seg of plan.segments) {
      const key = lesson.id + '/' + seg.key
      if (expected.has(key)) throw bad()
      expected.set(key, tutor.scriptTarget(lesson, seg))
    }
  }
  for (const row of parsed.data.segments) {
    const key = row.lessonId + '/' + row.segmentKey
    if (expected.get(key) !== row.target || row.program && !math.variantFamily(row.program.family)) throw bad()
    expected.delete(key)
  }
  if (expected.size) throw bad()
  return parsed.data
}

export function saveScripts(db: Db, courseId: string, scripts?: ScriptFile) {
  for (const { lessonId, segmentKey, target, ...body } of scripts?.segments ?? []) {
    run(db, 'INSERT OR REPLACE INTO lesson_scripts(course_id,lesson_id,segment_key,target,script_json) VALUES (?,?,?,?,?)', courseId, lessonId, segmentKey, target, JSON.stringify(body))
  }
}

export function lessonScripts(db: Db, courseId: string, lesson: tutor.SyllabusLesson, plan: tutor.LessonPlan) {
  const rows = all<{ segment_key: string; target: string; script_json: string }>(db,
    'SELECT segment_key,target,script_json FROM lesson_scripts WHERE course_id=? AND lesson_id=?', courseId, lesson.id)
  const out: Record<string, tutor.LessonScript> = Object.create(null)
  for (const row of rows) {
    const seg = plan.segments.find(s => s.key === row.segment_key)
    if (seg && tutor.scriptTarget(lesson, seg) === row.target) {
      const { status, program, ...script } = JSON.parse(row.script_json) as ScriptFile['segments'][number]
      if (status !== 'ok') continue
      if (!program) { out[seg.key] = script; continue }
      const family = math.variantFamily(program.family)
      if (family && tutor.exampleDigest(math.exampleSteps(family.family, program.seed)) === program.digest) {
        out[seg.key] = { ...script, program: { family: family.family, seed: program.seed } }
      }
    }
  }
  return out
}
