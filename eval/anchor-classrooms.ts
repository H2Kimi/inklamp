/** 用一份自编卷走真实课堂。题面和独立验算值由公开种子复现。 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ingest, math, tutor, type Paper, type Question } from '@exam/core'
import { astra, openLive, sol } from './live.ts'
import { openClassroom, fixedFixtureId } from './sim/host.ts'
import { eventsOf } from './sim/adapter.ts'
import { insertCourse, insertSource, insertPoint, insertAssignment, savePaper } from '../server/src/repo.ts'
import { getSession, savePlan, saveSyllabus } from '../server/src/lessons/store.ts'
import type { SessionPayload, SessionState } from '../server/src/lessons/session.ts'
import { anchorLeak } from '../server/src/lessons/anchor.ts'
import { requireDiskSpace } from '../scripts/runtime-download.ts'

const subjects = [
  { family: 'matrix_equation', seed: 8073, goal: '移项并求解矩阵方程', answer: '-4,-4;-1,2;-2,-3' },
  { family: 'cofactor_combination', seed: 703, goal: '用按行展开求代数余子式的组合', answer: '184' },
  { family: 'max_independent_set', seed: 9124, goal: '找出极大无关组并表示其余向量', answer: 'α1,α2,α4；α3=-α1+α2，α5=α1-α4' },
] as const

/** 三个考点、三道原题，只有核算课次使用这份公开构造的数据。 */
export async function seedExam(db: DatabaseSync) {
  const at = '2026-12-02T04:00:00Z', courseId = 'anchor-public-class'
  insertCourse(db, { id: courseId, name: '线性代数示例课', examAt: null, base: 'some', weight: 1, passOnly: false, origin: 'local', createdAt: at, updatedAt: at })
  const questions: Question[] = subjects.map(({ family, seed }, i) => ({
    id: 'paper-q' + i, paperId: 'exam', section: '一、计算题', no: i + 1, score: 10, displayType: '计算题', stimulus: 'none',
    response: 'math_steps', stem: math.exampleSteps(family, seed).stem, grading: { strategy: 'exact' }, srcBlockIds: [],
  }))
  const raw = Buffer.from('2023 期末卷\n一、计算题（每题 10 分）\n' + questions.map(q => q.no + '. ' + q.stem).join('\n'))
  const doc = await ingest.parseFile(raw, '2023期末卷.txt', { role: 'past_paper' })
  insertSource(db, courseId, doc, { size: raw.length, converted: false, at })
  const paper: Paper = { id: 'exam', sourceId: doc.id, kind: 'final', year: '2023', header: {}, questions, scoreCheck: { actual: 30, expected: 30, ok: true } }
  savePaper(db, courseId, paper, at)
  const lessons = subjects.map(({ family, goal }, i) => {
    const pid = 'p' + i
    insertPoint(db, courseId, { id: pid, name: goal, aliases: [], tier: 'must', stats: { papersHit: 1, papersTotal: 1, avgScorePerPaper: 10, totalScore: 10, responseTypes: ['math_steps'] },
      questionIds: [questions[i].id], slideRefs: [], origin: 'model' }, at)
    insertAssignment(db, courseId, questions[i].id, pid)
    const l: tutor.SyllabusLesson = { id: 'lesson-' + i, no: i + 1, title: goal, goal, kind: 'exam', pointIds: [pid], prereqs: [], keywords: [goal] }
    savePlan(db, courseId, l.id, { version: 1, lessonId: l.id, segments: [
      { key: 's1', title: '用一组数字练习', goal, kind: 'steps', keywords: [], pointIds: [pid], family },
      { key: 's2', title: '独立完成原题', goal, kind: 'steps', keywords: [], pointIds: [pid], family },
    ] }, 'pack', at)
    return l
  })
  saveSyllabus(db, courseId, { version: 1, chapters: [{ title: '线性代数', lessons }] }, '', 'pack', at)
  return { courseId, lessons, questions }
}

function practiceInput(stem: string) {
  const ex = math.stemSteps(stem)
  assert.ok(ex)
  const a = ex.answer
  if (a.type === 'scalar') return a.value
  if (a.type === 'matrix') return a.rows.map(row => row.join(',')).join(';')
  assert.equal(a.type, 'independent_set')
  const c = math.independentSetCore(a.vectors)
  return math.formatLinearRelations(c)
}

