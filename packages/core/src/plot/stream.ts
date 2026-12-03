import { describesPlot, quantitative, reconcile } from './claims.ts'
import { computePlot } from './compute.ts'
import { type PlotData, type PlotRange } from './data.ts'

const fence = '```'
const opener = /^```plot[ \t]*\r?$/
const closer = /^```[ \t]*\r?$/
const bytesLimit = 16_384
const wire = /^```plot\n(\{"plotVersion":1,[^\n]+\})\n```$/gm

function encode(data: PlotData): string {
  const json = JSON.stringify(data)
  if (json.length > 160_000) throw new Error('图数据太大')
  return fence + 'plot\n' + json + '\n' + fence
}

/** 下一轮和下课总结只需读图注，避免数百个取样点挤掉课堂历史。 */
export function plotHistory(text: string): string {
  return text.replace(wire, (_, payload: string) => {
    try { return String(JSON.parse(payload).caption ?? '') }
    catch { return '' }
  })
}

export class PlotStream {
  private onText: (s: string) => void
  private warn: (s: string) => void
  private buffer = ''
  private atStart = true
  private source: string | null = null
  private oversized = false
  private data: PlotData | null = null
  private deferred: string[] = []
  private result = ''
  private omitted = false
  readonly rewritten: PlotRange[] = []
  get plot() { return this.data ?? undefined }
  questionChanged = false
  private display = ''
  private figureFormula = false
  private displayEnd = ''
  private space = ''

  constructor(onText: (s: string) => void, warn: (s: string) => void) {
    this.onText = onText
    this.warn = warn
  }

  push(chunk: string): void {
    this.buffer += chunk
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (this.source !== null) {
        if (nl < 0) {
          if (this.buffer.length > bytesLimit) { this.oversized = true; this.buffer = this.buffer.slice(-4) }
          return
        }
        const line = this.buffer.slice(0, nl)
        this.buffer = this.buffer.slice(nl + 1)
        this.plotLine(line)
        continue
      }
      if (this.atStart && this.buffer.split('\n', 1)[0].includes('{"plotVersion":1,')) {
        if (nl < 0) return
        this.buffer = this.buffer.slice(nl + 1)
        this.warn('忽略模型提供的成品图数据')
        continue
      }
      if (this.atStart && this.buffer.startsWith('`')) {
        if (nl < 0) return
        const line = this.buffer.slice(0, nl)
        if (opener.test(line)) {
          this.buffer = this.buffer.slice(nl + 1)
          this.source = ''
          continue
        }
      }
      // 逗号可能位于坐标或区间内，数量句按整句核对。
      const stop = this.buffer.search(/[。！？；：\n]/)
      if (stop < 0) return
      const part = this.buffer.slice(0, stop + 1)
      this.buffer = this.buffer.slice(stop + 1)
      this.atStart = part.endsWith('\n')
      this.sentence(part)
    }
  }

  private emit(s: string, ranges: PlotRange[] = []) {
    const joined = this.space + s
    const part = joined.trimEnd()
    this.space = joined.slice(part.length)
    if (part) {
      const layout = (value: string) => this.data ? value.replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').replace(/^\n+/, this.result ? '\n\n' : '') : value
      const text = layout(part)
      for (const r of ranges) {
        const offset = joined.length - s.length
        const start = this.result.length + layout(part.slice(0, offset + r.start)).length
        const end = this.result.length + layout(part.slice(0, offset + r.end)).length
        if (end > start) this.rewritten.push({ start, end })
      }
      this.result += text
      this.onText(text)
    }
  }

  private sentence(s: string) {
    // 跨行独立公式一起核对，避免改完留下空的定界符。
    if (this.displayEnd) {
      this.display += s
      if (s.includes(this.displayEnd)) {
        this.plain(this.display)
        this.display = this.displayEnd = ''
      }
      return
    }
    const match = /\$\$|\\\[/.exec(s)
    if (match) {
      const end = match[0] === '$$' ? '$$' : '\\]'
      if (!s.includes(end, match.index + match[0].length)) {
        this.display = s
        this.displayEnd = end
        return
      }
    }
    this.plain(s)
  }

  private plain(s: string) {
    const about = describesPlot(s)
    // “看面积”后紧随的独立公式也是这张图的读数。
    const formula = this.figureFormula && /^\s*(?:\$\$|\\\[)/.test(s) && quantitative(s)
    if (s.trim()) this.figureFormula = about
    if (!this.data && (this.deferred.length || about || formula || /替代率|越来越平|越走越平/.test(s))) this.deferred.push(s)
    else if (this.data) {
      const ranges: PlotRange[] = []
      const checked = formula ? '' : reconcile(s, this.data, r => ranges.push(r))
      if (checked !== s) {
        this.omitted = true
        if (/[？?]\s*$/.test(s)) this.questionChanged = true
      }
      this.emit(checked, ranges)
    } else this.emit(s)
  }

  private plotLine(line: string) {
    if (!closer.test(line)) {
      if (!this.oversized && this.source!.length + line.length < bytesLimit) this.source += line + '\n'
      else this.oversized = true
      return
    }
    const src = this.source!
    this.source = null
    if (this.oversized) { this.oversized = false; this.warn('作图规格过长'); return }
    if (this.data) { this.warn('同一轮只展示一张图'); return }
    try {
      const { data, warnings } = computePlot(JSON.parse(src))
      const ready = encode(data)
      this.data = data
      for (const w of warnings) this.warn(w)
      this.figureFormula = false
      for (const s of this.deferred) this.plain(s)
      this.deferred = []
      this.emit('\n' + ready + '\n\n')
    } catch {
      this.warn('作图规格、算式或取值范围无效，已略过此图')
    }
  }

  /** 学生能看到的快捷回答和记忆，也要与图上的结果一致。 */
  agrees(text: string): boolean {
    return !this.data || !/(?:坐标|斜率|替代率|交点|面积|剩余|经过|[（(].*[,，])/.test(text) || reconcile(text, this.data) === text
  }

  end(): string {
    if (this.buffer) this.push('\n')
    if (this.display) this.plain(this.display)
    if (this.source !== null) this.warn('作图围栏没有闭合，已略过此图')
    for (const part of this.deferred) this.emit(part)
    this.deferred = []
    if (this.omitted) this.warn('正文中的数值说明已由程序图注接替')
    return this.result.trimEnd()
  }
}
