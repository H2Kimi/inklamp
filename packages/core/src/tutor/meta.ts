/**
 * 模型回复 = Markdown 正文 + 最后一行 `@@META {json}`。
 * - MetaSplitter：流式切分。边收边把正文交出去，遇到行首的 @@META 起停止转发；标记可能被切在两个块之间，
 *   所以行尾可能是标记开头的那几个字会先压住，等下一块再判断。只认行首（文本开头或换行之后）的 @@META。
 * - parseMeta：容错解析。缺失、不是 JSON、字段类型不对都不报错，按字段取能用的部分，其余当空；
 *   refs、cites 只保留真实存在的编号。
 */
import { extractJson } from '../llm/json.ts'
import { clipMath } from './mathtext.ts'
import { EMPTY_META, type LessonMeta, type MemoryFactKind } from './types.ts'

export const META_MARK = '@@META'

export interface SplitResult {
  /** 正文（去掉 META 和结尾多余的空白、残留的代码块围栏） */
  text: string
  /** META 那一行（含 @@META）及其后的全部内容；没有为 null */
  metaRaw: string | null
}

export class MetaSplitter {
  private onText: (t: string) => void
  /** 已经交出去的正文 */
  private emitted = ''
  /** 收到但还没交出去的尾巴（可能是标记的开头） */
  private pending = ''
  private meta: string | null = null

  constructor(onText: (t: string) => void = () => {}) {
    this.onText = onText
  }

  push(chunk: string): void {
    if (!chunk) return
    if (this.meta !== null) {
      this.meta += chunk
      return
    }
    this.pending += chunk
    // 找行首的标记
    const idx = findLineStartMark(this.pending, this.atLineStart())
    if (idx >= 0) {
      this.emit(this.pending.slice(0, idx))
      this.meta = this.pending.slice(idx)
      this.pending = ''
      return
    }
    // 没找到：最后一行如果可能是标记的开头（且在行首），先压住
    const nl = this.pending.lastIndexOf('\n')
    const tail = this.pending.slice(nl + 1)
    const tailAtLineStart = nl >= 0 || this.atLineStart()
    if (tailAtLineStart && tail.length > 0 && META_MARK.startsWith(tail)) {
      this.emit(this.pending.slice(0, nl + 1))
      this.pending = tail
    } else {
      this.emit(this.pending)
      this.pending = ''
    }
  }

  /** 流结束：交出压住的尾巴，返回整理后的正文和 META 原文 */
  end(): SplitResult {
    if (this.meta === null && this.pending) {
      this.emit(this.pending)
      this.pending = ''
    }
    return splitMeta(this.emitted + (this.meta ?? ''))
  }

  /** 已经交给前端的正文（含可能的尾部换行） */
  get streamed(): string {
    return this.emitted
  }

  private atLineStart(): boolean {
    return this.emitted === '' || this.emitted.endsWith('\n')
  }

  private emit(t: string) {
    if (!t) return
    this.emitted += t
    this.onText(t)
  }
}

/** pending 里第一个行首的标记位置；atStart 表示 pending[0] 处在行首 */
function findLineStartMark(s: string, atStart: boolean): number {
  let from = 0
  for (;;) {
    const i = s.indexOf(META_MARK, from)
    if (i < 0) return -1
    if ((i === 0 && atStart) || (i > 0 && s[i - 1] === '\n')) return i
    from = i + 1
  }
}

/**
 * 从整段回复里切出正文和 META（给落库用）。
 * 先找行首的 @@META；找不到时容错：最后 600 字里有行内的 @@META（模型忘了换行），也切掉。
 */
