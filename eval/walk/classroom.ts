import { randomUUID } from 'node:crypto'
import type { LlmClient } from '@exam/core'
import { plotHistory } from '@exam/core/plot/stream.ts'
import { actions, eventsOf, type Done, type Payload } from '../sim/adapter.ts'
import { fixedFixtureId, type Classroom, type TeacherSample } from '../sim/host.ts'
import { choose, type Student } from './student.ts'

export const ROUND_LIMIT = 12
export const RETRIES = 3
export interface Spot { key: string; title: string; rounds: number; attempts: number; ms: number; visibleMs: number[]; modelMs: number[];
  retries: number; shown: number; omitted: number; cached: number; errors: Record<string, number>; passed: boolean; deferred: boolean }
export interface Issue { kind: string; reason: string; session: string; round: number; attempt: number; segment: string; action: string; checkId?: string;
  input?: string; quote: string; modelQuote?: string; status?: number }
export interface LessonResult { no: number; title: string; profile: Student; session: string; outcome: 'finished' | 'stuck' | 'blocked';
  completed: boolean; ms: number; spots: Spot[]; issues: Issue[]; reviewed?: string }
export interface Observers {
  begin(): void
  raw(): TeacherSample | undefined
  warnings(): string[]
  blocked(): string
  trace(row: object): void
}
export const plotOmitted = (s: string) => /已略过此图|作图规格过长|同一轮只展示一张图|忽略模型提供的成品图数据/.test(s)
export function reasonOf(message: string) {
  return ['题目里带出了答案', '没有配好新题和答案', '数值答案没有核对好', '重复了旧题', '题面和图上的数字不一致', '小题没拆完整', '回复没有写完整',
    '回复到一半断开', '模型输出几次都不合格', '暂时没找到不同的同类题', '服务器内部错误'].find(s => message.includes(s)) ?? message.slice(0, 150)
}
class RequestFault extends Error {
  kind: string
  status?: number
  constructor(kind: string, message: string, status?: number) { super(message); this.kind = kind; this.status = status }
}

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    const text = await r.text()
    let message = text.slice(0, 180)
    try { message = JSON.parse(text).error || message } catch { /* 有些故障只返回纯文字 */ }
    throw new RequestFault('请求失败', message, r.status)
  }
  return r.json() as Promise<T>
}

// 以可见正文的第一个非空 delta 为首字。student 回显和响应头均不能替代它。
async function readTurn(r: Response, visible: () => void): Promise<Done> {
  if (!r.ok) await json(r)
  if (!r.body || !r.headers.get('content-type')?.includes('text/event-stream')) throw new RequestFault('流中断', '课堂没有返回事件流')
  let buffer = '', done: Done | undefined, first = true, text = '', student = false
  const decoder = new TextDecoder()
  const consume = (block: string) => {
    for (const e of eventsOf(block)) {
      if (e.name === 'error') {
        const msg = String(e.data.error)
        const refused = /数值答案没有核对好|重复了旧题|题目里带出了答案|没有配好新题和答案|题面和图上的数字不一致|小题没拆完整|回复没有写完整/.test(msg)
        throw new RequestFault(refused ? '输出被拦' : /断开|已取消/.test(msg) ? '流中断' : '流内错误', msg, refused ? 502 : undefined)
      }
      if (done || (!student && e.name !== 'student')) throw new RequestFault('流中断', '课堂事件顺序不完整')
      if (e.name === 'student') student = true
      if (e.name === 'delta') {
        text += e.data.text
        if (first && e.data.text?.trim()) { first = false; visible() }
      }
      if (e.name === 'done') done = e.data as Done
    }
  }
  for await (const bytes of r.body) {
    buffer += decoder.decode(bytes, { stream: true })
    const parts = buffer.split(/\r?\n\r?\n/)
    buffer = parts.pop()!
    for (const part of parts) consume(part)
  }
  consume(buffer + decoder.decode())
  if (!done) throw new RequestFault('流中断', '没有收到课堂完成回执')
  if (text && text.trimEnd() !== done.turn.text.trimEnd()) throw new RequestFault('流中断', '收到的正文与完成回执不同')
  return done
}

