// 从两个独立轮次的本地记录生成可提交摘要。课堂全文与请求正文不进入摘要。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { courses, data, save, type CourseRun } from './run.ts'
import { ROUND_LIMIT, type Issue, type Spot } from './classroom.ts'
import { readTraces } from './restore.ts'
import { plotHistory } from '@exam/core/plot/stream.ts'
import { diagnose, generatedPlot, publishedPlot, questionKeys, requestedCurve } from './diagnostics.ts'

const label: Record<string, string> = { open: '从课表开课', start: '开始上课', next: '下一段', answer: '口头回答',
  check: '提交题卡', rephrase: '没听懂', hint: '要提示', skip: '先往下', finish: '下课', ask: '提问' }
export function latency(values: number[]) {
  const v = [...values].sort((a, b) => a - b)
  const quantile = (p: number) => v.length ? v[Math.ceil(v.length * p) - 1] : null
  return { n: v.length, p50: quantile(0.5), p95: quantile(0.95), max: quantile(1) }
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
function totals(spots: Spot[]) {
  const count = (key: 'rounds' | 'attempts' | 'ms' | 'retries' | 'shown' | 'omitted' | 'cached') => sum(spots.map(s => s[key]))
  return { rounds: count('rounds'), requests: count('attempts'), requestMs: count('ms'), retries: count('retries'),
    visibleMs: latency(spots.flatMap(s => s.visibleMs)), modelMs: latency(spots.flatMap(s => s.modelMs)),
    plots: count('shown'), omitted: count('omitted'), teacherCacheHits: count('cached') }
}
function tally(values: string[]) {
  const result: Record<string, number> = {}
  for (const v of values) result[v] = (result[v] ?? 0) + 1
  return result
}
function measure(issues: Issue[]) {
  return { kinds: tally(issues.map(i => i.kind)), refused: tally(issues.filter(i => i.kind === '输出被拦').map(i => i.reason)),
    http5xx: issues.filter(i => i.kind !== '输出被拦' && i.status && i.status >= 500).length }
}
function money(db: DatabaseSync, run: string, course?: string) {
  const sql = `SELECT role,model,COUNT(*) AS calls, SUM(COALESCE(input,0)) AS input, SUM(COALESCE(output,0)) AS output,
    SUM(COALESCE(hit,0)) AS hit, SUM(COALESCE(writes,0)) AS writes, ROUND(SUM(COALESCE(yuan,0)),8) AS estimatedYuan,
    SUM(yuan IS NULL) AS unconfirmed, ROUND(SUM(CASE WHEN yuan IS NULL THEN reserve ELSE 0 END),8) AS reservedYuan
    FROM charges WHERE run=?`
  return course ? db.prepare(sql + ' AND course=? GROUP BY role,model ORDER BY role,model').all(run, course)
    : db.prepare(sql + ' GROUP BY role,model ORDER BY role,model').all(run)
}
function shortest(s: string | undefined, max: number) {
  return s ? plotHistory(s).replace(/\s+/g, ' ').slice(0, max) : ''
}

function summarizeCourse(db: DatabaseSync, dir: string, r: CourseRun) {
  const { course } = r
  if (!r.end) throw new Error('课程仍在运行')
  const records = readTraces(dir, r.traceFiles ?? [course + '.ndjson.gz'])
  const allIssues: Issue[] = []
  const lessons = r.lessons.map(l => {
    const trace = records.get(l.session) ?? []
    const issues = [...l.issues]
    const blockedPlots = issues.flatMap(i => {
      if (i.kind !== '输出被拦') return []
      const plot = generatedPlot(trace.find(t => t.round === i.round && t.attempt === i.attempt)?.raw ?? '')
      return plot ? [{ segment: i.segment, plot }] : []
    })
    const saved = trace.filter(t => t.after && t.turn)
    const omittedCurves = issues.filter(i => i.kind === '图被略过' && requestedCurve(trace.find(t => t.round === i.round && t.attempt === i.attempt)?.raw ?? ''))
    const curves = saved.filter((t, n) => (!n || t.turn!.seq > saved[n - 1].turn!.seq) && publishedPlot(t.turn!.text) === 'curve')
      .map(t => trace.find(a => a.round === t.round && a.attempt)?.segment)
    const echoes = saved.filter((t, n) => n > 0 && ['check', 'answer'].includes(t.action) && t.turn!.seq <= saved[n - 1].turn!.seq)
    const keys = new Map<string, string[]>()
    for (const t of saved) {
      const gate = t.after!.gate
      if (gate?.kind !== 'chat' || !gate.checkId || keys.has(gate.checkId)) continue
      const accepted = trace.findLast(a => a.round === t.round && a.attempt)
      const answers = questionKeys(accepted?.raw ?? '', gate.stem)
      if (answers.length) keys.set(gate.checkId, answers)
    }
    // 程序给出的整题或单步答案仍被判错，是独立于模型裁判的复核依据。
    if (l.profile === 'serious') {
      for (const t of saved) {
        if (t.action !== 'check' || t.turn?.meta?.judge !== 'wrong' || !t.input || (l.no % 5 === 1 && t.round === 2)) continue
        issues.push({ kind: '程序答案被判错', reason: '按本题程序依据提交后仍判错', session: l.session, round: t.round,
          attempt: 1, segment: t.before!.segmentKey, action: t.action, checkId: t.before?.gate?.checkId, input: t.input.slice(0, 200),
          quote: shortest(t.turn.text, 180) })
      }
    }
    const steps = trace.filter(t => t.attempt === 1).map(t => ({ round: t.round, action: t.action, button: label[t.action] ?? t.action, checkId: t.checkId,
      ...(t.input && { input: shortest(t.input, 140) }) }))
    const route = l.profile === 'serious' ? '从第一节按课表顺序走到本节' : '在本人的新库按第二节、最后一节的顺序上到本节'
    allIssues.push(...issues)
    const withEvidence = issues.map(i => {
      const previous = saved.findLast(t => t.round < i.round)
      const before = saved.find(t => t.round === i.round)?.before ?? previous?.after
      const passed = before?.gate?.phase === 'passed'
      const old = passed ? saved.findLast(t => t.round < i.round && t.before?.segmentKey === before?.segmentKey && t.before?.gate?.checkId)?.before?.gate : before?.gate
      const raw = trace.find(t => t.round === i.round && t.attempt === i.attempt)?.raw
      const trigger = diagnose(raw ?? '', i.reason, keys.get(old?.checkId ?? '') ?? [], passed)
      const position = i.kind === '段内卡死' ? `按动作表做到第 ${i.round - 1} 轮。核对同一段的 ${ROUND_LIMIT} 次操作及末次回执，第 ${i.round} 轮开始前达到上限。`
        : `按本会话动作表走到第 ${i.round} 轮，${label[i.action] ?? i.action}${i.checkId ? '，本次题号 ' + i.checkId : ''}${i.attempt > 1 ? '，原样重发至第 ' + i.attempt + ' 次' : ''}。`
      return { ...i, question: shortest(old?.stem, 160), previousTeacher: shortest(previous?.turn?.text, 140),
        ...(trigger && { trigger }),
        ...(i.kind === '段内卡死' && { lastAnswer: shortest(previous?.input, 160), receipt: previous?.turn?.seq,
          repeatedReceipts: echoes.filter(t => t.before?.gate?.checkId === old?.checkId).length,
          recordedKeys: (keys.get(old?.checkId ?? '') ?? []).slice(0, 4).map(s => shortest(s, 120)) }),
        reproduce: `导入本课（零基础），${route}（第 ${l.no} 节）。${position}` }
    })
    return { no: l.no, title: l.title, profile: l.profile, session: l.session, outcome: l.outcome, completed: l.completed,
      elapsedMs: l.ms, ...totals(l.spots), ...measure(issues), functionPlots: curves.length, omittedFunctionPlots: omittedCurves.length, blockedPlots: blockedPlots.length,
      blockedFunctionPlots: blockedPlots.filter(p => p.plot === 'curve').length, repeatedAnswers: echoes.length,
      segments: l.spots.map(s => ({ key: s.key, title: s.title, ...totals([s]), passed: s.passed, deferred: s.deferred,
        functionPlots: curves.filter(k => k === s.key).length, omittedFunctionPlots: omittedCurves.filter(i => i.segment === s.key).length,
        blockedPlots: blockedPlots.filter(i => i.segment === s.key).length,
        blockedFunctionPlots: blockedPlots.filter(p => p.segment === s.key && p.plot === 'curve').length,
        ...(Object.keys(s.errors).length && { errors: s.errors }) })),
      ...(issues.length && { steps, issues: withEvidence }), ...(l.reviewed && { reviewed: l.reviewed }) }
  })
  const spots = r.lessons.flatMap(l => l.spots)
  return { course, models: r.models, start: r.start, end: r.end, elapsedMs: r.end - r.start, syllabus: r.plan,
    serious: tally(lessons.filter(l => l.profile === 'serious').map(l => l.outcome)),
    outcomes: tally(lessons.map(l => l.outcome)), ...totals(spots), ...measure(allIssues), blockedPlots: sum(lessons.map(l => l.blockedPlots)),
    functionPlots: sum(lessons.map(l => l.functionPlots)), omittedFunctionPlots: sum(lessons.map(l => l.omittedFunctionPlots)),
    blockedFunctionPlots: sum(lessons.map(l => l.blockedFunctionPlots)),
    repeatedAnswers: sum(lessons.map(l => l.repeatedAnswers)),
    auxiliaryCacheHits: r.localHits, usage: money(db, basename(dir), course), ...(r.stop && { stop: r.stop }),
    ...(r.interruptions && { runnerInterruptions: r.interruptions.map(s => s.includes('charges.sqlite-journal') ? '并发统计遇到已删除的临时记账文件' : s),
      restoredSessions: r.restoredSessions ?? 0 }), lessons }
}

export function summary(dirs: string[]) {
  const db = new DatabaseSync(join(data, 'charges.sqlite'), { readOnly: true })
  db.exec('PRAGMA busy_timeout=10000')
  try {
    return { format: 1, revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim(),
      rounds: dirs.map(name => {
        if (!/^本轮-(openai|deepseek)-[A-Za-z0-9]+$/.test(name)) throw new Error('请输入本轮数据目录的名字')
        const dir = join(data, name), file = join(dir, 'run.json')
        const manifest = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
        const selected = courses.filter(c => !manifest?.courses || manifest.courses.includes(c))
        const raw: CourseRun[] = selected.map(c => JSON.parse(readFileSync(join(dir, c + '.json'), 'utf8')))
        const rows = raw.map(r => summarizeCourse(db, dir, r))
        const all = raw.flatMap(r => r.lessons), issues = rows.flatMap(c => c.lessons.flatMap(l => l.issues ?? []))
        const first = Math.min(...rows.map(c => c.start)), last = Math.max(...rows.map(c => c.end))
        const balanceDeltaYuan = manifest?.balanceDeltaYuan ?? null
        return { teacher: rows[0].models.teacher, localDirectory: name, startedAt: new Date(first).toISOString(),
          endedAt: new Date(last).toISOString(), elapsedMs: last - first, balanceDeltaYuan, usage: money(db, name),
          totals: { lessonsScheduled: sum(rows.map(c => c.syllabus.length + 4)), sessions: all.length,
            serious: tally(all.filter(l => l.profile === 'serious').map(l => l.outcome)), outcomes: tally(all.map(l => l.outcome)),
            ...totals(all.flatMap(l => l.spots)), ...measure(issues), blockedPlots: sum(rows.map(c => c.blockedPlots)),
            functionPlots: sum(rows.map(c => c.functionPlots)), omittedFunctionPlots: sum(rows.map(c => c.omittedFunctionPlots)),
            blockedFunctionPlots: sum(rows.map(c => c.blockedFunctionPlots)),
            repeatedAnswers: sum(rows.map(c => c.repeatedAnswers)) }, courses: rows }
      }) }
  } finally { db.close() }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const names = process.argv.slice(2)
  const path = join(import.meta.dirname, 'summary.json')
  if (names[0] === '--session') {
    const report = JSON.parse(readFileSync(path, 'utf8')) as ReturnType<typeof summary>
    const lesson = report.rounds.flatMap(r => r.courses).flatMap(c => c.lessons).find(l => l.session === names[1])
    if (!lesson) throw new Error('摘要里没有这个会话')
    console.log(`第 ${lesson.no} 节「${lesson.title}」，${lesson.rounds} 轮。`)
    if (lesson.steps) console.table(lesson.steps.map(t => ({ 轮次: t.round, 操作: t.button, 题号: t.checkId ?? '', 作答: t.input ?? '' })))
    for (const i of lesson.issues ?? []) {
      console.log(`第 ${i.round} 轮${i.attempt ? '，第 ' + i.attempt + ' 次' : '开始前'}，${i.kind}。\n${i.reproduce}\n${i.quote}`)
      if (i.trigger) console.log(i.trigger.match, i.trigger.quote)
      if (i.recordedKeys?.length) console.log(`老师接受的写法 ${i.recordedKeys.join('、')}。学生最近提交「${i.lastAnswer}」，同题重复回执 ${i.repeatedReceipts} 次。`)
    }
  } else {
    if (!names.length) throw new Error('请给出要汇总的轮次目录')
    save(path, summary(names), 2)
    console.log('已生成评测摘要 ' + path)
  }
}