export function splitMeta(full: string): SplitResult {
  let idx = findLineStartMark(full, true)
  if (idx < 0) {
    // 只在它后面紧跟一个 {…} 并且一直到结尾时才算（正文里提到 @@META 这几个字的不算）
    const j = full.lastIndexOf(META_MARK)
    if (j >= 0 && full.length - j <= 600 && /^@@META\s*:?\s*\{[\s\S]*\}\s*(```\s*)?$/.test(full.slice(j))) idx = j
  }
  const body = idx >= 0 ? full.slice(0, idx) : full
  const metaRaw = idx >= 0 ? full.slice(idx) : null
  return { text: cleanBody(body), metaRaw }
}

/** 去掉结尾空白和残留的代码块围栏（模型偶尔把 META 包进 ```） */
function cleanBody(s: string): string {
  let t = s.replace(/\s+$/, '')
  for (let i = 0; i < 2; i++) {
    const m = /\n?```[a-zA-Z]*\s*$/.exec(t)
    if (!m) break
    // 只在围栏数量是奇数（没配对）时去掉
    const fences = (t.match(/```/g) ?? []).length
    if (fences % 2 === 0) break
    t = t.slice(0, m.index).replace(/\s+$/, '')
  }
  return t
}

const KINDS: readonly MemoryFactKind[] = ['preference', 'notation', 'misconception', 'note']
const JUDGES = ['correct', 'wrong', 'partial'] as const

export interface ParseMetaOptions {
  /** 这次会话里真实存在的记忆编号（m1…） */
  refs?: Iterable<string>
  /** 真实存在的资料编号（S1…） */
  cites?: Iterable<string>
}

export interface ParsedMeta {
  meta: LessonMeta
  /** 出题时随 META 附的标准答案，仅供后端核对 */
  quiz?: { stem: string; answers: string[] }
  /** META 存在且是一个 JSON 对象 */
  ok: boolean
  /** 失败原因（给评测统计用） */
  error?: string
}

/** 截短时不切进公式（见 mathtext.ts） */
const str = (x: unknown, max: number): string | null => clipMath(x, max) || null

const bool = (x: unknown): boolean => x === true || x === 'true'

/** 容错解析 META。raw 是 splitMeta 返回的 metaRaw（含 @@META 前缀） */
export function parseMeta(raw: string | null, opts: ParseMetaOptions = {}): ParsedMeta {
  const empty = (error: string): ParsedMeta => ({ meta: { ...EMPTY_META, refs: [], cites: [], options: [] }, ok: false, error })
  if (raw === null || raw.trim() === '') return empty('没有 META')
  const body = raw.replace(/^\s*@@META\s*:?/, '')
  let j: unknown
  try {
    j = extractJson(body)
  } catch (e) {
    // 常见：字符串里写了 LaTeX（\det、\alpha），反斜杠不是合法转义。把不合法的反斜杠补成 \\ 再试一次
    try {
      j = extractJson(body.replace(/\\(?!["\\/bfnrtu])/g, '\\\\'))
    } catch {
      return empty(`META 不是 JSON：${(e as Error).message.slice(0, 100)}`)
    }
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return empty('META 不是对象')
  const o = j as Record<string, unknown>
  const validRefs = new Set(opts.refs ?? [])
  const validCites = new Set(opts.cites ?? [])
  const list = (x: unknown, valid: Set<string>): string[] => {
    const arr = Array.isArray(x) ? x : typeof x === 'string' ? [x] : []
    const out: string[] = []
    for (const v of arr) {
      const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''
      // 兼容「m2」「M2」「[m2]」
      const norm = s.replace(/^\[|\]$/g, '')
      const key = /^[mM]\d+$/.test(norm) ? norm.toLowerCase() : /^[sS]\d+$/.test(norm) ? norm.toUpperCase() : norm
      if (valid.has(key) && !out.includes(key)) out.push(key)
    }
    return out
  }
  const judge = typeof o.judge === 'string' && (JUDGES as readonly string[]).includes(o.judge) ? (o.judge as LessonMeta['judge']) : null
  const options = (Array.isArray(o.options) ? o.options : [])
    .map((x) => str(x, 20))
    .filter((x): x is string => !!x)
    .slice(0, 3)
  let remember: LessonMeta['remember'] = null
  if (o.remember && typeof o.remember === 'object' && !Array.isArray(o.remember)) {
    const r = o.remember as Record<string, unknown>
    const text = str(r.text, 200)
    const kind = typeof r.kind === 'string' && (KINDS as readonly string[]).includes(r.kind) ? (r.kind as MemoryFactKind) : 'note'
    if (text) remember = { kind, text }
  }
  const q = o.quiz as { stem?: unknown; answers?: unknown } | null
  const stem = str(q?.stem, 1000)
  const answers = Array.isArray(q?.answers) ? q.answers.map((a) => str(a, 160)).filter((a): a is string => !!a).slice(0, 8) : []
  return {
    ok: true,
    ...(stem && answers.length ? { quiz: { stem, answers } } : {}),
    meta: {
      refs: list(o.refs, validRefs),
      cites: list(o.cites, validCites),
      judge,
      advance: bool(o.advance),
      end: bool(o.end),
      check: bool(o.check),
      options,
      openQuestion: str(o.openQuestion, 200),
      remember,
    },
  }
}

/** 课堂事务只接受完整的最后一行。错题助教仍使用上面的宽松解析。 */
export function parseLessonMeta(raw: string | null, opts: ParseMetaOptions = {}, invalidQuestion?: (field: 'quiz' | 'steps') => void) {
  if (!raw) return null
  let value: Record<string, unknown>
  try {
    value = JSON.parse(raw.replace(/^@@META\s*:?\s*/, '').replace(/\s*```\s*$/, '').trim())
  } catch { return null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.cause != null && !['calc_slip', 'concept_confusion'].includes(String(value.cause))) return null
  for (const key of ['advance', 'end', 'check']) if (key in value && typeof value[key] !== 'boolean') return null
  if (value.judge != null && !JUDGES.includes(value.judge as typeof JUDGES[number])) return null
  for (const key of ['refs', 'cites', 'options']) {
    if (key in value && (!Array.isArray(value[key]) || !(value[key] as unknown[]).every(v => typeof v === 'string'))) return null
  }
  if (value.openQuestion != null && typeof value.openQuestion !== 'string') return null
  if (value.remember != null) {
    const fact = value.remember as { kind?: MemoryFactKind; text?: unknown }
    if (!KINDS.includes(fact.kind!) || typeof fact.text !== 'string') return null
  }
  const readQuiz = (v: unknown) => {
    const q = v as { stem?: unknown; answers?: unknown; calculation?: unknown }
    if (!q || typeof q.stem !== 'string' || !q.stem.trim() || q.stem.length > 1500 ||
      !Array.isArray(q.answers) || !q.answers.length || q.answers.length > 16 ||
      !q.answers.every(a => typeof a === 'string' && a.trim() && a.length <= 160)) return null
    if (q.calculation != null && (typeof q.calculation !== 'string' || q.calculation.length > 512)) return null
    return { stem: q.stem.trim(), answers: (q.answers as string[]).map(a => a.trim()),
      ...(typeof q.calculation === 'string' ? { calculation: q.calculation.trim() } : {}) }
  }
  const quiz = readQuiz(value.quiz)
  // 只有一道整题时，写在同一尾行顶层的算式也能唯一归属；拆步不能这样猜。
  if (quiz && !quiz.calculation && value.steps == null && typeof value.calculation === 'string' && value.calculation.length <= 512) {
    quiz.calculation = value.calculation.trim()
  }
  if ('quiz' in value && value.quiz !== null && !quiz) { invalidQuestion?.('quiz'); return null }
  const steps = Array.isArray(value.steps) ? value.steps.map(readQuiz) : []
  if (value.steps != null && (!Array.isArray(value.steps) || steps.length < 2 || steps.length > 5 || steps.some(s => !s))) {
    invalidQuestion?.('steps')
    return null
  }
  return { meta: parseMeta(raw, opts).meta, quiz, cause: value.cause === 'calc_slip' ? 'calc_slip' : undefined, steps: steps.filter((s): s is NonNullable<typeof s> => !!s) }
}
