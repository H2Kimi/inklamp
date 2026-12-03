import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { regressions, rulesFor, titles, type Baseline, type Measures } from './config.ts'
import { steps, type Step, type StepResult } from './steps.ts'
import { emptyRecording, Tape, type Recording } from './tape.ts'
import type { openLive } from './live.ts'

const evalDir = fileURLToPath(new URL('./', import.meta.url))
const stepIds = Object.keys(steps) as Step[]
const round = (n: number) => Number(n.toFixed(8))
interface Result {
  step: Step
  metrics: Measures
  samples: StepResult['samples']
  checks: string[]
  calls: number
  elapsedMs: number
}
interface Report {
  date: string
  mode: 'replay' | 'record'
  results: Result[]
  errors: string[]
  spentYuan: number
  balanceDeltaYuan: number | null
  elapsedMs: number
  review?: string
}
export function markdown(r: Report): string {
  const cost = r.mode === 'record' ? '用量估算' : '本次花费'
  const lines = [`# 公开评测 · ${r.date}`, '',
    `${r.mode === 'record' ? '现场录制' : '离线回放'}，${r.errors.length ? '未通过' : '通过'}。${cost} ¥${r.spentYuan}，运行 ${r.elapsedMs} 毫秒。`,
    ...(r.balanceDeltaYuan === null ? [] : [`录制前后账户余额差 ¥${r.balanceDeltaYuan}。`]),
    '', '| 步骤 | 样本 | 质量指标 | 原录制估算 | 原录制延迟合计 |', '|---|---:|---|---:|---:|']
  for (const result of r.results) {
    const labels = rulesFor(result.step)
    const metrics = Object.entries(result.metrics).filter(([key]) => !['samples', 'recordedYuan', 'recordedMs'].includes(key))
    const quality = metrics.map(([key, v]) => `${labels[key][0]} ${Number(v.toFixed(4))}`).join('，')
    lines.push(`| ${titles[result.step]} | ${result.samples.length} | ${quality} | ¥${result.metrics.recordedYuan} | ${result.metrics.recordedMs} 毫秒 |`)
  }
  if (r.errors.length) lines.push('', '## 未通过的检查', '', ...r.errors.map(e => '- ' + e))
  if (r.review) lines.push('', r.review)
  lines.push('', '逐例对照、门槛检查和实际运行耗时见同名机器报告。', '')
  return lines.join('\n')
}

async function readData<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T
}

