import { fork } from 'node:child_process'
import { closeSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { llm, tutor } from '@exam/core'
import { openLive, flash, sol, terra, liveClient, liveConnection, liveRelay, selectModel, type Provider, type Selection } from '../live.ts'
import { openClassroom, type TeacherSample } from '../sim/host.ts'
import { importLessons } from '../sim/adapter.ts'
import { walkLesson, type LessonResult } from './classroom.ts'
import { Meter, diskCheck } from './meter.ts'
import { names, type Student } from './student.ts'
import { readTraces, restore } from './restore.ts'

export const courses = ['calculus-1', 'calculus-2', 'linear-algebra', 'probability', 'physics-1', 'modern-history'] as const
export type PublicCourse = typeof courses[number]
const titles: Record<PublicCourse, string> = { 'calculus-1': '高数上', 'calculus-2': '高数下', 'linear-algebra': '线代',
  probability: '概率论', 'physics-1': '大学物理上', 'modern-history': '近代史' }
const outcomes = { finished: '已下课', stuck: '已判定卡死', blocked: '评测受限' }
// 取自 12 月 4 日未过关的课。三种做法都在同样的空课程中按此顺序走。
const pilotLessons: Record<PublicCourse, readonly number[]> = {
  'calculus-1': [4, 9], 'calculus-2': [2, 9], 'linear-algebra': [4, 7],
  probability: [4, 13], 'physics-1': [5, 16], 'modern-history': [2, 8],
}
export const data = process.env.WALK_DATA_DIR ? resolve(process.env.WALK_DATA_DIR) : fileURLToPath(new URL('../../.data/m3m/', import.meta.url))
const ledger = join(data, 'charges.sqlite')
const cache = join(data, 'cache')

export function settings(round: Provider) {
  const env = process.env
  return { teacher: selectModel(round, env.WALK_TEACHER_MODEL, round === 'openai' ? sol : flash),
    student: selectModel(env.WALK_STUDENT_PROVIDER, env.WALK_STUDENT_MODEL, terra),
    judge: selectModel(env.WALK_JUDGE_PROVIDER, env.WALK_JUDGE_MODEL, terra) }
}
export interface CourseRun {
  round: Provider; course: PublicCourse; models: ReturnType<typeof settings>; start: number; end?: number
  plan: { no: number; title: string }[]; lessons: LessonResult[]; stop?: string; localHits: { student: number; judge: number }
  traceFiles?: string[]; interruptions?: string[]; restoredSessions?: number
  cacheOnly?: boolean
  pilot?: boolean
  questionMode?: string
}
export function save(file: string, value: unknown, indent?: number) {
  const temp = file + '.' + process.pid
  writeFileSync(temp, JSON.stringify(value, null, indent) + '\n', { mode: 0o600 })
  renameSync(temp, file)
}
function space() {
  diskCheck(data)
  function used(dir: string): number {
    // 统计期间其他课程可以正常结束并删除库，SQLite 也会自行删除事务日志。
    try {
      const stat = lstatSync(dir)
      return stat.blocks * 512 + (stat.isDirectory() ? readdirSync(dir).reduce((sum, name) => sum + used(join(dir, name)), 0) : 0)
    } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw e }
  }
  // 留出其余五个进程各自正在写的回合、账本和检查结果的空间。
  if (used(data) > 175 * 1024 ** 2) throw new Error('走查临时目录接近 200 MB，已停止继续写入')
}

/** 旧版把中转拒绝凭证记作四次请求卡死。真实课堂拒收仍保留，连接受限的课可重走。 */
export function interruptedLesson(lesson: Pick<LessonResult, 'outcome' | 'issues'>) {
  if (lesson.outcome === 'blocked') return true
  const last = lesson.issues.at(-1)
  return lesson.outcome === 'stuck' && last?.kind === '请求卡死' &&
    lesson.issues.some(i => i.round === last.round && i.kind === '流内错误' && i.reason.includes('模型 Key 无效'))
}

function needsResume(run: CourseRun) {
  return !!run.stop || run.lessons.some(interruptedLesson)
}

