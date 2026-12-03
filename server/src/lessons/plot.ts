import type { PlotRange } from '@exam/core/plot/data.ts'
import { tutor } from '@exam/core'
import { PlotStream } from '@exam/core/plot/stream.ts'

/** 先隔开 META，再处理正文。日志只记固定原因，不记录资料和模型原文。 */
export function plotReply(delta: (s: string) => void, warn = (s: string) => console.warn('[课堂绘图]', s)) {
  const body = new PlotStream(delta, warn)
  const mark = '@@META'
  let tail = '', forwarded = 0
  const meta = new tutor.MetaSplitter(chunk => {
    // 模型偶尔忘记在 META 前换行，等原切分器在结尾判定，避免把这一小段透给前端。
    tail += chunk
    let end = tail.indexOf(mark)
    if (end < 0) {
      end = tail.length
      for (let n = mark.length - 1; n > 0; n--) {
        if (tail.endsWith(mark.slice(0, n))) { end -= n; break }
      }
    }
    if (end) {
      body.push(tail.slice(0, end))
      forwarded += end
      tail = tail.slice(end)
    }
  })
  return {
    push: (s: string) => meta.push(s),
    agrees: (s: string) => body.agrees(s),
    review(meta: tutor.LessonMeta) {
      const options = body.questionChanged ? [] : meta.options.filter(s => body.agrees(s))
      const remember = meta.remember && body.agrees(meta.remember.text) ? meta.remember : null
      const openQuestion = meta.openQuestion && body.agrees(meta.openQuestion) ? meta.openQuestion : null
      if (options.length === meta.options.length && remember === meta.remember && openQuestion === meta.openQuestion) return meta
      warn('伴随图的选项或记忆与已核对的讲解不一致，已略过')
      return { ...meta, options, remember, openQuestion }
    },
    end() {
      const split = meta.end()
      if (tail) body.push(split.text.slice(forwarded))
      return { text: tutor.splitMeta(body.end()).text, metaRaw: split.metaRaw, rewritten: body.rewritten, plot: body.plot }
    },
  }
}

// v2 校验后会补上本轮题面或提示。再次分块时把整张已计算的图当作一个正文块。
const readyPlot = /^(```plot\n\{"plotVersion":1,[^\n]+\}\n```)[ \t]*$/gm

export function lessonDeltas(text: string): string[] {
  return text.split(readyPlot).flatMap((part, i) => i % 2 ? [part] : part.match(/[^。！？\n]{1,100}[。！？\n]?|[。！？\n]/gu) ?? [])
}

/** 按原位置保留正文，题面删除、裁剪和空白修整同步投影改写依据。 */
export function editLessonProse(text: string, ranges: PlotRange[], omit?: string, stripQuestions = false): { text: string; rewritten: PlotRange[] } {
  let result = '', rewritten: PlotRange[] = []
  const keep = (from: number, to: number) => {
    const offset = result.length - from
    for (const r of ranges) if (r.start >= from && r.end <= to) rewritten.push({ start: r.start + offset, end: r.end + offset })
    result += text.slice(from, to)
  }
  if (omit) {
    let at = 0
    for (const part of text.split(omit)) { keep(at, at + part.length); at += part.length + omit.length }
    return stripQuestions ? editLessonProse(result, rewritten, undefined, true) : { text: result, rewritten }
  }
  if (!stripQuestions) return { text, rewritten: ranges }
  const invitation = /(?:^|\n)[ \t]*(?:做一下下面这道题|做下面这道题|(?:自己|你来|请你)试试(?:下面|这道)|(?:随堂|课堂|课后)(?:练习|检查)[：:]|(?:现在|接着)?(?:请你|你来)(?:算|求|做))/
  let pos = 0
  for (const [i, part] of text.split(readyPlot).entries()) {
    if (i % 2) keep(pos, pos + part.length)
    else {
      let at = pos
      for (const sentence of part.split(invitation, 1)[0].split(/(?<=[。！？?])/)) {
        if (!/[？?]/.test(sentence)) keep(at, at + sentence.length)
        at += sentence.length
      }
    }
    pos += part.length
  }
  const lead = result.length - result.trimStart().length
  result = result.trim()
  rewritten = rewritten.filter(r => r.start >= lead && r.end <= lead + result.length)
    .map(r => ({ start: r.start - lead, end: r.end - lead }))
  return { text: result, rewritten }
}

export function withoutExtraQuestions(text: string): string {
  return editLessonProse(text, [], undefined, true).text
}
