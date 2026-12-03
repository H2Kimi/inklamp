/**
 * extractPaper：模型逐题提取，代码补分值、算 ID、核对总分。
 */
import type {
  ExamHeader, GradingStrategy, LlmClient, LlmJsonRequest, Paper, Question, ResponseType, Stimulus,
} from '../types.ts'
import { EXTRACT_SYSTEM, PROMPT_VERSIONS, RESPONSE_TYPES, STIMULI } from './prompts.ts'
import { normalizeYear, questionIdFor, stripOptionLabel, stripSectionNo } from './normalize.ts'

export type ThinkingOpt = 'disabled' | 'enabled' | 'low' | 'high' | 'max'

export interface ExtractOptions {
  /** 追加到 step 后面（例：评测时绕过缓存） */
  stepSuffix?: string
  /** 思考模式，默认关闭（提取是照抄型任务，开思考只会更贵更慢） */
  thinking?: ThinkingOpt
  model?: string
  maxTokens?: number
}

/** 模型输出（通过校验后的形状） */
export interface RawExtract {
  header: ExamHeader
  year?: string
  kind: Paper['kind']
  sections: RawSection[]
}

export interface RawSection {
  title: string
  note: string
  displayType: string
  perScore: number | null
  sectionTotal: number | null
  questions: RawQuestion[]
}

export interface RawQuestion {
  score: number | null
  response: ResponseType
  stimulus: Stimulus
  stem: string
  options?: string[]
}

const KINDS = ['final', 'makeup', 'midterm', 'mock', 'unknown'] as const

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const numOrNull = (x: unknown): number | null => {
  if (typeof x === 'number' && Number.isFinite(x)) return x
  if (typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x))) return Number(x)
  return null
}
const strOrUndef = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() !== '' ? x.trim() : undefined)

/** 校验模型输出；不合格抛出带具体位置的中文原因（客户端会带着原因让模型重试） */
export function validateExtract(raw: unknown): RawExtract {
  if (!isObj(raw)) throw new Error('顶层必须是 JSON 对象')
  const errs: string[] = []
  const h = isObj(raw.header) ? raw.header : {}
  const header: ExamHeader = {}
  for (const k of ['school', 'term', 'title', 'form', 'paperCode'] as const) {
    const v = strOrUndef(h[k])
    if (v) header[k] = v
  }
  const minutes = numOrNull(h.minutes)
  if (minutes !== null && minutes > 0) header.minutes = minutes
  const total = numOrNull(h.totalScore)
  if (total !== null && total > 0) header.totalScore = total

  const kind = (KINDS as readonly string[]).includes(String(raw.kind)) ? (raw.kind as Paper['kind']) : 'unknown'
  if (!Array.isArray(raw.sections) || raw.sections.length === 0) {
    throw new Error('sections 必须是非空数组（一道题都没提取到）')
  }
  const sections: RawSection[] = []
  raw.sections.forEach((s, si) => {
    const where = `sections[${si}]`
    if (!isObj(s)) {
      errs.push(`${where} 不是对象`)
      return
    }
    const title = strOrUndef(s.title)
    if (!title) errs.push(`${where}.title 缺失`)
    if (!Array.isArray(s.questions) || s.questions.length === 0) {
      errs.push(`${where}.questions 必须是非空数组`)
      return
    }
    const questions: RawQuestion[] = []
    s.questions.forEach((q, qi) => {
      const w = `${where}.questions[${qi}]`
      if (!isObj(q)) {
        errs.push(`${w} 不是对象`)
        return
      }
      const stem = strOrUndef(q.stem)
      if (!stem) errs.push(`${w}.stem 为空`)
      const response = String(q.response)
      if (!(RESPONSE_TYPES as readonly string[]).includes(response)) {
        errs.push(`${w}.response「${response}」不在允许的取值里`)
      }
      const stimulus = q.stimulus === undefined || q.stimulus === null ? 'none' : String(q.stimulus)
      if (!(STIMULI as readonly string[]).includes(stimulus)) errs.push(`${w}.stimulus「${stimulus}」不在允许的取值里`)
      let options: string[] | undefined
      if (Array.isArray(q.options) && q.options.length > 0) {
        options = q.options.map((o) => stripOptionLabel(String(o)))
        if (options.some((o) => o === '')) errs.push(`${w}.options 有空选项`)
      }
      if ((response === 'choice_single' || response === 'choice_multi') && (!options || options.length < 2)) {
        errs.push(`${w} 是选择题但 options 少于 2 个`)
      }
      const score = numOrNull(q.score)
      if (score !== null && score < 0) errs.push(`${w}.score 不能为负`)
      questions.push({
        score,
        response: response as ResponseType,
        stimulus: stimulus as Stimulus,
        stem: stem ?? '',
        ...(options && (response === 'choice_single' || response === 'choice_multi' || options.length >= 2) ? { options } : {}),
      })
    })
    sections.push({
      title: title ?? '',
      note: strOrUndef(s.note) ?? '',
      displayType: strOrUndef(s.displayType) ?? stripSectionNo(title ?? ''),
      perScore: numOrNull(s.perScore),
      sectionTotal: numOrNull(s.sectionTotal),
      questions,
    })
  })
  if (errs.length) throw new Error(errs.slice(0, 20).join('；'))
  const year = normalizeYear(strOrUndef(raw.year) ?? header.term)
  return { header, ...(year ? { year } : {}), kind, sections }
}

