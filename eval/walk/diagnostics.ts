// 用产生拒收的同一套校验复核短摘，区分已答旧题和当前待答题。
import { tutor } from '@exam/core'
import { plotHistory } from '@exam/core/plot/stream.ts'
import { plotReply } from '../../server/src/lessons/plot.ts'
import { revealsKey, stemStatesAnswer } from '../../server/src/lessons/questions.ts'

export function publishedPlot(text: string): 'curve' | 'other' | undefined {
  const encoded = /^```plot\n(\{"plotVersion":1,[^\n]+\})\n```$/m.exec(text)
  if (!encoded) return
  const data = JSON.parse(encoded[1]) as { lines: { kind: string }[] }
  return data.lines.some(s => s.kind === 'curve') ? 'curve' : 'other'
}
export function generatedPlot(raw: string) {
  if (!raw.includes('```plot')) return
  const reply = plotReply(() => {}, () => {})
  reply.push(raw)
  return publishedPlot(reply.end().text)
}
// 只归类能唯一对应到本次略图警告的规格。无法读取的作图请求仍计入整图略过。
export function requestedCurve(raw: string) {
  const parts = raw.split(/^```plot[ \t]*\r?\n/gm)
  if (parts.length !== 2) return false
  try {
    const spec = JSON.parse(parts[1].split(/^```[ \t]*\r?$/m, 1)[0])
    return Array.isArray(spec?.curves) && spec.curves.some((c: { f?: unknown } | null) => typeof c?.f === 'string')
  } catch { return false }
}

function parts(raw: string) {
  const reply = plotReply(() => {}, () => {})
  reply.push(raw)
  const split = reply.end()
  const parsed = tutor.parseLessonMeta(split.metaRaw, { refs: [], cites: [] })
  const meta = parsed && reply.review(parsed.meta)
  const prose = [plotHistory(split.text), meta?.remember?.text, meta?.openQuestion].filter(Boolean).join('\n')
  return { reply, prose, questions: parsed ? [...(parsed.quiz ? [parsed.quiz] : []), ...parsed.steps] : [] }
}
export function questionKeys(raw: string, stem?: string) {
  if (!stem) return []
  const parsed = tutor.parseLessonMeta(tutor.splitMeta(raw).metaRaw, { refs: [], cites: [] })
  return [...(parsed?.quiz ? [parsed.quiz] : []), ...(parsed?.steps ?? [])].find(q => q.stem === stem)?.answers ?? []
}
function quotation(text: string, key: string) {
  // 数字可在同一段出现多次，摘录实际触发规则的句子，保留判据前的等号或结论词。
  const sentence = text.split(/(?<=[。！？；\n])/u).find(s => revealsKey(s, key)) ?? text
  for (let at = sentence.indexOf(key); at >= 0; at = sentence.indexOf(key, at + key.length)) {
    const excerpt = sentence.slice(Math.max(0, at - 36), at + key.length + 42)
    if (revealsKey(excerpt, key)) return excerpt.trim()
  }
  return sentence.trim().slice(0, 160)
}
export function diagnose(raw: string, reason: string, oldKeys: string[], passed: boolean) {
  if (!raw || !['题目里带出了答案', '题面和图上的数字不一致'].includes(reason)) return
  const { reply, prose, questions } = parts(raw)
  if (reason === '题面和图上的数字不一致') {
    const q = questions.find(q => !reply.agrees(q.stem))
    if (q) return { match: '图旁题面被改写', quote: q.stem.slice(0, 180) }
    return
  }
  for (const key of oldKeys) if (revealsKey(prose, key)) {
    return { match: passed ? '已过关旧题的判据命中讲解' : '当前题判据命中讲解', key, quote: quotation(prose, key) }
  }
  for (const q of questions) {
    if (stemStatesAnswer(q.stem)) return { match: '题面直接陈述答案', quote: q.stem.slice(0, 180) }
    for (const key of q.answers) {
      if (revealsKey(prose, key)) return { match: '新题判据命中讲解', key, quote: quotation(prose, key) }
      if (key.length >= 4 && revealsKey(q.stem, key)) return { match: '新题判据出现在题面', key, quote: quotation(q.stem, key) }
    }
  }
}