function spot(key: string, title: string): Spot {
  return { key, title, rounds: 0, attempts: 0, ms: 0, visibleMs: [], modelMs: [], retries: 0, shown: 0, omitted: 0,
    cached: 0, errors: {}, passed: false, deferred: false }
}
export async function walkLesson(host: Classroom, prefix: string, lesson: { no: number; title: string; id: string }, course: string,
  profile: Student, student: LlmClient, obs: Observers, limit = ROUND_LIMIT, decide = choose): Promise<LessonResult> {
  const started = performance.now(), { no, title } = lesson
  const result: LessonResult = { no, title, profile, session: '', outcome: 'stuck', completed: false, ms: 0, spots: [], issues: [] }
  const opening = spot('open', '开课')
  result.spots.push(opening)
  let current = opening, page: Payload | undefined, round = 0, action = 'open', input: string | undefined
  let submissionId: string | undefined, checkId: string | undefined, path = '', visible: number | null = null
  const issue = (kind: string, message: string, attempt: number, status?: number) => {
    const raw = obs.raw()?.text
    const record: Issue = { kind, reason: reasonOf(message), session: result.session, round, attempt, segment: current.key, action,
      ...(checkId && { checkId }), ...(input && { input: input.slice(0, 200) }), quote: message.slice(0, 250), ...(status && { status }),
      ...(raw && { modelQuote: plotHistory(raw).slice(-240) }) }
    result.issues.push(record)
    current.errors[record.reason] = (current.errors[record.reason] ?? 0) + 1
  }
  async function tryRequest<T>(fn: (start: number) => Promise<T>, recover?: () => Promise<T | undefined>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const start = performance.now()
      obs.begin(); visible = null
      current.attempts++
      if (attempt > 1) current.retries++
      try {
        return await fn(start)
      } catch (e) {
        if (obs.blocked()) throw new Error(obs.blocked())
        const fault = e instanceof RequestFault ? e : new RequestFault('流中断', e instanceof Error ? e.message : String(e))
        issue(action === 'finish' ? '下课失败' : fault.kind, fault.message, attempt, fault.status)
        if (recover) {
          try {
            const recovered = await recover()
            if (recovered !== undefined) return recovered
          } catch (readError) { issue('刷新失败', String(readError), attempt) }
        }
        if (attempt > RETRIES) {
          issue('请求卡死', '同一请求首次失败后又重试三次，仍未成功', attempt)
          throw fault
        }
      } finally {
        const reply = obs.raw(), ms = Math.round(performance.now() - start)
        current.ms += ms
        if (visible !== null) current.visibleMs.push(visible)
        if (reply?.cached) current.cached++
        else if (reply?.firstTokenMs != null) current.modelMs.push(reply.firstTokenMs)
        const warnings = obs.warnings()
        for (const warning of warnings.filter(plotOmitted)) {
          current.omitted++
          issue('图被略过', warning, attempt)
        }
        obs.trace({ session: result.session, course, lesson: no, profile, segment: current.key, round, action, input, checkId, submissionId, attempt,
          ms, visibleMs: visible, modelMs: reply?.firstTokenMs, cached: reply?.cached, raw: reply?.text, warnings })
      }
    }
  }
  try {
    page = await tryRequest(() => fixedFixtureId(`${course}/${profile}/${no}/题组`, async () =>
      json<Payload>(await host.request(prefix + '/lessons/' + encodeURIComponent(lesson.id) + '/sessions', { restart: false }))))
    result.session = page.session.id
    path = '/api/lessons/sessions/' + encodeURIComponent(result.session)
    const segments = page.plan.segments.map(s => spot(s.key, s.title))
    result.spots.push(...segments)
    while (!page.session.end) {
      round++
      const before: Payload = page, gate = before.session.gate
      checkId = gate?.checkId
      const index = segments.findIndex(s => s.key === before.session.segmentKey)
      if (index < 0) throw new Error('课表和当前段号不同')
      current = segments[index]; action = 'student'; input = undefined
      obs.begin()
      let move
      try {
        move = await decide(profile, no, round, before, () => host.reference(result.session, checkId!).input, student)
      } catch (e) {
        // 模型学生偶尔没有按约定给出短答案。留证后，再请它作答，避免误报产品卡住。
        if (obs.blocked()) throw e
        issue('学生失败', String(e), 1)
        move = await decide(profile, no, round, before, () => host.reference(result.session, checkId!).input, student)
      }
      action = actions[move.action]
      input = move.text
      const advancing = (action === 'next' && gate?.phase === 'passed') || action === 'skip'
      if (advancing && segments[index + 1]) current = segments[index + 1]
      if (current.rounds >= limit) {
        issue('段内卡死', `该段已进行 ${limit} 轮仍未能过关`, 0)
        break
      }
      current.rounds++
      submissionId = randomUUID()
      const body = action === 'check' ? { action, checkId, answer: input, confidence: 'maybe', seconds: 15 }
        : { action, checkId, text: input }
      const refresh = async () => json<Payload>(await host.request(path))
      const record = (saved: Payload, d?: Done) => {
        const turn = saved.turns.at(-1)
        if (!turn || (d && (turn.seq !== d.turn.seq || turn.text !== d.turn.text || saved.session.segmentKey !== d.session.segmentKey ||
          saved.session.gate?.phase !== d.session.gate?.phase || saved.session.gate?.checkId !== d.session.gate?.checkId))) {
          throw new RequestFault('进度异常', '完成回执与刷新后的课堂不一致')
        }
        const changed = turn.seq > (before.turns.at(-1)?.seq ?? 0)
        if (changed) current.shown += (turn.text.match(/^```plot\r?\n\{"plotVersion":1,/gm) || []).length
        if (saved.session.gate?.phase === 'passed') segments.find(s => s.key === saved.session.segmentKey)!.passed = true
        if (action === 'skip' && saved.session.progress.skipped > before.session.progress.skipped) segments[index].deferred = true
        if (saved.session.segmentKey !== before.session.segmentKey && !advancing) issue('进度异常', '未过关的段在普通操作后被推进', 1)
        obs.trace({ course, lesson: no, profile, session: result.session, round, action, input, submissionId, before: before.session, after: saved.session, turn })
        return saved
      }
      page = await tryRequest(async start => {
        const d = await readTurn(await host.request(path + '/turns', body, submissionId), () => { visible = Math.round(performance.now() - start) })
        return record(await refresh(), d)
      }, async () => {
        const saved = await refresh()
        if (saved.turns.length > before.turns.length) return record(saved)
        if (action === 'skip' && saved.session.gate?.phase === 'deferred') return
        if (JSON.stringify(saved.session.gate) !== JSON.stringify(before.session.gate)) throw new Error('失败回复改变了待答题')
      })
    }
    if (page.session.end) {
      current = spot('finish', '下课'); result.spots.push(current)
      action = 'finish'; input = undefined; checkId = undefined; round++
      const verify = async () => {
        const saved = await json<Payload>(await host.request(path))
        const syllabus = await json<{ syllabus: { chapters: { lessons: { id: string; status: string }[] }[] } }>(await host.request(prefix + '/syllabus'))
        const status = syllabus.syllabus.chapters.flatMap(c => c.lessons).find(l => l.id === lesson.id)?.status
        if (saved.session.status !== 'finished' || status !== saved.lesson.status) throw new RequestFault('下课失败', '下课或刷新后的课表状态不一致')
        result.completed = status === 'done'
        if (profile === 'serious' && !result.completed) issue('进度异常', '走到最后一段并下课，课程表仍未记为完成', 1)
        return saved
      }
      await tryRequest(async () => { await json(await host.request(path + '/finish', {})); return verify() }, async () => {
        const saved = await json<Payload>(await host.request(path))
        if (saved.session.status === 'finished') return verify()
      })
      result.outcome = 'finished'
    }
  } catch (e) {
    if (obs.blocked() || action === 'student') {
      result.outcome = 'blocked'
      issue(obs.blocked() ? '评测受限' : '学生失败', obs.blocked() || String(e), 0)
    } else if (!result.issues.length || !(e instanceof RequestFault)) issue('走查异常', String(e), 0)
  }
  result.ms = Math.round(performance.now() - started)
  return result
}