/** 按作答方式选默认批改策略 */
export function gradingFor(response: ResponseType, stem: string): GradingStrategy {
  switch (response) {
    case 'choice_single':
    case 'choice_multi':
    case 'true_false':
      return 'exact'
    case 'blank':
      return stem.includes('$') ? 'symbolic' : 'exact'
    case 'math_steps':
    case 'proof':
      return 'step_rubric'
    case 'short_text':
    case 'table':
      return 'rubric_points'
    case 'essay':
    case 'translation':
      return 'band'
    case 'code':
      return 'test_cases'
    case 'structure':
      return 'structure_match'
  }
}

/** 分值：题目自己标的 > 每小题 x 分 > 大题总分平均分；都没有记 0 */
export function resolveScores(sec: RawSection): number[] {
  const n = sec.questions.length
  const known = sec.questions.map((q) => q.score)
  if (known.every((s) => s !== null)) return known as number[]
  if (sec.perScore !== null) return known.map((s) => s ?? sec.perScore!)
  if (sec.sectionTotal !== null) {
    const used = known.reduce<number>((a, s) => a + (s ?? 0), 0)
    const missing = known.filter((s) => s === null).length
    const each = (sec.sectionTotal - used) / missing
    if (each >= 0) return known.map((s) => s ?? round2(each))
  }
  return known.map((s) => s ?? 0)
}

const round2 = (x: number) => Math.round(x * 100) / 100

function guessKind(...texts: (string | undefined)[]): Paper['kind'] {
  const t = texts.filter(Boolean).join(' ')
  if (/补考|重修|缓考/.test(t)) return 'makeup'
  if (/期中/.test(t)) return 'midterm'
  if (/模拟|样卷|自测/.test(t)) return 'mock'
  if (/期末|结课|终考/.test(t)) return 'final'
  return 'unknown'
}

/** 把校验后的模型输出组装成 Paper（纯代码，便于测试） */
export function buildPaper(raw: RawExtract, input: { sourceId: string; fileName: string; header?: ExamHeader }): Paper {
  const paperId = input.sourceId
  // 卷头：ingest 读出来的优先，模型补空缺
  const header: ExamHeader = { ...raw.header }
  for (const [k, v] of Object.entries(input.header ?? {})) {
    if (v !== undefined && v !== null && v !== '') (header as Record<string, unknown>)[k] = v
  }
  const used = new Set<string>()
  const questions: Question[] = []
  for (const sec of raw.sections) {
    const scores = resolveScores(sec)
    sec.questions.forEach((q, i) => {
      let id = questionIdFor(q.stem, q.options)
      if (used.has(id)) id = questionIdFor(q.stem, q.options, `${sec.title}#${i + 1}`)
      used.add(id)
      questions.push({
        id,
        paperId,
        section: sec.title,
        no: i + 1,
        score: scores[i],
        displayType: sec.displayType,
        stimulus: q.stimulus,
        response: q.response,
        stem: q.stem,
        ...(q.options ? { options: q.options } : {}),
        grading: { strategy: gradingFor(q.response, q.stem) },
        srcBlockIds: [],
      })
    })
  }
  const actual = round2(questions.reduce((a, q) => a + q.score, 0))
  // 期望总分：卷头写了就用卷头；否则每个大题都写了「共 x 分」时用它们的和
  let expected: number | null = header.totalScore ?? null
  if (expected === null && raw.sections.every((s) => s.sectionTotal !== null)) {
    expected = round2(raw.sections.reduce((a, s) => a + (s.sectionTotal ?? 0), 0))
  }
  const year = raw.year ?? normalizeYear(header.term) ?? normalizeYear(input.fileName)
  let kind = raw.kind
  if (kind === 'unknown') kind = guessKind(header.title, input.fileName)
  return {
    id: paperId,
    sourceId: input.sourceId,
    ...(year ? { year } : {}),
    ...(header.paperCode ? { code: header.paperCode } : {}),
    kind,
    header,
    questions,
    scoreCheck: { expected, actual, ok: expected !== null && Math.abs(expected - actual) < 1e-6 },
  }
}

/**
 * 提取提示词的 user 部分。不放文件名：缓存键随 user 变，放了文件名，同一份卷子改个名或在另一门课里
 * 重新上传就要再花一次钱。学年、期末/补考看不出时由 buildPaper 用文件名在代码里兜底。
 */
export function buildExtractUser(input: { fileName?: string; text: string; header?: ExamHeader }): string {
  const lines: string[] = []
  if (input.header && Object.keys(input.header).length) lines.push(`已读出的卷头：${JSON.stringify(input.header)}`)
  lines.push('', '===== 试卷文字开始 =====', input.text.trim(), '===== 试卷文字结束 =====')
  return lines.join('\n')
}

export async function extractPaper(
  llm: LlmClient,
  input: { sourceId: string; fileName: string; text: string; header?: ExamHeader },
  opts: ExtractOptions = {},
): Promise<Paper> {
  const req: LlmJsonRequest<RawExtract> & { thinking?: ThinkingOpt } = {
    step: 'extract_paper' + (opts.stepSuffix ? `:${opts.stepSuffix}` : ''),
    promptVersion: PROMPT_VERSIONS.extract_paper,
    system: EXTRACT_SYSTEM,
    user: buildExtractUser(input),
    validate: validateExtract,
    temperature: 0,
    maxTokens: opts.maxTokens ?? 16384,
    thinking: opts.thinking ?? 'disabled',
    ...(opts.model ? { model: opts.model } : {}),
  }
  const res = await llm.chatJson(req)
  return buildPaper(res.data, input)
}