async function worker(dir: string, round: Provider, course: PublicCourse, resuming: boolean) {
  const summaryPath = join(dir, course + '.json')
  const prior: CourseRun | undefined = resuming ? JSON.parse(readFileSync(summaryPath, 'utf8')) : undefined
  if (prior && (!prior.end || prior.course !== course || prior.round !== round)) throw new Error('要恢复的课程尚未关闭或轮次不同')
  if (prior && !needsResume(prior)) return 0
  const models = prior?.models ?? settings(round)
  const cacheOnly = process.env.WALK_CACHE_ONLY === '1'
  const pilot = process.env.WALK_PILOT === '1'
  const questionMode = process.env.WALK_QUESTION_MODE ?? 'default'
  if (questionMode !== 'default' && questionMode !== 'baseline' && questionMode !== 'whole' && questionMode !== 'separate') throw new Error('未知的出题方式')
  if (prior && (!!prior.pilot !== pilot || (prior.questionMode ?? 'default') !== questionMode)) throw new Error('续跑须沿用原课目和出题方式')
  const connection = (m: Selection) => cacheOnly ? { key: 'offline-walk', base: new URL(llm.PROVIDERS[m.provider].baseUrl) } : liveConnection(m)
  const { key, base } = connection(models.teacher)
  const original = course + '.ndjson.gz'
  const previousFiles = prior ? prior.traceFiles ?? [original] : []
  const recordings = readTraces(dir, previousFiles)
  const filename = prior ? course + '.' + randomUUID() + '.ndjson.gz' : original
  const result: CourseRun = prior ?? { round, course, models, start: Date.now(), plan: [], lessons: [], localHits: { student: 0, judge: 0 } }
  if (pilot) result.pilot = true
  result.questionMode = questionMode
  if (prior) {
    result.interruptions = [...(prior.interruptions ?? []), prior.stop ?? '上次连接或模型学生受限']
    // 同一人设后面的课可能读过未走完的课的记忆，要从断点顺序重建。
    const interrupted = new Set<Student>()
    result.lessons = result.lessons.filter(l => {
      if (interruptedLesson(l)) interrupted.add(l.profile)
      return !interrupted.has(l.profile)
    })
    delete result.stop
    delete result.end
  }
  result.traceFiles = [...previousFiles, filename]
  const meter = new Meter(ledger, round, basename(dir), course)
  if (cacheOnly) result.cacheOnly = true
  let missing = ''
  const offline: typeof fetch = async () => {
    missing = '当前请求缺少匹配录制，本次只用缓存'
    return Response.json({ error: { message: missing } }, { status: 402 })
  }
  const reader = (role: 'student' | 'judge', model: Selection) => cacheOnly
    ? { ...liveClient(cache, Infinity, model, connection(model), offline), redact: (s: string) => s }
    : openLive(cache, Infinity, model, meter.transport(role, model))
  const student = reader('student', models.student)
  const judge = reader('judge', models.judge)
  const redact = (s: string) => judge.redact(student.redact(llm.maskKey(s, key)))
  // 经中转站的 DeepSeek 用产品支持的旧式启动设置（DEEPSEEK_API_KEY + DEEPSEEK_BASE_URL）：服务商仍是 DeepSeek，思考开关照常下发
  const viaRelay = models.teacher.provider === 'deepseek' && !cacheOnly && liveRelay() !== undefined
  const env = viaRelay
    ? { DEEPSEEK_API_KEY: key, DEEPSEEK_BASE_URL: base.href, LLM_MODEL: models.teacher.model, LLM_BUDGET_YUAN: '1000000' }
    : { LLM_PROVIDER: models.teacher.provider, LLM_API_KEY: key, LLM_MODEL: models.teacher.model,
      LLM_BASE_URL: base.href, LLM_BUDGET_YUAN: '1000000' }
  const trace = createGzip({ level: 3 })
  const writing = pipeline(trace, createWriteStream(join(dir, filename), { flags: 'wx', mode: 0o600 }))
  let raw: TeacherSample | undefined, draft: TeacherSample | undefined, warnings: string[] = []
  // 两份答复先后顺序不定。在写走查录制时合成单次课堂的格式。
  const observed = (): TeacherSample | undefined => {
    if (!draft) return raw
    const lecture = raw && tutor.splitMeta(raw.text)
    const visible = lecture?.text ?? (draft.text.includes('"steps"') ? '每次做一步。' : '自己试试。')
    let fields = draft.text
    try {
      const meta = JSON.parse(lecture?.metaRaw?.replace(/^@@META\s*/, '') ?? '{}')
      const { quiz, steps } = JSON.parse(draft.text)
      fields = JSON.stringify({ ...meta, quiz, steps })
    } catch { /* 保留不完整的私有原稿，供离线诊断。 */ }
    return { ...draft, text: visible + '\n@@META ' + fields, cached: draft.cached && (!raw || raw.cached), firstTokenMs: raw?.firstTokenMs ?? draft.firstTokenMs }
  }
  const previousWarn = console.warn, previousError = console.error
  console.error = (...args: unknown[]) => previousError(redact(args.map(String).join(' ')))
  console.warn = (...args: unknown[]) => {
    if (args[0] === '[课堂绘图]') warnings.push(String(args[1]))
    else previousWarn(redact(args.map(String).join(' ')))
  }
  try {
    for (const profile of (pilot ? ['serious'] : ['serious', 'confused', 'random']) as Student[]) {
      const learn = (no: number) => pilot ? pilotLessons[course].includes(no) : profile === 'serious' || no === result.plan[1]?.no || no === result.plan.at(-1)?.no
      const historical = result.lessons.filter(l => l.profile === profile)
      const done = new Set(historical.map(l => l.no))
      if (result.plan.length && result.plan.filter(l => learn(l.no)).every(l => done.has(l.no))) continue
      space()
      const scratch = mkdtempSync(join(dir, course + '-'))
      try {
        mkdirSync(join(scratch, 'cache'))
        symlinkSync(cache, join(scratch, 'cache/llm'), 'dir')
        if (historical.length) {
          await restore(scratch, cache, models.teacher, course, profile, historical, recordings)
          result.restoredSessions = (result.restoredSessions ?? 0) + historical.length
        }
        const host = await openClassroom(scratch, { env, send: cacheOnly ? offline : meter.transport('teacher', models.teacher),
          questionMode: questionMode === 'default' ? undefined : questionMode, observe(r) {
            if (r.step === 'lesson_question') draft = r
            else raw = r
          } }, fetch)
        try {
          const { prefix, lessons } = await importLessons(host, '走查/' + course, course, 'zero')
          result.plan = lessons.map(({ no, title }) => ({ no, title }))
          for (const lesson of lessons) {
            // 两种困难人设都从独立的新课程开始，各走同样的第二节和最后一节。
            if (!learn(lesson.no) || done.has(lesson.no)) continue
            space()
            missing = ''
            const row = await walkLesson(host, prefix, lesson, course, profile, student.client, {
              begin() { raw = undefined; draft = undefined; warnings = [] }, raw: observed, warnings: () => warnings, blocked: () => missing || meter.blocked,
              trace: data => { trace.write(redact(JSON.stringify(data)) + '\n') },
            })
            result.lessons.push(row)
            // 裁判只复核段内卡死，核查是否一直在问同一道题。接口证据及产品自己的判词保留原样。
            if (!meter.blocked && row.issues.some(i => i.kind === '段内卡死')) {
              const saved = await host.request('/api/lessons/sessions/' + encodeURIComponent(row.session))
              if (saved.ok) {
                const last = (await saved.json() as { turns: { role: string; text: string }[] }).turns.slice(-6)
                try {
                  row.reviewed = (await judge.client.chatJson({ step: 'walk_judge', promptVersion: '卡死复核-1', maxTokens: 512,
                    system: '审阅大学课堂记录。仅按末三次问答判断停在此处的直接原因。不要推测代码原因。返回 JSON {"reason":"中文一句话"}。',
                    user: JSON.stringify(last.map(t => [t.role, t.text.slice(-600)])), validate(value) {
                      const reason = (value as { reason?: string } | null)?.reason
                      if (!reason?.trim()) throw new Error('裁判缺少依据')
                      return reason.slice(0, 200)
                    } })).data
                } catch { row.reviewed = '裁判未返回意见' }
              }
            }
            if (redact(JSON.stringify(row)) !== JSON.stringify(row)) throw new Error('摘要含敏感内容，已停止写入')
            await new Promise<void>(done => trace.flush(done))
            save(summaryPath, result)
            console.log(`${models.teacher.model} ${titles[course]} ${lesson.no}/${lessons.length} ${names[profile]} ${outcomes[row.outcome]} ${(row.ms / 1000).toFixed(1)} 秒`)
            if (meter.blocked) throw new Error(meter.blocked)
          }
        } finally { await host.close() }
      } finally { rmSync(scratch, { recursive: true, force: true }) }
    }
  } catch (e) {
    result.stop = redact(e instanceof Error ? e.message : String(e)).slice(0, 250)
    console.error(course, result.stop)
  } finally {
    result.end = Date.now()
    result.localHits.student += student.client.usage().filter(c => c.cached).length
    result.localHits.judge += judge.client.usage().filter(c => c.cached).length
    console.warn = previousWarn
    console.error = previousError
    trace.end()
    await writing
    await meter.close()
    save(summaryPath, result)
  }
  return result.stop ? 2 : 0
}

