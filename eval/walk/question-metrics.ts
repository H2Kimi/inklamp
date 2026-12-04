// 读取压缩录制与隔离的用量账本。只输出计数、首字时间和费用。
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import JSZip from 'jszip'
import { tutor } from '@exam/core'
import { oralNumber } from '@exam/core/math/verify-oral.ts'
import { checkOralQuiz } from '../../server/src/lessons/quiz.ts'
import { readTraces, restore } from './restore.ts'
import { courses, data, type CourseRun } from './run.ts'
import { latency } from './summary.ts'

function tally(counter: Record<string, number>, key: string | number) {
  counter[key] = (counter[key] ?? 0) + 1
}
function counts(): Record<string, number> { return {} }
const leak = '题目里带出了答案'
const numeric = '数值答案没有核对好'

async function report(dir: string, unfinished: boolean) {
  const manifest = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'))
  const visible: number[] = [], fresh: number[] = []
  const outcomes = counts(), refused = counts()
  let drafts = 0, leakedDrafts = 0, numericKeys = 0, disagreements = 0, sessions = 0
  const byCourse = []
  for (const course of courses.filter(c => manifest.courses.includes(c))) {
    const run: CourseRun = JSON.parse(readFileSync(join(dir, course + '.json'), 'utf8'))
    const traces = readTraces(dir, run.traceFiles ?? [course + '.ndjson.gz'])
    const zip = await JSZip.loadAsync(readFileSync(join(import.meta.dirname, '../../server/assets/public-courses', course + '.cpack')))
    const syllabus: tutor.Syllabus = JSON.parse(await zip.file('syllabus.json')!.async('string'))
    const plans: tutor.LessonPlan[] = (await zip.file('lesson_plans.jsonl')!.async('string')).trim().split('\n').map(s => JSON.parse(s))
    const distribution = Object.fromEntries([leak, numeric].map(label => [label, {
      kind: counts(), segment: counts(), round: counts(), attempt: counts(), plot: 0,
    }]))
    const profiles = counts(), stuck: string[] = []
    for (const l of run.lessons.filter(l => !unfinished || l.outcome !== 'finished')) {
      sessions++
      tally(outcomes, l.outcome)
      tally(profiles, l.profile + '/' + l.outcome)
      if (l.outcome === 'stuck') stuck.push(l.no + '/' + l.profile)
      const rows = traces.get(l.session) ?? []
      const errors = new Map(l.issues.filter(i => i.kind === '输出被拦').map(i => [i.round + '/' + i.attempt, i.reason]))
      const id = tutor.syllabusLessons(syllabus).find(lesson => lesson.no === l.no)!.id
      const plan = plans.find(p => p.lessonId === id)!
      let previousMs = 0, seen = false
      for (const t of rows.filter(t => t.attempt)) {
        if (t.attempt === 1) { previousMs = 0; seen = false }
        if (t.visibleMs != null && !seen) { visible.push(previousMs + t.visibleMs); seen = true }
        previousMs += t.ms ?? 0
        if (t.visibleMs != null && !t.cached && t.modelMs != null) fresh.push(t.visibleMs)
        const error = errors.get(t.round + '/' + t.attempt)
        if (error) {
          tally(refused, error)
          const d = distribution[error]
          if (d) {
            tally(d.kind, plan.segments.find(s => s.key === t.segment)?.kind ?? 'unknown')
            tally(d.segment, l.no + '/' + (t.segment ?? 'unknown'))
            tally(d.round, t.round)
            tally(d.attempt, t.attempt!)
            if (t.raw?.includes('```plot')) d.plot++
          }
        }
        if (!t.raw) continue
        const meta = tutor.parseLessonMeta(tutor.splitMeta(t.raw).metaRaw)
        const questions = [...(meta?.quiz ? [meta.quiz] : []), ...(meta?.steps ?? [])]
        if (!questions.length) continue
        drafts++
        if (error === leak) leakedDrafts++
        for (const q of questions) {
          if (!q.calculation || oralNumber(q.calculation) === undefined) continue
          numericKeys++
          if (checkOralQuiz({ ...q })?.includes('与给定答案')) disagreements++
        }
      }
    }
    byCourse.push({ course, profiles, stuck, distribution })
  }
  const db = new DatabaseSync(join(dirname(dir), 'charges.sqlite'), { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout=10000')
    const usage = db.prepare(`SELECT role,model,COUNT(*) AS calls,SUM(yuan) AS yuan,
      SUM(yuan IS NULL) AS unknown,SUM(CASE WHEN yuan IS NULL THEN reserve ELSE 0 END) AS held
      FROM charges WHERE run=? GROUP BY role,model`).all(basename(dir))
    return { sessions, outcomes, refused, drafts, leakedDrafts, numericKeys, disagreements,
      visibleMs: latency(visible), freshMs: latency(fresh), usage, byCourse }
  } finally { db.close() }
}

/** 逐节隔离重放已发表的回执，不联网、不生成新题、不重做下课小结。 */
async function receipts(dir: string) {
  const manifest = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'))
  mkdirSync(data, { recursive: true })
  const results = []
  for (const course of courses.filter(c => manifest.courses.includes(c))) {
    const run: CourseRun = JSON.parse(readFileSync(join(dir, course + '.json'), 'utf8'))
    const traces = readTraces(dir, run.traceFiles ?? [course + '.ndjson.gz'])
    // 有些会话先上了几轮才遇到额度限制，已发表的部分仍可复核。
    const checked = run.lessons.filter(l => traces.get(l.session)?.some(t => t.turn && t.after))
    const differences = []
    for (const lesson of checked) {
      const scratch = mkdtempSync(join(data, '回执核对-'))
      try {
        await restore(scratch, join(dirname(dir), 'cache'), run.models.teacher, course, lesson.profile, [lesson], traces, { turnsOnly: true })
      } catch (e) {
        const round = /第 (\d+) 轮/.exec(String(e))
        differences.push({ lesson: lesson.no, profile: lesson.profile, round: round ? Number(round[1]) : null })
      } finally { rmSync(scratch, { recursive: true }) }
    }
    results.push({ course, matched: checked.length - differences.length, partial: checked.filter(l => l.outcome === 'blocked').length,
      skipped: run.lessons.length - checked.length, differences })
  }
  return results
}

for (const dir of process.argv.slice(2).filter(s => !s.startsWith('--'))) {
  const path = resolve(dir)
  console.log(JSON.stringify(process.argv.includes('--receipts') ? await receipts(path) : await report(path, process.argv.includes('--unfinished')), null, 2))
}
