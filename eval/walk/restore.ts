// 续跑时用已经录到的老师原答重建学习进度。每次提交都核对题号、正文和进度，恢复期间禁止向服务商发请求。
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { llm } from '@exam/core'
import type { Selection } from '../live.ts'
import { eventsOf, importLessons, type Done, type Payload, type State, type WireTurn, type Course } from '../sim/adapter.ts'
import { fixedFixtureId, openClassroom } from '../sim/host.ts'
import type { LessonResult } from './classroom.ts'
import type { Student } from './student.ts'

export type Trace = { submissionId?: string; session: string; round: number; action: string; segment?: string; input?: string; checkId?: string; attempt?: number; raw?: string;
  ms?: number; visibleMs?: number | null; modelMs?: number | null; cached?: boolean; before?: State; after?: State; turn?: WireTurn }
export function readTraces(dir: string, names: string[]) {
  const rows = new Map<string, Trace[]>()
  for (const name of names) {
    if (!/^[\w.-]+\.ndjson\.gz$/.test(name)) throw new Error('录制文件名有误')
    for (const line of gunzipSync(readFileSync(join(dir, name))).toString().trim().split('\n').filter(Boolean)) {
      const t = JSON.parse(line) as Trace
      const list = rows.get(t.session) ?? []
      list.push(t)
      rows.set(t.session, list)
    }
  }
  return rows
}

export async function restore(dir: string, cache: string, model: Selection, course: Course, profile: Student,
  prior: LessonResult[], recordings: Map<string, Trace[]>, options: { fixtureId?: string; turnsOnly?: boolean } = {}) {
  const cached = llm.createLlmClient({ apiKey: 'offline-restore', baseUrl: llm.PROVIDERS[model.provider].baseUrl,
    provider: model.provider, defaultModel: model.model, cacheDir: cache, thinking: 'disabled', budgetYuan: 0,
    fetchImpl: async () => { throw new Error('恢复旧课时禁止联网') } })
  let raw: string | undefined
  const host = await openClassroom(dir, { chatJson: cached.chatJson, async chatStream(req: llm.ChatStreamRequest) {
    if (!raw) throw new Error('本轮缺少已录的老师原答')
    req.onDelta?.(raw)
    return { text: raw, usage: { promptTokens: 0, completionTokens: 0, model: model.model }, cached: true, costYuan: 0,
      firstTokenMs: null, ms: 0, finishReason: 'stop' }
  } } as llm.LlmStreamClient & Pick<llm.LlmClientExt, 'chatJson'>, fetch)
  try {
    const { lessons, prefix, json } = await importLessons(host, options.fixtureId ?? '走查/' + course, course, 'zero')
    for (const l of prior) {
      const rows = recordings.get(l.session) ?? []
      const lesson = lessons.find(s => s.no === l.no)!
      const opened = await fixedFixtureId(`${course}/${profile}/${l.no}/题组`, () =>
        json<Payload>(prefix + '/lessons/' + encodeURIComponent(lesson.id) + '/sessions', { restart: false }))
      const path = '/api/lessons/sessions/' + encodeURIComponent(opened.session.id)
      for (const row of rows.filter(t => t.after && t.turn)) {
        const body = row.action === 'check' ? { action: row.action, answer: row.input, confidence: 'maybe', seconds: 15 }
          : { action: row.action, text: row.input }
        const attempts = rows.filter(t => t.round === row.round && t.attempt)
        let done: Done | undefined
        // 缺题、截断与讲题分开发生在重试之间。只播放成功的最后一稿无法恢复当时的课堂安排。
        for (const attempt of attempts) {
          raw = attempt.raw
          const reply = await host.request(path + '/turns', { ...body, checkId: row.before?.gate?.checkId }, row.submissionId)
          done = eventsOf(await reply.text()).find(e => e.name === 'done')?.data
          if (done) break
        }
        if (!done || done.turn.seq !== row.turn!.seq || done.turn.text !== row.turn!.text ||
            !isDeepStrictEqual(done.session.gate, row.after!.gate) || !isDeepStrictEqual(done.session.progress, row.after!.progress)) {
          throw new Error(`恢复第 ${l.no} 节第 ${row.round} 轮与原回执不同，已停止续跑`)
        }
      }
      if (!options.turnsOnly && l.outcome === 'finished') {
        const finish = await host.request(path + '/finish', {})
        if (!finish.ok) throw new Error(`第 ${l.no} 节的下课小结没有命中原缓存（${finish.status}）`)
        const saved = await json<Payload>(path)
        if (saved.session.status !== 'finished' || (saved.lesson.status === 'done') !== l.completed) throw new Error('恢复后的下课状态不同')
      }
    }
  } finally { await host.close() }
}