async function main() {
  const { values } = parseArgs({ options: { round: { type: 'string', default: 'both' }, course: { type: 'string' },
    resume: { type: 'string' }, worker: { type: 'string' } } })
  const selected = courses.filter(c => !values.course || values.course === c)
  if (!selected.length) throw new Error('没有这门公共课')
  const rounds: Provider[] = values.round === 'both' ? ['openai', 'deepseek'] : values.round === 'openai' || values.round === 'deepseek' ? [values.round] : []
  if (!rounds.length) throw new Error('轮次可选 openai、deepseek 或 both')
  if (values.resume && (rounds.length !== 1 || !new RegExp('^本轮-' + rounds[0] + '-[a-zA-Z0-9]+$').test(values.resume))) throw new Error('续跑时请给出单轮名称和这一轮原有的目录名')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  if (values.worker) {
    if (!/^本轮-(openai|deepseek)-[a-zA-Z0-9]+$/.test(values.worker) || selected.length !== 1 || rounds.length !== 1) throw new Error('子进程参数有误')
    return worker(join(data, values.worker), rounds[0], selected[0], values.worker === values.resume)
  }
  let failed = false
  for (const round of rounds) {
    space()
    const dir = values.resume ? join(data, values.resume) : mkdtempSync(join(data, '本轮-' + round + '-'))
    const manifest = join(dir, 'run.json')
    if (values.resume && !existsSync(manifest)) throw new Error('原轮次还没有收尾，不能同时续跑')
    const previous: { courses: PublicCourse[]; balanceDeltaYuan: number | null } | undefined =
      values.resume ? JSON.parse(readFileSync(manifest, 'utf8')) : undefined
    const pending = selected.filter(c => !previous || (previous.courses.includes(c) && needsResume(JSON.parse(readFileSync(join(dir, c + '.json'), 'utf8')))))
    if (!pending.length) continue
    const billing = round === 'deepseek' && process.env.WALK_CACHE_ONLY !== '1' && !liveRelay() ? openLive(cache, Infinity, flash) : undefined
    const before = await billing?.balance().catch(() => undefined)
    const entries = pending.map(course => {
      const log = openSync(join(dir, course + (previous ? '.' + randomUUID() : '') + '.log'), 'wx', 0o600)
      const child = fork(fileURLToPath(import.meta.url), ['--round', round, '--course', course, '--worker', basename(dir), ...(previous ? ['--resume', basename(dir)] : [])],
        { stdio: ['ignore', log, log, 'ipc'] })
      closeSync(log)
      return new Promise<boolean>((ok, reject) => { child.once('error', reject); child.once('exit', code => ok(code === 0)) })
    })
    console.log(`${round} 已启动 ${pending.length} 门课，目录 ${dir}`)
    const results = await Promise.allSettled(entries)
    const after = await billing?.balance().catch(() => undefined)
    save(manifest, { courses: previous?.courses ?? selected, balanceDeltaYuan: before === undefined || after === undefined || previous?.balanceDeltaYuan === null
      ? null : Number(((previous?.balanceDeltaYuan ?? 0) + before - after).toFixed(2)) })
    if (results.some(r => r.status !== 'fulfilled' || !r.value)) failed = true
  }
  return failed ? 2 : 0
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code }).catch(e => { console.error(e instanceof Error ? e.message : '走查异常结束'); process.exitCode = 1 })
}
