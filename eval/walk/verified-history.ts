/** 上一轮全课走查只提交了每节的统计和问题现场。用原来的公开课编号恢复例题，只扫描当时已发出的正文摘录。 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { math, tutor, verifiedSpans } from '@exam/core'
import { seedFor } from '../../server/src/lessons/common.ts'
import { importLessons, type Course } from '../sim/adapter.ts'
import { openClassroom } from '../sim/host.ts'
import { diskCheck } from './meter.ts'

interface HistoricalLesson {
  no: number; profile: string; session: string
  steps?: { round: number; action: string }[]
  issues?: { round: number; segment: string; previousTeacher?: string; modelQuote?: string }[]
}
interface CourseSummary { course: Course; lessons: HistoricalLesson[] }
interface Round { teacher: { model: string }; courses: CourseSummary[] }

const root = resolve(import.meta.dirname, '../../.data/m3u')
const archive: { rounds: Round[] } = JSON.parse(readFileSync(join(import.meta.dirname, 'summary.json'), 'utf8'))
mkdirSync(root, { recursive: true })
diskCheck(root)
const scratch = mkdtempSync(join(root, 'history-'))
const rows = []
for (const course of new Set(archive.rounds.flatMap(r => r.courses.map(c => c.course)))) {
  diskCheck(root)
  const dir = join(scratch, course)
  const host = await openClassroom(dir, { async chatJson() { throw new Error('摘要复核无需模型') } }, fetch)
  try {
    const { prefix, lessons } = await importLessons(host, '走查/' + course, course, 'zero')
    const courseId = prefix.split('/').at(-1)!
    const db = new DatabaseSync(join(dir, 'app.db'), { readOnly: true })
    try {
      for (const round of archive.rounds) for (const l of round.courses.find(c => c.course === course)!.lessons) {
        const id = lessons.find(row => row.no === l.no)?.id
        const saved = db.prepare('SELECT json FROM lesson_plans WHERE course_id=? AND lesson_id=?').get(courseId, id ?? '')
        const plan: tutor.LessonPlan | undefined = saved && JSON.parse(String(saved.json))
        const excerpts = new Map<string, string[]>()
        let rejected = 0
        for (const issue of l.issues ?? []) {
          if (issue.modelQuote) rejected++
          const body = issue.previousTeacher
          if (!body) continue
          const key = issue.round + '/' + body
          if (excerpts.has(key)) continue
          const segment = plan?.segments.find(s => s.key === issue.segment)
          const move = l.steps?.find(s => s.round === issue.round - 1)?.action
          // 摘录缺少上一题种子和制图改写位置。只在能定位为开场或进段讲例时给母题依据。
          const example = id && segment?.family && (move === 'next' || move === 'start')
            ? math.exampleSteps(segment.family, seedFor(courseId, id, 1, segment.key, 'example')) : undefined
          excerpts.set(key, verifiedSpans(body, { example }).map(r => body.slice(r.start, r.end)))
        }
        rows.push({ model: round.teacher.model, course, no: l.no, profile: l.profile, session: l.session,
          excerpts: excerpts.size, rejected, marked: [...excerpts.values()].flat() })
      }
    } finally { db.close() }
  } finally { await host.close() }
}
const path = join(root, 'history-coverage.json')
writeFileSync(path, JSON.stringify(rows, null, 2))
console.log('会话', rows.length, '有摘录', rows.filter(r => r.excerpts).length, '去重摘录', rows.reduce((s, r) => s + r.excerpts, 0),
  '有标记的摘录片段', rows.reduce((s, r) => s + r.marked.length, 0))
