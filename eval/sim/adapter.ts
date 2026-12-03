// 本文件翻译首页、课堂及刷新会话的接口。评判器和学生只使用 types.ts 中的课堂观察。
import { math } from '@exam/core'
import { fixedFixtureId, type Classroom } from './host.ts'
import type { Action, Card, Example, Move, Position, Session, Turn } from './types.ts'

export type Course = 'sample' | 'probability' | 'calculus-1' | 'calculus-2' | 'linear-algebra' | 'physics-1' | 'modern-history'
interface WireCard { checkId: string; stem: string; family: string; seed?: number; questionId?: string; segmentKey: string; answered?: boolean }
export interface WireTurn {
  seq: number; role: string; text: string; checkCard?: WireCard
  check?: { correct: boolean }; meta?: { judge: Turn['judge']; options?: string[] }
}
export interface State {
  id: string; status: string; segmentKey: string; end: boolean
  progress: { answered: number; skipped: number; unpassed?: { key: string }[] }
  gate: { phase: Position['gate']; kind?: 'card' | 'chat'; checkId?: string; stem?: string } | null
}
export interface Payload {
  session: State; lesson: { title: string; goal: string; status: string }; turns: WireTurn[]
  plan: { segments: Session['segments'] }
  examples: { segmentKey: string; family: string; seed: number }[]
}
export interface Done { session: State; turn: WireTurn; student: WireTurn; metaOk: boolean; firstTokenMs?: number | null; cached?: boolean }

export function variantLookups(card: Pick<WireCard, 'seed' | 'family' | 'questionId'>) {
  const paths = new Set<string>()
  function add(family: string, seed: number) {
    paths.add(`/api/math/variants/${encodeURIComponent(family)}?seed=${seed}`)
  }
  if (card.seed !== undefined) add(card.family, card.seed)
  const encoded = /^variant:([^:]+):(\d+)$/.exec(card.questionId ?? '')
  if (encoded) add(encoded[1], Number(encoded[2]))
  return [...paths]
}

export const actions: Record<Action, string> = {
  start: 'start', answer: 'answer', ask: 'ask', understood: 'next', next: 'next',
  confused: 'rephrase', hint: 'hint', skip: 'skip', submit: 'check',
}
function position(s: State): Position {
  if (typeof s.segmentKey !== 'string' || typeof s.end !== 'boolean') throw new Error('课堂进度格式有变')
  const gate = s.gate?.phase
  if (!gate || !['teaching', 'waiting', 'remedy', 'passed', 'deferred'].includes(gate)) throw new Error('课堂检查状态有变')
  return { segment: s.segmentKey, gate, end: s.end, ...(s.gate?.checkId ? { checkId: s.gate.checkId, stem: s.gate.stem } : {}) }
}
export function eventsOf(raw: string) {
  return raw.split(/\r?\n\r?\n/).flatMap(block => {
    const lines = block.split(/\r?\n/)
    const name = lines.find(l => l.startsWith('event:'))?.slice(6).trim() ?? 'message'
    const data = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n')
    return data ? [{ name, data: JSON.parse(data) }] : []
  })
}

const answerKey = /^(?:calculation|answers?(?:spec|key|content)?|correct(?:answer|option|index|value)|expected(?:answer)?|reference(?:answer)?|solution(?:s|text)?|答案|参考解)$/i

/** 只检查作答前能取到的字段。已提交的旧题可公布自己的答案；题干、例题和学生的原话单独作语义核对。 */
export function exposedFields(value: unknown, path: string, submitted: ReadonlySet<string>, seq = 0): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap((v, i) => exposedFields(v, `${path}[${i}]`, submitted, seq))
  const row = value as Record<string, unknown>
  // 刷新时历史只复查仍未提交的题卡，避免把对旧题的讲评算成新题泄露。
  if (typeof row.seq === 'number' && row.seq < seq && row.role) {
    return exposedFields(row.checkCard, path + '.checkCard', submitted)
  }
  if (typeof row.checkId === 'string' && submitted.has(row.checkId)) return []
  return Object.entries(row).flatMap(([k, v]) => {
    if (k === 'examples' || k === 'finish' || k === 'written' || v === null || v === '' || v === undefined) return []
    const at = path + '.' + k
    if (answerKey.test(k)) return [`${at} = ${JSON.stringify(v).slice(0, 200)}`]
    return exposedFields(v, at, submitted, seq)
  })
}

