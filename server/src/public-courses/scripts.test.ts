import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { math, tutor } from '@exam/core'
import { run } from '../db.ts'
import { DEFAULT_LIMITS } from '../config.ts'
import { readPack } from '../pack.ts'
import { setup } from '../test-helpers.ts'
import { PUBLIC_DIR, importPublicCourse } from './index.ts'
import { SCRIPT_FILE, type ScriptFile } from './format.ts'
import { lessonScripts, readScripts } from './scripts.ts'

const ids = ['calculus-1', 'calculus-2', 'linear-algebra', 'probability', 'modern-history', 'physics-1']

test('每个公共课包逐段覆盖，能复算的底稿与随包数字同源', async () => {
  for (const id of ids) {
    const bytes = await readFile(join(PUBLIC_DIR, id + '.cpack'))
    const pack = await readPack(bytes, DEFAULT_LIMITS)
    const { syllabus, plans } = pack.lessons!
    const file = await readScripts(bytes, id, { version: 1, chapters: syllabus.chapters }, plans)
    assert.ok(file)
    assert.equal(file.segments.length, plans.reduce((n, p) => n + p.segments.length, 0))
    for (const { program } of file.segments) if (program) {
      const family = math.variantFamily(program.family)!
      assert.equal(tutor.exampleDigest(math.exampleSteps(family.family, program.seed)), program.digest)
    }
  }
})

test('接受无底稿的旧包，拒绝缺段、重复段、错目标及陌生母题的稿件', async () => {
  const bytes = await readFile(join(PUBLIC_DIR, 'probability.cpack'))
  const zip = await JSZip.loadAsync(bytes)
  const plan: tutor.LessonPlan[] = (await zip.file('lesson_plans.jsonl')!.async('string')).trim().split('\n').map(l => JSON.parse(l))
  const syllabus = JSON.parse(await zip.file('syllabus.json')!.async('string'))
  const file: ScriptFile = JSON.parse(await zip.file(SCRIPT_FILE)!.async('string'))
  const old = new JSZip()
  assert.equal(await readScripts(await old.generateAsync({ type: 'uint8array' }), 'probability', syllabus, plan), undefined)
  for (const mutate of [
    (d: ScriptFile) => d.segments.pop(),
    (d: ScriptFile) => d.segments.push(d.segments[0]),
    (d: ScriptFile) => { d.segments[0].target = '0'.repeat(64) },
    (d: ScriptFile) => { d.segments.find(s => s.program)!.program!.family = 'unknown' },
  ]) {
    const copy = structuredClone(file)
    mutate(copy)
    old.file(SCRIPT_FILE, JSON.stringify(copy))
    await assert.rejects(readScripts(await old.generateAsync({ type: 'uint8array' }), 'probability', syllabus, plan), /讲解稿和分段计划不一致/)
  }
})

test('旧库补入讲稿，拿不准、目标已改和母题数据已变的段均不进入课堂', async t => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const ctx = s.handle.ctx, id = 'probability'
  const { course } = await importPublicCourse(ctx, id, { base: 'zero' })
  const bytes = await readFile(join(PUBLIC_DIR, id + '.cpack'))
  const { syllabus, plans } = (await readPack(bytes, DEFAULT_LIMITS)).lessons!
  const testLesson = (lesson: tutor.SyllabusLesson) => {
    const plan = plans.find(p => p.lessonId === lesson.id)!
    const get = () => lessonScripts(ctx.db, course.id, lesson, plan)
    return { plan, get, scripts: get() }
  }
  const lesson = syllabus.chapters.flatMap(c => c.lessons).find(l => Object.values(testLesson(l).scripts).some(s => s.program))!
  const { plan, get, scripts } = testLesson(lesson)
  const key = Object.keys(scripts).find(k => scripts[k].program)!
  run(ctx.db, 'DELETE FROM lesson_scripts WHERE course_id=?', course.id)
  assert.equal(Object.keys(get()).length, 0)
  assert.equal((await importPublicCourse(ctx, id, { base: 'zero' })).created, false)
  assert.deepEqual(get(), scripts)
  const params = [course.id, lesson.id, key]
  for (const [path, value] of [['$.status', 'uncertain'], ['$.program.digest', '0'.repeat(64)]]) {
    run(ctx.db, 'UPDATE lesson_scripts SET script_json=json_set(script_json,?,?) WHERE course_id=? AND lesson_id=? AND segment_key=?', path, value, ...params)
    assert.equal(get()[key], undefined)
    run(ctx.db, "UPDATE lesson_scripts SET script_json=json_set(script_json,'$.status','ok') WHERE course_id=? AND lesson_id=? AND segment_key=?", ...params)
  }
  assert.equal(Object.keys(lessonScripts(ctx.db, course.id, { ...lesson, goal: '新的独立目标' }, plan)).length, 0)
})