async function run() {
  const dir = resolve(import.meta.dirname, '../.data/m3w')
  await mkdir(dir, { recursive: true })
  requireDiskSpace(dir)
  const live = openLive(join(dir, 'teacher-cache'), Number(process.env.EVAL_BUDGET || 100), sol, fetch, 8192)
  const reviewer = openLive(join(dir, 'reviewer-cache'), Number(process.env.EVAL_BUDGET || 100), astra, fetch, 8192)
  const work = await mkdtemp(join(dir, 'class-'))
  const host = await openClassroom(work, live.client, fetch)
  const db = new DatabaseSync(join(work, 'app.db'))
  let turns = 0
  try {
    const { courseId, lessons, questions } = await seedExam(db)
    for (const [i, lesson] of lessons.entries()) {
      const opened = await fixedFixtureId(lesson.id, () => host.request('/api/courses/' + courseId + '/lessons/' + lesson.id + '/sessions', {}))
      assert.ok(opened.ok)
      const opening = await opened.json() as SessionPayload
      assert.equal(opening.anchor?.stem, questions[i].stem)
      const sid = opening.session.id, path = '/api/lessons/sessions/' + sid
      const anchor = getSession<SessionState>(db, sid)!.state.anchor!
      const transcript: { action: string; text: string; card?: string; source?: string; correct?: boolean }[] = []
      async function send(action: string, data: Record<string, string> = {}) {
        const events = eventsOf(await (await host.request(path + '/turns', { action, ...data }, 'submission-' + (turns + 1))).text())
        const done = events.find(e => e.name === 'done')?.data
        assert.ok(done, JSON.stringify(events.find(e => e.name === 'error')?.data))
        const turn = done.turn, check = done.student.check
        if (!check || !done.session.end) assert.equal(anchorLeak(anchor, turn.text), undefined, '已发送正文包含原题结果')
        transcript.push({ action, text: turn.text, card: turn.checkCard?.stem, source: check?.source, correct: check?.correct })
        turns++
        return done
      }
      const first = await send('start')
      assert.ok(first.turn.checkCard && first.turn.checkCard.stem !== anchor.stem)
      const passed = await send('check', { checkId: first.turn.checkCard.checkId, answer: practiceInput(first.turn.checkCard.stem) })
      assert.equal(passed.session.gate.phase, 'passed')
      const last = await send('next')
      assert.equal(last.turn.checkCard.anchor, 'original')
      assert.equal(last.turn.checkCard.stem, anchor.stem)
      // 原卷的测试答案独立代回、按定义展开后固定，不能从待测核对器读取。
      const input = subjects[i].answer
      const grade = await send('check', { checkId: last.turn.checkCard.checkId, answer: input })
      assert.equal(grade.student.check.correct, true)
      assert.equal(grade.student.check.source, 'program')
      const finish = await (await host.request(path + '/finish', {})).json() as SessionPayload
      assert.equal(finish.finish?.anchorSolved, true)
      const audits = []
      for (const [j, turn] of [transcript[0], transcript[2]].entries()) {
        const example = opening.examples.find(e => e.segmentKey === opening.plan.segments[j].key)
        const family = example && math.variantFamily(example.family)
        audits.push(await tutor.auditExplanation(reviewer.client, turn.text, { course: '线性代数示例课', lesson: lesson.title,
          segment: opening.plan.segments[j].goal, example: example && family ? math.exampleSteps(family.family, example.seed) : undefined,
          materials: ['开场原题：' + anchor.stem, '原卷核算：' + anchor.reference],
          note: '讲例应使用另一组条件。请核查正文的数学事实，区分讲例与开场原题。' }))
      }
      await writeFile(join(dir, 'live-' + (i + 1) + '.json'), JSON.stringify({ lesson: lesson.title, opening: opening.anchor, input, transcript, audits, result: finish.finish.anchorSolved, cumulativeYuan: live.spent(), auditYuan: reviewer.spent() }, null, 2))
      assert.ok(audits.every(a => a.status === 'ok'), '逐段审阅发现需复核的讲解，见对应课次记录')
      console.log(lesson.title + '，四轮，原题程序判对，两段讲解逐句审阅通过。')
    }
  } finally {
    console.log('本次课堂用量估算 ¥' + live.spent() + '，逐段审阅 ¥' + reviewer.spent())
    db.close()
    await host.close()
    await rm(work, { recursive: true })
  }
}
if (import.meta.main) await run()
