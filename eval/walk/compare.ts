// 将走查与 M3-M 按同一门课、同一节和同一人设配对。输出只含统计和失败出处。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { data } from './run.ts'
import { readTraces } from './restore.ts'
import { latency, summary } from './summary.ts'

function timing(dir: string) {
  const traceFiles = readdirSync(dir).filter(name => name.endsWith('.ndjson.gz'))
  const sessions = readTraces(dir, traceFiles)
  const freshModel: number[] = [], freshVisible: number[] = [], hold: number[] = []
  const program: number[] = [], excludingLocalCache: number[] = [], clicks: number[] = [], retried: number[] = []
  for (const records of sessions.values()) {
    // 每次主动点击算一次，包括这次点击在看到首字之前经历的拒收和读回进度。
    let elapsed = 0, seen = false
    for (const t of records) {
      if (!t.attempt) continue
      if (t.attempt === 1) { elapsed = 0; seen = false }
      if (t.visibleMs != null) {
        if (!seen) {
          clicks.push(elapsed + t.visibleMs)
          if (t.attempt > 1) retried.push(elapsed + t.visibleMs)
          seen = true
        }
        if (!t.cached) {
          excludingLocalCache.push(t.visibleMs)
          if (t.modelMs != null) {
            freshModel.push(t.modelMs)
            freshVisible.push(t.visibleMs)
            hold.push(t.visibleMs - t.modelMs)
          } else if (!t.raw) program.push(t.visibleMs)
        }
      }
      elapsed += t.ms ?? 0
    }
  }
  return { freshModel: latency(freshModel), freshVisible: latency(freshVisible), hold: latency(hold),
    program: latency(program), excludingLocalCache: latency(excludingLocalCache), clicks: latency(clicks), retried: latency(retried) }
}

export function compare(dirs: string[]) {
  if (!dirs.length) throw new Error('请给出要比较的轮次目录')
  const baseline = JSON.parse(readFileSync(join(import.meta.dirname, 'summary.json'), 'utf8')) as ReturnType<typeof summary>
  const baselineRoot = resolve(import.meta.dirname, '../../.data/m3m')
  const oldRounds = baseline.rounds.map(r => ({
    model: r.teacher.model, localDirectory: r.localDirectory, totals: r.totals,
    ...(existsSync(join(baselineRoot, r.localDirectory)) ? { times: timing(join(baselineRoot, r.localDirectory)) } : {}),
  }))
  const run = summary(dirs)
  const rounds = run.rounds.map(r => {
    const before = baseline.rounds.find(old => old.teacher.provider === r.teacher.provider)!
    const dir = join(data, r.localDirectory)
    const firstCourse = JSON.parse(readFileSync(join(dir, r.courses[0].course + '.json'), 'utf8'))
    return {
      model: r.teacher.model, localDirectory: r.localDirectory, cacheOnly: firstCourse.cacheOnly === true,
      startedAt: r.startedAt, endedAt: r.endedAt, totals: r.totals, times: timing(dir), usage: r.usage,
      balanceDeltaYuan: r.balanceDeltaYuan,
      courses: r.courses.map(c => {
        const old = before.courses.find(o => o.course === c.course)!
        const serious = c.lessons.filter(l => l.profile === 'serious' && l.outcome !== 'blocked')
        const stuck = c.lessons.filter(l => l.outcome === 'stuck').map(l => ({
          no: l.no, title: l.title, profile: l.profile, session: l.session,
          errors: l.issues?.filter(i => i.kind === '输出被拦').slice(-4).map(i => i.reason),
        }))
        return { course: c.course, scheduled: c.syllabus.length, serious: c.serious, seriousFullyPassed: serious.filter(l => l.completed).length,
          oldFinishedOnSameLessons: serious.filter(l => old.lessons.find(o => o.no === l.no && o.profile === l.profile)?.outcome === 'finished').length,
          outcomes: c.outcomes, retries: c.retries, visibleMs: c.visibleMs, stop: c.stop, stuck }
      }),
    }
  })
  const db = new DatabaseSync(join(data, 'charges.sqlite'), { readOnly: true })
  try {
    const billing = db.prepare(`SELECT run,round,role,model,COUNT(*) AS calls,ROUND(SUM(COALESCE(yuan,0)),8) AS estimatedYuan,
      SUM(yuan IS NULL) AS unconfirmed,ROUND(SUM(CASE WHEN yuan IS NULL THEN reserve ELSE 0 END),8) AS reservedYuan
      FROM charges GROUP BY run,round,role,model ORDER BY run,role`).all()
    return { format: 1, revision: run.revision, baseline: oldRounds, rounds, billing }
  } finally { db.close() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(compare(process.argv.slice(2)), null, 2))
}
