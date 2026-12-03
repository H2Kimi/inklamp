/** 零联网重放课堂并提取逐条复核底稿。公开录制、模拟学生和本机 GPT 走查使用各自的原始题号。 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { math, tutor, verifiedSpans, type VerifiedSpan } from '@exam/core'
import { listTurns } from '../../server/src/lessons/store.ts'
import { checkExample } from '../../server/src/lessons/questions.ts'
import type { StudentTurnData, TutorTurnData, SessionState } from '../../server/src/lessons/session.ts'
import { sol, type Selection } from '../live.ts'
import { openLesson, type Course } from '../sim/adapter.ts'
import { openClassroom } from '../sim/host.ts'
import { ClassTape, type Call } from '../sim/tape.ts'
import { personas } from '../sim/students.ts'
import type { Move } from '../sim/types.ts'
import { restore, type Trace } from './restore.ts'
import type { LessonResult } from './classroom.ts'
import { diskCheck } from './meter.ts'

const root = resolve(import.meta.dirname, '../../.data/m3u')
const recordings = resolve(import.meta.dirname, '..')
mkdirSync(root, { recursive: true })
diskCheck(root)
const dir = mkdtempSync(join(root, 'audit-'))
const read = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'))

interface ReviewSpan extends VerifiedSpan { text: string; evidence?: unknown }
interface ReviewRow { seq: number; verified: ReviewSpan[]; text: string; example?: unknown; card?: unknown }
const records: { id: string; cohort: string; rows: ReviewRow[] }[] = []
const subjects: { id: string; cohort: string; dir: string; courseId: string; lessonId: string; sid: string }[] = []
function capture(dbDir: string, id: string, cohort: string) {
  const db = new DatabaseSync(join(dbDir, 'app.db'), { readOnly: true })
  try {
    for (const session of db.prepare('SELECT id, state_json, course_id, lesson_id FROM lesson_sessions').all()) {
      const sid = String(session.id), state: SessionState = JSON.parse(String(session.state_json))
      const turns = listTurns<StudentTurnData | TutorTurnData>(db, sid)
      const rows: ReviewRow[] = []
      for (const [i, t] of turns.entries()) {
        if (t.role !== 'tutor') continue
        const data = t.data as TutorTurnData, previous = turns[i - 1]?.data as StudentTurnData | undefined
        const example = state.examples.find(e => e.segmentKey === state.plan.segments[data.segment]?.key)
        const card = state.checks.find(c => c.id === previous?.submissionFor)
        const verified = (data.verified ?? []).map(r => {
          const evidence = r.reason.startsWith('例题') && example ? math.exampleSteps(example.family, example.seed) :
            r.reason.startsWith('原题') && card ? checkExample(card, state) : undefined
          return { ...r, text: t.text.slice(r.start, r.end), evidence }
        })
        rows.push({ seq: t.seq, text: t.text, verified, example, card })
      }
      records.push({ id, cohort, rows })
      subjects.push({ id, cohort, dir: dbDir, courseId: String(session.course_id), lessonId: String(session.lesson_id), sid })
    }
  } finally { db.close() }
}

for (const [location, cohort] of [[root, '走查取样'], [join(root, 'live'), '定版新课']]) {
  if (!existsSync(location)) continue
  for (const name of readdirSync(location)) {
    const source = join(location, name)
    if (!existsSync(join(source, 'result.json')) || !existsSync(join(source, 'walk.ndjson'))) continue
    diskCheck(root)
    const result = read<LessonResult>(join(source, 'result.json'))
    const traces: (Trace & { course: Course })[] = readFileSync(join(source, 'walk.ndjson'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
    const course = traces[0].course, dest = join(dir, (location === root ? '' : 'final-') + name)
    await restore(dest, join(source, 'cache/llm'), sol, course, 'serious', [result], new Map([[result.session, traces]]),
      { fixtureId: '核对标记/' + course, turnsOnly: true })
    capture(dest, name, cohort)
  }
}

const sim = read<{ selection: Selection; sessions: { id: string; calls: Call[]; moves: { move: Move }[] }[] }>(join(recordings, 'sim/recording.json'))
for (const s of sim.sessions) {
  diskCheck(root)
  const p = personas.find(p => p.id === s.id)!
  const dest = join(dir, 'sim-' + s.id)
  const tape = new ClassTape(s.calls.filter(c => c.role === 'teacher'), undefined, [], sim.selection)
  const host = await openClassroom(dest, tape.client('teacher'), fetch)
  try {
    const room = await openLesson(host, p.id, p.course, p.lessonNo, p.base)
    for (const { move } of s.moves) await room.send(move)
    await room.finish()
    tape.finish()
  } finally { await host.close() }
  capture(dest, 'sim-' + s.id, '模拟录制')
}

const lesson = read<{ calls: { request: { caseId: string; messages: { content: string }[] }; response: string }[] }>(join(recordings, 'recordings/lesson.json'))
for (const c of lesson.calls) {
  const given = /主对角乘积 p=([\d-]+)，副对角乘积 q=([\d-]+)，行列式 D=([\d-]+)/.exec(c.request.messages[0].content)
  if (!given) throw new Error('公开录制缺少预先计算的行列式结果')
  const text = tutor.splitMeta(c.response).text
  const example = { facts: ['p', 'q', 'D'].map((name, i) => ({ name, value: given[i + 1] })), answerContent: '' }
  const verified = verifiedSpans(text, { example }).map(r => ({ ...r, text: text.slice(r.start, r.end), evidence: example }))
  records.push({ id: c.request.caseId, cohort: '公开录制', rows: [{ seq: 2, text, verified }] })
}
writeFileSync(join(dir, 'audit.json'), JSON.stringify(records))
writeFileSync(join(dir, 'subjects.json'), JSON.stringify(subjects))
writeFileSync(join(root, 'audit-dir'), dir)
for (const c of records) console.log(c.cohort, c.id, c.rows.length, c.rows.filter(t => t.verified.length).length,
  c.rows.reduce((n, t) => n + t.verified.length, 0))