export async function run(argv: string[], root = evalDir) {
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: {
    step: { type: 'string' }, suite: { type: 'string' }, 'init-baseline': { type: 'boolean' },
  } })
  const [mode] = positionals
  if (positionals.length !== 1 || (mode !== 'record' && mode !== 'replay')) throw new Error('请选择 replay 或 record')
  const suite = values.suite
  if (suite && suite !== 'sim' && suite !== 'public') throw new Error('套件可选 public 或 sim')
  if (suite === 'sim') {
    if (values.step) throw new Error('模拟学生套件按整节课运行')
    return (await import('./sim/run.ts')).runSim(mode, values['init-baseline'], join(root, 'sim'))
  }
  if (values.step !== undefined && !Object.hasOwn(steps, values.step)) throw new Error(`步骤可选 ${stepIds.join('、')}`)
  const selected = values.step ? [values.step as Step] : stepIds
  const init = values['init-baseline']
  if (init && (mode !== 'record' || values.step)) throw new Error('首次建立基线必须完整录制八步')
  const basePath = join(root, 'baseline.json')
  let baseline: Baseline
  try {
    baseline = await readData<Baseline>(basePath)
    if (init) throw new Error('基线已经存在，请在复核报告后单独审查其改动')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    if (!init) throw new Error('缺少公开基线；请恢复基线文件，首次建库用 npm run eval:record -- --init-baseline')
    baseline = {}
  }

  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const report: Report = { date, mode, results: [], errors: [], spentYuan: 0, balanceDeltaYuan: null, elapsedMs: 0 }
  if (!values.step && !init) {
    for (const id of Object.keys(baseline)) {
      if (!Object.hasOwn(steps, id)) report.errors.push(`基线中的步骤 ${id} 没有运行`)
    }
  }
  const dataDir = process.env.EVAL_DATA_DIR || join(root, '../.data')
  await mkdir(dataDir, { recursive: true })
  const scratch = await mkdtemp(join(dataDir, 'm2r-eval-'))
  const atomic = async (dest: string, value: string) => {
    const temp = join(scratch, randomUUID())
    await writeFile(temp, value)
    await rename(temp, dest)
  }
  const save = (dest: string, data: unknown) => atomic(dest, JSON.stringify(data, null, 2) + '\n')
  const start = performance.now(), originalFetch = globalThis.fetch
  let live: ReturnType<typeof openLive> | undefined
  let before: number | undefined
  let networkAttempts = 0
  const clean = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e)
    return live ? live.redact(msg) : msg
  }
  try {
    if (mode === 'record') {
      const { openLive, LIMIT } = await import('./live.ts')
      const limit = Number(process.env.EVAL_BUDGET) > 0 ? Number(process.env.EVAL_BUDGET) : LIMIT
      live = openLive(join(dataDir, 'public-eval-cache'), limit)
      before = await live.balance()
    } else {
      globalThis.fetch = async () => { networkAttempts++; throw new Error('离线回放禁止联网') }
    }
    for (const step of selected) {
      const t0 = performance.now()
      const path = join(root, 'recordings', step + '.json')
      try {
        let recording = emptyRecording()
        if (!live) {
          try { recording = await readData<Recording>(path) }
          catch { throw new Error('录制缺失或损坏，请用 npm run eval:record 重新录制') }
        }
        const previous = live ? await readData<Recording>(path).catch(() => undefined) : undefined
        const tape = new Tape(recording, live?.client, live?.selection.model, previous)
        const result = await steps[step](tape)
        tape.finish()
        const metrics = { ...result.metrics, samples: result.samples.length,
          recordedYuan: round(recording.calls.reduce((s, e) => s + e.yuan, 0)),
          recordedMs: recording.calls.reduce((s, e) => s + e.ms, 0),
        }
        const checks = regressions(step, metrics, init ? metrics : baseline[step])
        if (init) baseline[step] = metrics
        if (live) {
          const contents = JSON.stringify(recording, null, 2) + '\n'
          if (live.redact(contents) !== contents) throw new Error('录制中存在敏感内容，已停止写入')
          await atomic(path, contents)
        }
        report.results.push({ step, ...result, metrics, checks, calls: recording.calls.length, elapsedMs: Math.round(performance.now() - t0) })
        report.errors.push(...checks.map(c => `${titles[step]}：${c}`))
        console.log(`${titles[step]}，${result.samples.length} 个样本，${checks.length ? '超出门槛' : '通过'}`)
      } catch (e) {
        report.errors.push(`${titles[step]}：${clean(e)}`)
        if (live) break
      }
    }
  } catch (e) {
    report.errors.push(clean(e))
  } finally {
    globalThis.fetch = originalFetch
    if (networkAttempts) report.errors.push(`回放中发生了 ${networkAttempts} 次联网尝试`)
    if (live) {
      report.spentYuan = round(live.spent())
      if (before !== undefined) {
        try { const after = await live.balance(); if (after !== undefined) report.balanceDeltaYuan = round(before - after) }
        catch (e) { report.errors.push(clean(e)) }
      }
    }
    try {
      report.elapsedMs = Math.round(performance.now() - start)
      if (init && !report.errors.length) {
        await writeFile(basePath, JSON.stringify(baseline, null, 2) + '\n', { flag: 'wx' })
      }
      const suffix = values.step ? `.${mode}.${values.step}` : mode === 'replay' ? '.replay' : ''
      const stem = date + suffix + (report.errors.length ? '.failed' : '')
      const reportDir = process.env.EVAL_REPORT_DIR || join(root, 'reports')
      await mkdir(reportDir, { recursive: true })
      const name = join(reportDir, stem)
      await save(name + '.json', report)
      await atomic(name + '.md', markdown(report))
      console.log(`报告 ${name}.md，${mode === 'record' ? '用量估算' : '本次花费'} ¥${report.spentYuan}`)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  for (const e of report.errors) console.error(e)
  const publicCode = report.errors.length ? 1 : 0
  if (!values.step && !suite && !init) {
    const simCode = await (await import('./sim/run.ts')).runSim(mode, false, join(root, 'sim'))
    if (mode === 'replay' && root === evalDir) {
      const rows = await (await import('./audit/calibration.ts')).calibrate('replay')
      const correct = rows.filter(r => r.actual === r.expected).length
      console.log(`讲解核对校准，${correct}/${rows.length} 条符合预期`)
      if (correct !== rows.length) return 1
    }
    return publicCode || simCode
  }
  return publicCode
}

if (import.meta.main) {
  try { process.exitCode = await run(process.argv.slice(2)) }
  catch (e) { console.error(e instanceof Error ? e.message : '评测未完成'); process.exitCode = 1 }
}
