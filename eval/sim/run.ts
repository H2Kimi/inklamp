import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { llm, tutor } from '@exam/core'
import { openLesson } from './adapter.ts'
import { inspect } from './checks.ts'
import { openClassroom } from './host.ts'
import { judgeFacts, judgeSession } from './judge.ts'
import { markdown, regressions, rounded, summarize, type Baseline, type Recording, type Result } from './report.ts'
import { personas, studentMove } from './students.ts'
import { ClassTape, SIM_OUTPUT } from './tape.ts'
import { astra, openLive, selectModel, sol } from '../live.ts'

export async function runSim(mode: 'record' | 'replay', init = false, root = import.meta.dirname): Promise<number> {
  const limit = Number(process.env.EVAL_BUDGET || 1.5)
  const data = process.env.EVAL_DATA_DIR || join(root, '../../.data')
  async function read<T>(name: string, dir = root): Promise<T> { return JSON.parse(await readFile(join(dir, name), 'utf8')) as T }
  if (init && mode !== 'record') throw new Error('首次建基线需要现场录制')
  let base: Baseline | undefined
  try { base = await read<Baseline>('baseline.json') }
  catch (e) { if (!init || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('缺少有效的模拟学生基线') }
  if (init && base) throw new Error('模拟学生基线已经存在，请单独审查门槛')
  const saved = await readFile(join(root, 'recording.json'), 'utf8').catch(e => {
    if (mode === 'record' && e.code === 'ENOENT') return ''
    throw new Error('模拟学生录制缺失或损坏，请运行 npm run eval:sim:record')
  })
  const previous: Recording | undefined = saved ? JSON.parse(saved) : undefined
  // 中途断开也保留已录的真实调用。回放逐次核对指纹，缺少后半节仍会失败。
  const partialName = 'm3j-sim-partial.json'
  function readPartial(name: string, dir: string) {
    return read<{ baseSha256: string; sessions: Recording['sessions'] }>(name, dir).catch(e => {
      if (e.code !== 'ENOENT') throw e
      return undefined
    })
  }
  const baseSha256 = createHash('sha256').update(saved).digest('hex')
  const savedByPersona = new Map<string, Recording['sessions'][number]>()
  const partials = [await readPartial('recording.partial.json', root)]
  if (mode === 'record') partials.push(await readPartial(partialName, data))
  for (const partial of partials) {
    if (partial?.baseSha256 === baseSha256) for (const session of partial.sessions) savedByPersona.set(session.id, session)
  }
  if (previous) previous.sessions = previous.sessions.map(s => savedByPersona.get(s.id) ?? s)
  const rec: Recording | undefined = mode === 'record' ? {
    format: 1, revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    balanceDeltaYuan: 0, estimatedYuan: 0, chargedEstimate: 0, sessions: [],
  } : previous
  if (!rec || rec.format !== 1 || !Array.isArray(rec.sessions)) throw new Error('模拟课堂录制格式有变')
  if (mode === 'replay' && (rec.sessions.length !== personas.length || rec.sessions.some((s, i) => s.id !== personas[i].id || !Array.isArray(s.calls) || !Array.isArray(s.moves)))) {
    throw new Error('录制中的学生与当前场景不一致，请重新录制')
  }

  await mkdir(data, { recursive: true })
  const scratch = await mkdtemp(join(data, 'm3j-eval-'))
  const transport = globalThis.fetch
  let live: ReturnType<typeof openLive> | undefined, reviewer: ReturnType<typeof openLive> | undefined, before: number | undefined, forbidden = 0
  const results: Result[] = []
  const incomplete: string[] = []
  try {
    if (mode === 'record') {
      // 失败后再录也能复用已收到的公开回复。只有录制才会读取凭证或创建缓存。
      const selected = selectModel(process.env.EVAL_PROVIDER, process.env.EVAL_MODEL, sol)
      const budget = llm.createLlmBudget(limit)
      const dir = join(data, 'm3j-sim-cache')
      live = openLive(dir, limit, selected, transport, SIM_OUTPUT, budget)
      reviewer = openLive(dir, limit, astra, transport, SIM_OUTPUT, budget)
      before = await live.balance()
      rec.selection = live.selection
      rec.reviewer = reviewer.selection
    } else {
      globalThis.fetch = async () => { forbidden++; throw new Error('离线课堂只允许访问本轮的本机端口') }
    }
    for (const [i, p] of personas.entries()) {
      const entries: Recording['sessions'][number] = live ? { id: p.id, calls: [], moves: [] } : rec.sessions[i]
      const tape = new ClassTape(entries.calls, live?.client, init ? undefined : previous?.sessions.find(s => s.id === p.id)?.calls,
        rec.selection, { selection: rec.reviewer ?? astra, client: reviewer?.client })
      const host = await openClassroom(join(scratch, p.id), tape.client('teacher'), transport)
      try {
        const classroom = await openLesson(host, p.id, p.course, p.lessonNo, p.base)
        const { session } = classroom
        const moves = p.script?.length ?? p.maxMoves ?? 5
        for (let n = 0; n <= moves; n++) {
          const move = n === 0 ? { action: 'start' as const } : await studentMove(p, n - 1, session, classroom.pending(), tape.client('student'))
          const recorded = entries.moves[n]
          if (!live && !recorded) throw new Error(`第 ${n + 1} 轮尚无录制`)
          if (!live && !isDeepStrictEqual(recorded.move, move)) throw new Error(`第 ${n + 1} 轮的学生动作与录制不同`)
          tape.lastText = undefined
          const turn = await classroom.send(live ? move : recorded.move)
          if (live) entries.moves.push({ move, student: turn.student })
          else if (turn.student !== recorded.student) throw new Error('课堂复述的学生原话与录制不同')
          const raw = tape.lastText as string | undefined
          if (raw !== undefined) {
            const split = tutor.splitMeta(raw)
            turn.metaOk &&= tutor.parseMeta(split.metaRaw).ok
            if (!turn.metaOk) turn.metaExcerpt = (split.metaRaw || raw).slice(-240)
          }
          if (turn.after.end) break
        }
        if (entries.moves.length !== session.turns.length) throw new Error('学生轮次未回放完整')
        await classroom.finish()
        const findings = [...inspect(session), ...await judgeSession(session, tape.client('judge'))]
        const facts = await judgeFacts(session, tape.client('factJudge'))
        tape.finish()
        results.push({ session, findings, facts })
        if (live) rec.sessions.push(entries)
        console.log(`${p.name}，${session.turns.length} 轮，规则依据 ${findings.length} 条，事实审稿意见 ${facts.length} 条`)
      } catch (e) {
        if (live) throw e
        // 各人设使用独立的课堂。缺一段录制也要继续检查其他人设，整套回放仍以失败退出。
        const reason = tape.error ?? e
        incomplete.push(`${p.name}：${reason instanceof Error ? reason.message : '回放未完成'}`)
      } finally {
        await host.close()
        if (live && saved && entries.calls.length) {
          savedByPersona.set(p.id, entries)
          await save(join(data, partialName), { baseSha256, sessions: [...savedByPersona.values()] })
        }
      }
    }
    if (forbidden) throw new Error(`回放期间发生 ${forbidden} 次外部请求`)
    if (live) {
      rec.estimatedYuan = rounded(rec.sessions.flatMap(s => s.calls).reduce((sum, c) => sum + c.yuan, 0))
      rec.chargedEstimate = rounded(live.spent())
      const after = await live.balance()
      rec.balanceDeltaYuan = before === undefined || after === undefined ? null : rounded(before - after)
    }
    const thresholds = base ?? { revision: rec.revision, rows: summarize(results) }
    const errors = [...incomplete, ...regressions(results, thresholds)]
    const md = markdown(results, rec, mode, errors, !live && savedByPersona.size > 0, thresholds)
    const machine = { mode, spentYuan: live ? rec.chargedEstimate : 0, balanceDeltaYuan: live ? rec.balanceDeltaYuan : 0,
      counts: summarize(results), errors, results }
    async function save(path: string, value: unknown) {
      const contents = typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n'
      if (live && live.redact(contents) !== contents) throw new Error('输出含敏感内容，已停止写入')
      const tmp = join(scratch, 'writing')
      await writeFile(tmp, contents)
      await rename(tmp, path)
    }
    const output = join(data, 'm3j-sim-reports')
    await mkdir(output, { recursive: true })
    await save(join(output, mode + '.json'), machine)
    await save(join(output, mode + '.md'), md)
    if (live) {
      // 全套完成才替换录制。超出门槛的现场对话也保留，门槛只能单独改。
      await save(join(root, 'recording.json'), rec)
      await save(join(root, 'report.md'), md)
      if (init && !errors.length) await writeFile(join(root, 'baseline.json'), JSON.stringify(thresholds, null, 2) + '\n', { flag: 'wx' })
    }
    console.log(`模拟课堂报告 ${relative(process.cwd(), join(output, mode + '.md'))}，本次${live ? '用量估算' : '花费'} ¥${machine.spentYuan}`)
    for (const e of errors) console.error(e)
    return errors.length ? 1 : 0
  } catch (e) {
    if (live) console.error(`录制中断，已记用量估算 ¥${rounded(live.spent())}`)
    throw new Error(live ? live.redact(e instanceof Error ? e.message : '课堂录制失败') : e instanceof Error ? e.message : '课堂回放失败')
  } finally {
    globalThis.fetch = transport
    await rm(scratch, { recursive: true, force: true })
  }
}
