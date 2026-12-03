/** 课堂核对标记走查。保留本机课堂库供读回、截图和复算，账本包含被退回的调用。 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { importLessons, type Course } from '../sim/adapter.ts'
import { openClassroom, type TeacherSample } from '../sim/host.ts'
import { openLive, liveConnection, sol, terra } from '../live.ts'
import { walkLesson, ROUND_LIMIT } from './classroom.ts'
import { choose } from './student.ts'
import { Meter, diskCheck } from './meter.ts'

const directory = resolve(import.meta.dirname, '../../.data/m3u')
const courses: Record<string, number> = { sample: 9, 'calculus-1': 4, probability: 2, 'physics-1': 4 }
async function run(course: Course, no: number) {
  const lessonDir = course + '-' + no
  const saved = join(directory, 'live', lessonDir)
  if (existsSync(join(saved, 'result.json')) && JSON.parse(readFileSync(join(saved, 'result.json'), 'utf8')).outcome === 'finished') {
    console.log('已完成，沿用本机录制', lessonDir)
    return
  }
  mkdirSync(join(directory, 'live'), { recursive: true })
  const dir = existsSync(saved) ? mkdtempSync(saved + '-') : saved
  diskCheck(directory)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const cache = join(directory, lessonDir, 'cache/llm')
  mkdirSync(cache, { recursive: true })
  if (!existsSync(join(dir, 'cache/llm'))) {
    mkdirSync(join(dir, 'cache'), { recursive: true })
    symlinkSync(cache, join(dir, 'cache/llm'), 'dir')
  }
  const meter = new Meter(join(directory, 'charges.sqlite'), 'openai', '核对标记', course)
  const student = openLive(join(directory, 'cache'), Infinity, terra, meter.transport('student', terra))
  const { key, base } = liveConnection(sol)
  const env = { LLM_PROVIDER: sol.provider, LLM_MODEL: sol.model, LLM_API_KEY: key, LLM_BASE_URL: base.href, LLM_BUDGET_YUAN: '1000000' }
  let raw: TeacherSample | undefined
  const host = await openClassroom(dir, { env, send: meter.transport('teacher', sol), observe: r => { raw = r } }, fetch)
  try {
    const { prefix, lessons } = await importLessons(host, '核对标记/' + course, course, 'zero')
    const lesson = lessons.find(l => l.no === no)
    if (!lesson) throw new Error('课表中没有这节课')
    const attempts = new Map<string, number>()
    const decide: typeof choose = async (profile, lessonNo, round, page, reference, model) => {
      const gate = page.session.gate
      // 每段首张程序题连续答错两次，走到真实的原题拆解，然后按认真学生的常规路线过关。
      if (gate?.kind === 'card' && gate.phase === 'waiting') attempts.set(page.session.segmentKey, attempts.get(page.session.segmentKey) ?? 0)
      const count = attempts.get(page.session.segmentKey)
      if (gate?.kind === 'card' && count !== undefined && count < 2 && ['waiting', 'remedy'].includes(gate.phase)) {
        attempts.set(page.session.segmentKey, count + 1)
        return { action: 'submit', text: '我算得 98765' }
      }
      return choose(profile, lessonNo, round, page, reference, model)
    }
    const result = await walkLesson(host, prefix, lesson, course, 'serious', student.client, {
      begin() { raw = undefined }, raw: () => raw, warnings: () => [], blocked: () => meter.blocked,
      trace(row) { diskCheck(directory); appendFileSync(join(dir, 'walk.ndjson'), student.redact(JSON.stringify(row)) + '\n') },
    }, ROUND_LIMIT + 8, decide)
    writeFileSync(join(dir, 'result.json'), student.redact(JSON.stringify(result)))
    console.log(course, lesson.title, result.outcome, result.spots.reduce((a, s) => a + s.rounds, 0))
    if (result.outcome !== 'finished') process.exitCode = 1
  } finally { await host.close(); await meter.close() }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const course = process.argv[2]
  if (!Object.hasOwn(courses, course)) throw new Error('请选择 sample、calculus-1、probability 或 physics-1')
  await run(course as Course, Number(process.argv[3] ?? courses[course]))
}