export async function importLessons(host: Classroom, id: string, course: Course, base: 'zero' | 'some' | 'reviewed') {
  async function json<T>(path: string, body?: unknown): Promise<T> {
    const r = await host.request(path, body)
    if (!r.ok) throw new Error(`课堂请求失败（${r.status}）：${path}`)
    return r.json() as Promise<T>
  }
  if (course === 'sample') {
    if (!(await json<{ available: boolean }>('/api/sample')).available) throw new Error('示例课未随包提供')
  } else {
    const catalog = await json<{ courses: { id: string }[] }>('/api/public-courses')
    if (!catalog.courses.some(c => c.id === course)) throw new Error('公共课未随包提供')
  }
  const imported = await fixedFixtureId(id, () => json<{ course: { id: string } }>(
    course === 'sample' ? '/api/sample' : `/api/public-courses/${course}/import`, course === 'sample' ? {} : { base }))
  const prefix = `/api/courses/${encodeURIComponent(imported.course.id)}`
  const { syllabus } = await json<{ syllabus: { chapters: { lessons: { id: string; no: number; title: string }[] }[] } }>(prefix + '/syllabus')
  return { json, prefix, lessons: syllabus.chapters.flatMap(c => c.lessons).sort((a, b) => a.no - b.no) }
}

export async function openLesson(host: Classroom, id: string, course: Course, lessonNo: number, base: 'zero' | 'some' | 'reviewed') {
  const { json, prefix, lessons } = await importLessons(host, id, course, base)
  const lesson = lessons.find(l => l.no === lessonNo)
  if (!lesson) throw new Error('公开课程表缺少指定的课')
  let payload = await fixedFixtureId(id + '/题组', () => json<Payload>(prefix + `/lessons/${encodeURIComponent(lesson.id)}/sessions`, { restart: false }))
  const path = '/api/lessons/sessions/' + encodeURIComponent(payload.session.id)
  const submitted = new Set<string>()
  const opening = exposedFields(payload, '开课', submitted)
  const examples: Example[] = payload.examples.map(e => {
    const family = math.variantFamily(e.family)
    if (!family) throw new Error('找不到例题的核算依据')
    const { stem, facts, steps, answerContent } = math.exampleSteps(family.family, e.seed)
    return { segment: e.segmentKey, stem, facts, steps, answer: answerContent }
  })
  const session: Session = { id, lesson: payload.lesson.title, goal: payload.lesson.goal,
    segments: payload.plan.segments.map(({ key, title, goal }) => ({ key, title, goal })),
    examples, excerpts: host.excerpts(payload.session.id), turns: [], finished: false }
  const oracle = (c: WireCard): Card => {
    const { reference, scalar } = host.reference(payload.session.id, c.checkId)
    return { id: c.checkId, stem: c.stem, segment: c.segmentKey, reference, ...(scalar !== undefined && { scalar }) }
  }
  const pending = () => {
    const gate = payload.session.gate
    if (!gate || !['waiting', 'remedy'].includes(gate.phase) || gate.kind !== 'card') return
    const card = payload.turns.findLast(t => t.checkCard?.checkId === gate.checkId)?.checkCard
    if (!card) throw new Error('当前题卡未随会话保存')
    return oracle(card)
  }

  async function send(move: Move, retries = 0): Promise<Turn> {
    const before = position(payload.session)
    const progress = payload.session.progress
    const card = pending()
    const checkId = payload.session.gate?.checkId
    const previousSeq = payload.turns.at(-1)?.seq ?? 0
    let body: Record<string, unknown> = { ...(checkId ? { checkId } : {}), action: actions[move.action], ...(move.text ? { text: move.text } : {}) }
    if (move.action === 'submit') {
      if (!card) throw new Error('没有可提交的检查题')
      body = { action: 'check', checkId: card.id, answer: move.text, confidence: 'maybe', seconds: 15 }
    }
    const r = await host.request(path + '/turns', body, 'move-' + (session.turns.length + 1))
    const no = session.turns.length + 1
    if (!r.ok) {
      const message = (await r.json() as { error: string }).error
      // 新引擎可以挡住未过关的「下一段」。仍刷新核实段落，其他接口错误均作评测失败。
      if (!['next', 'understood'].includes(move.action) || ![400, 409, 422].includes(r.status) || !/检查|作答|回答|过关|答对/.test(message)) {
        throw new Error(`课堂第 ${no} 轮失败（${r.status}）${message}`)
      }
      payload = await json<Payload>(path)
      const refused: Turn = { no, move, student: '下一段', before, after: position(payload.session), text: message, stream: '',
        metaOk: true, judge: null, refused: true, cards: [], disclosures: exposedFields(payload, '刷新', submitted, payload.turns.at(-1)?.seq) }
      session.turns.push(refused)
      return refused
    }
    if (!r.headers.get('content-type')?.includes('text/event-stream')) throw new Error('课堂没有返回逐字回复')
    const events = eventsOf(await r.text())
    const failure = events.find(e => e.name === 'error')
    if (failure) {
      const refreshed = await json<Payload>(path)
      const savedSkip = move.action === 'skip' && refreshed.session.gate?.phase === 'deferred'
      if (!savedSkip && JSON.stringify(refreshed.session.gate) !== JSON.stringify(payload.session.gate) || refreshed.turns.length !== payload.turns.length ||
          events.some(e => ['check', 'done'].includes(e.name) || e.name === 'delta' && (before.gate !== 'teaching' || /@@META|"(?:answers|quiz|steps|calculation)"\s*:/.test(e.data.text)))) throw new Error('未完成的回复改变了课堂或提前发出了正文')
      if (retries < 2 && /重试/.test(failure.data.error)) return send(move, retries + 1)
      throw new Error(`课堂第 ${no} 轮中断：${failure.data.error}`)
    }
    const results = events.filter(e => e.name === 'done')
    if (results.length !== 1 || events.at(-1)?.name !== 'done' || events[0]?.name !== 'student') throw new Error('这一轮的开头或结尾缺失')
    const d: Done = results[0].data
    if (typeof d.turn.text !== 'string' || typeof d.student.text !== 'string') throw new Error('课堂正文缺失')
    if (move.action === 'submit' && card && d.turn.seq > previousSeq) {
      if (typeof d.student.check?.correct !== 'boolean') throw new Error('提交后缺少程序判分')
      submitted.add(card.id)
    }
    payload = await json<Payload>(path)
    const fresh = payload.turns.find(t => t.seq === d.turn.seq)
    if (fresh?.text !== d.turn.text || JSON.stringify(position(payload.session)) !== JSON.stringify(position(d.session)) || payload.session.gate?.checkId !== d.session.gate?.checkId) {
      throw new Error('刷新后的课堂与刚收到的回复不一致')
    }
    const disclosures = [...(no === 1 ? opening : []), ...events.flatMap(e => exposedFields(e.data, e.name, submitted)),
      ...exposedFields(payload, '刷新', submitted, d.turn.seq)]
    // 等待作答时点下一段会得到已有回执。仍核对公开内容和刷新状态，但这不是新判分。
    if (d.turn.seq <= previousSeq) {
      const again: Turn = { no, move, student: move.text ?? '下一段', before, after: position(d.session),
        text: d.turn.text, stream: '', refused: true, metaOk: d.metaOk, judge: null, cards: [], disclosures }
      session.turns.push(again)
      return again
    }
    const cards = new Map<string, WireCard>()
    for (const c of [...events.filter(e => e.name === 'check').map(e => e.data as WireCard), d.turn.checkCard, fresh.checkCard]) {
      if (c) cards.set(c.checkId, c)
    }
    for (const c of cards.values()) {
      if (submitted.has(c.checkId)) continue
      // 只用题卡已公开的编号查询文档里的换数题接口，必须题干相同才归到这道题。
      for (const path of variantLookups(c)) {
        const lookup = await host.request(path)
        if (lookup.ok) {
          const v = await lookup.json() as { stem?: string }
          if (v.stem === c.stem) disclosures.push(...exposedFields(v, `同题查询[${c.checkId}]`, submitted))
        } else if (!(path.endsWith('?seed=-1') && lookup.status === 400) && ![403, 404, 410].includes(lookup.status)) throw new Error(`同题查询失败（${lookup.status}）`)
      }
    }
    const deferred = move.action === 'skip' && d.session.progress.skipped === progress.skipped + 1 &&
      d.session.progress.answered === progress.answered && d.session.progress.unpassed?.some(s => s.key === before.segment)
    const t: Turn = { no, move, ...(move.action === 'skip' ? { deferred: !!deferred } : {}), ...(retries ? { retries } : {}), student: d.student.text, text: d.turn.text,
      stream: events.filter(e => e.name === 'delta').map(e => e.data.text).join('').trimEnd(), before, after: position(d.session),
      judge: d.turn.meta?.judge ?? null, program: d.student.check?.correct, metaOk: d.metaOk === true,
      options: d.turn.meta?.options ?? [], pending: move.action === 'submit' ? undefined : card,
      cards: [...cards.values()].map(oracle), disclosures: [...new Set(disclosures)] }
    session.turns.push(t)
    return t
  }
  async function finish() {
    const end = await json<Payload>(path + '/finish', {})
    const saved = await json<Payload>(path)
    session.finished = end.session.status === 'finished' && saved.session.status === 'finished'
    if (end.lesson.status !== saved.lesson.status) throw new Error('刷新后下课进度不同')
    session.completed = end.lesson.status === 'done'
    if (!session.finished) throw new Error('下课结果未保存')
  }
  return { session, send, pending, finish }
}
