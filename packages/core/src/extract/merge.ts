/**
 * mergePoints：模型把题目归到考点；考点 ID、统计、分层都由代码算。
 * 增量：传入 existing 时，已有考点的 id/名字不变；已经挂在已有考点下的题不再送模型，只送新题，并让模型优先挂到已有考点。
 * 粒度：共识后先按卷面结构定向拆分。首次可选再按考点对复核重复的考法。
 */
import type { ExamPoint, LlmClient, LlmJsonRequest, LlmUsage, Paper, Question } from '../types.ts'
import { MERGE_JOIN_SYSTEM, MERGE_SPLIT_SYSTEM, MERGE_STUDY_SYSTEM, MERGE_SYSTEM, PROMPT_VERSIONS } from './prompts.ts'
import { clipMiddle, normalizePointName, pointIdFor } from './normalize.ts'
import { computeStats } from './stats.ts'
import type { ThinkingOpt } from './paper.ts'
import {
  checkGranularity,
  estimatePointRange,
  largeQuestionIds,
  type GranularityCheck,
  type PointRange,
} from './granularity.ts'
import { applySplit, buildSplitUser, makeSplitValidator, type SplitGroup } from './split.ts'
import { methodEvidence } from './method-evidence.ts'
import { applyJoins, buildJoinUser, findFinePairs, finePenalty, makeJoinValidator, type FineQuestion, type FineReport } from './join.ts'

export interface MergeOptions {
  /** 划重点等资料的文字（会截短到约 4000 字） */
  outlineText?: string
  /** 已有考点（增量加卷时传入），它们的 id 保持不变 */
  existing?: ExamPoint[]
  stepSuffix?: string
  /** 思考模式，默认关闭 */
  thinking?: ThinkingOpt
  model?: string
  /** 题干截短长度（字），默认 200 */
  stemChars?: number
  /**
   * 采样次数，默认 1。大于 1 时同样的提示词独立问 k 次（缓存键用不同 step 区分），
   * 再按「两题在几次里同组」做平均连接聚类取共识，考点名取多数票。花费约为 k 倍，换稳定性。
   */
  samples?: number
  /** 首次归并的独立调用数。设为 3 可按作答方式和方法词取共识，1 为单次。省略时沿用 samples（默认 1）。 */
  firstMergeSamples?: number
  /** 首次建表时按学生要练习的知识或步骤归并。 */
  firstMergeStudy?: boolean
  /** 首次共识中，至少三份全票时允许识记、阐释题跨作答方式。 */
  unanimousConcepts?: boolean
  /** 首次归并在粗粒度补救后定向复核疑似重复的小考点。 */
  firstMergeFine?: boolean
  /**
   * 粒度检查与补救。默认 { remedy: 'split' }：检查出可疑考点时，把可疑考点的题单独送模型拆一次，
   * 拼回去后惩罚分更低才采用。false = 不检查（和 v4 一样只调一次）。
   */
  granularity?: GranularityOptions | false
}

export interface GranularityOptions {
  /**
   * 补救方式：
   * - split（默认）：对可疑考点做一次定向拆分调用（只送这些考点的题）
   * - resample：整批换缓存键重问，最多 maxResamples 次，按代码算的惩罚分挑最好的（同分取先出来的）
   * - off：只检查、写进报告，不补救
   */
  remedy?: 'split' | 'resample' | 'off'
  /** resample 最多重问几次，默认 2；拿到没有可疑之处的结果就停 */
  maxResamples?: number
  /** 单个考点卷面分占比上限，默认 0.2 */
  shareLimit?: number
}

/** 一次模型调用的记录（命中缓存时 costYuan 为 0，tokens 是当初那次调用的） */
export interface MergeCall {
  step: string
  kind: 'merge' | 'split' | 'resample' | 'join'
  cached: boolean
  costYuan: number
  usage: LlmUsage
  /** 失败前的费用取自客户端错误。客户端未随错误返回 token 用量时，此条的 token 数填 0。 */
  failed?: true
}

export interface GranularityReport {
  /** all：首次归并；new：增量加卷（只看新建考点） */
  scope: 'all' | 'new'
  /** 定向合并单独记录。before、chosen 与 candidates 保留原粗粒度检查的口径。 */
  fine?: FineReport
  range: PointRange
  /** 首轮归并的检查，多次采样时检查共识结果 */
  before: GranularityCheck
  /** 粗粒度阶段实际做的补救。定向合并单列在 fine 中。 */
  remedy: 'none' | 'split' | 'resample'
  /** 补救得到的候选（tag：split / resample#2 …）及其检查结果 */
  candidates: { tag: string; check: GranularityCheck }[]
  /** 最后采用的结果：original / split / resample#2 … */
  chosen: string
  /** 采用的结果的检查 */
  final: GranularityCheck
  /** 补救失败时的原因。归并仍返回最近一次成功的结果。 */
  error?: string
}

export interface MergeResult {
  points: ExamPoint[]
  assignment: Record<string, string>
  /**
   * 本次模型根据划重点资料给出的标记（pointId → 标记）。
   * points 里已有考点的 outlineFlag 可能是调用方传进来的（例如已应用学生修正的视图），
   * 落库时只应该写这里的标记，不要从 points 里读，否则修正覆盖层会漏进基础层。
   */
  outline: Record<string, 'must' | 'exclude'>
  /** 本次的模型调用（没有要归类的题时为空） */
  calls: MergeCall[]
  /** 粒度检查与补救的经过（关掉检查或没有要归类的题时没有） */
  granularity?: GranularityReport
}

export interface RawMerge {
  newPoints: { ref: string; name: string; aliases: string[] }[]
  assign: Record<string, string>
  outline: Record<string, 'must' | 'exclude'>
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const HAS_CJK = /[一-鿿]/
const CONCEPT_RESPONSES: ReadonlySet<Question['response']> = new Set(['choice_single', 'choice_multi', 'true_false', 'blank', 'short_text', 'essay'])

/** 生成校验器：题目编号集合与已有考点编号集合固定，模型必须恰好覆盖全部题目 */
export function makeMergeValidator(qRefs: string[], eRefs: string[]) {
  const qSet = new Set(qRefs)
  const eSet = new Set(eRefs)
  return (raw: unknown): RawMerge => {
    if (!isObj(raw)) throw new Error('顶层必须是 JSON 对象')
    const errs: string[] = []
    const newPoints: RawMerge['newPoints'] = []
    const nSet = new Set<string>()
    const np = raw.newPoints ?? []
    if (!Array.isArray(np)) throw new Error('newPoints 必须是数组')
    np.forEach((p, i) => {
      if (!isObj(p)) {
        errs.push(`newPoints[${i}] 不是对象`)
        return
      }
      const ref = String(p.ref ?? '').trim()
      const name = String(p.name ?? '').trim()
      if (!/^N\d+$/.test(ref)) errs.push(`newPoints[${i}].ref「${ref}」要写成 N1、N2…`)
      else if (nSet.has(ref)) errs.push(`newPoints 里 ${ref} 重复`)
      if (!name) errs.push(`newPoints[${i}].name 为空`)
      else if (!HAS_CJK.test(name)) errs.push(`考点名「${name}」要用中文`)
      else if (name.length > 40) errs.push(`考点名「${name.slice(0, 20)}…」太长，写成教材里的简短说法`)
      nSet.add(ref)
      const aliases = Array.isArray(p.aliases) ? p.aliases.map((a) => String(a).trim()).filter(Boolean) : []
      newPoints.push({ ref, name, aliases })
    })
    if (!isObj(raw.assign)) throw new Error('assign 必须是对象：{"q1":"E1",…}')
    const assign: Record<string, string> = {}
    const missing: string[] = []
    const unknownQ: string[] = []
    const badRef: string[] = []
    for (const [q, p] of Object.entries(raw.assign)) {
      if (!qSet.has(q)) {
        unknownQ.push(q)
        continue
      }
      const ref = String(p).trim()
      if (!eSet.has(ref) && !nSet.has(ref)) badRef.push(`${q}→${ref}`)
      assign[q] = ref
    }
    for (const q of qRefs) if (!(q in assign)) missing.push(q)
    if (missing.length) errs.push(`这些题没有归到考点：${missing.join(', ')}`)
    if (unknownQ.length) errs.push(`assign 里有不存在的题号：${unknownQ.join(', ')}`)
    if (badRef.length) errs.push(`assign 指向了不存在的考点编号：${badRef.slice(0, 20).join(', ')}`)
    const outline: RawMerge['outline'] = {}
    if (isObj(raw.outline)) {
      for (const [ref, flag] of Object.entries(raw.outline)) {
        if ((eSet.has(ref) || nSet.has(ref)) && (flag === 'must' || flag === 'exclude')) outline[ref] = flag
      }
    }
    if (errs.length) throw new Error(errs.join('；'))
    return { newPoints, assign, outline }
  }
}

function questionLine(ref: string, q: Question, paper: Paper, stemChars: number): string {
  const meta = [paper.year ?? paper.id, q.section, `第${q.no}题`, `${q.score}分`, q.response].join(' ')
  let body = q.stem
  if (q.options?.length) body += ' 选项：' + q.options.join(' | ')
  return `${ref} [${meta}] ${clipMiddle(body, stemChars)}`
}

export function buildMergeUser(args: {
  questionLines: string[]
  existingLines: string[]
  totalQuestions: number
  outlineText?: string
}): string {
  const { questionLines, existingLines, totalQuestions } = args
  // 提示区间沿用 v4（总题数的 1/4–1/2）。M1-A 试过按单卷题数改成 10–20（33 题时），首次结果没有变细，
  // 同卷大题撞车反而从 2/10 次变成 8/10 次（见 eval/reports/m1a-merge.md），所以没改；粗了由粒度检查兜底
  const lo = Math.max(1, Math.round(totalQuestions / 4))
  const hi = Math.max(lo + 1, Math.round(totalQuestions / 2))
  const parts: string[] = []
  parts.push(`课程里一共 ${totalQuestions} 道往年题，考点总数（含已有考点）一般在 ${lo}–${hi} 个之间。这次要归类的题有 ${questionLines.length} 道。`)
  if (existingLines.length) {
    parts.push('', '## 已有考点（学生已经在用，优先归到这里）', ...existingLines)
    parts.push(
      '',
      '归类时先逐个对照已有考点：题目考的知识点只要被某个已有考点覆盖，就归过去（已有考点更宽泛也算），不要为了分得更细而新建。',
      '只有所有已有考点都不涉及这道题的知识点时才新建（编号 N1、N2…）。',
    )
  } else {
    parts.push('没有已有考点，全部新建（编号 N1、N2…）。')
  }
  if (args.outlineText?.trim()) parts.push('', '## 划重点资料', clipMiddle(args.outlineText, 4000))
  parts.push('', '## 要归类的题目', ...questionLines)
  return parts.join('\n')
}

export async function mergePoints(
  llm: LlmClient,
  papers: Paper[],
  opts: MergeOptions = {},
): Promise<MergeResult> {
  const stemChars = opts.stemChars ?? 200
  const existing = (opts.existing ?? []).map(clonePoint)

  // 题目去重（同一道题出现在几套卷里，id 相同）
  const qById = new Map<string, { q: Question; paper: Paper }>()
  for (const p of papers) for (const q of p.questions) if (!qById.has(q.id)) qById.set(q.id, { q, paper: p })

  // 已经挂在已有考点下的题保持不动
  const assignment: Record<string, string> = {}
  for (const pt of existing) for (const qid of pt.questionIds) if (!(qid in assignment)) assignment[qid] = pt.id
  const todo = [...qById.keys()].filter((id) => !(id in assignment))
  const outline: Record<string, 'must' | 'exclude'> = {}
  const calls: MergeCall[] = []
  let granularity: GranularityReport | undefined

  if (todo.length > 0) {
    const qRefs = todo.map((_, i) => `q${i + 1}`)
    const eRefs = existing.map((_, i) => `E${i + 1}`)
    const questionLines = todo.map((id, i) => {
      const { q, paper } = qById.get(id)!
      return questionLine(qRefs[i], q, paper, stemChars)
    })
    const existingLines = existing.map((pt, i) => {
      const alias = pt.aliases.length ? `（又称：${pt.aliases.join('、')}）` : ''
      const qs = pt.questionIds.map((qid) => qById.get(qid)?.q).filter((q): q is Question => !!q)
      const examples = qs.slice(0, 3).map((q) => clipMiddle(q.stem, 80))
      const count = qs.length ? ` 已有 ${qs.length} 题` : ''
      return `${eRefs[i]} ${pt.name}${alias}${count}${examples.length ? '，例题：' + examples.join(' ／ ') : ''}`
    })
    const thinking = opts.thinking ?? 'disabled'
    const suffix = opts.stepSuffix ? `:${opts.stepSuffix}` : ''
    const baseStep = 'merge_points' + suffix
    const user = buildMergeUser({ questionLines, existingLines, totalQuestions: qById.size, outlineText: opts.outlineText })
    const validate = makeMergeValidator(qRefs, eRefs)
    const samples = Math.max(1, Math.floor(opts.samples ?? 1))
    const firstSamples = existing.length ? undefined : opts.firstMergeSamples
    const prompt = !existing.length && opts.firstMergeStudy
      ? { system: MERGE_STUDY_SYSTEM, promptVersion: PROMPT_VERSIONS.merge_study }
      : { system: MERGE_SYSTEM, promptVersion: PROMPT_VERSIONS.merge_points }
    if (firstSamples !== undefined && (!Number.isSafeInteger(firstSamples) || firstSamples < 1)) {
      throw new Error('首次归并的调用次数须为正整数')
    }
    const common = {
      temperature: 0,
      // 思考 tokens 也算在输出上限里
      maxTokens: thinking === 'disabled' ? 8192 : 32768,
      thinking,
      ...(opts.model ? { model: opts.model } : {}),
    }
    let nextCall = 0
    const call = async <T>(req: LlmJsonRequest<T> & { thinking?: ThinkingOpt }, kind: MergeCall['kind']): Promise<T> => {
      const index = nextCall++
      try {
        const r = await llm.chatJson(req)
        calls[index] = { step: req.step, kind, cached: r.cached, costYuan: r.costYuan, usage: r.usage }
        return r.data
      } catch (error) {
        const detail = isObj(error) ? error : {}
        const cost = detail.costYuan
        calls[index] = { step: req.step, kind, failed: true, cached: false,
          costYuan: typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : 0,
          usage: { promptTokens: 0, completionTokens: 0, model: typeof detail.llmModel === 'string' ? detail.llmModel : req.model ?? '未知' } }
        throw error
      }
    }
    let firstVotes: RawMerge[] = []
    // 一轮归并（samples > 1 时取共识），tag 区分补救时的重问
    const runMerge = async (tag: string, kind: MergeCall['kind']): Promise<RawMerge> => {
      const methodSamples = kind === 'merge' ? firstSamples : undefined
      const k = methodSamples ?? samples
      const ask = (i: number) => call({
        // 保留单次的缓存键，增加采样时只需补上其余回包。
        step: baseStep + tag + (i === 0 ? '' : `#s${i + 1}`),
        ...prompt, user, validate, ...common,
      }, kind)
      if (k === 1) return ask(0)
      const attempts = await Promise.allSettled(Array.from({ length: k }, (_, i) => ask(i)))
      const results = attempts.flatMap(a => a.status === 'fulfilled' ? [a.value] : [])
      const failure = attempts.find(a => a.status === 'rejected')
      if (failure && (!results.length || existing.length)) throw failure.reason
      if (kind === 'merge' && !existing.length && opts.firstMergeFine) firstVotes = results
      if (results.length === 1) return results[0]
      return consensusMerge(results, qRefs, methodSamples ? todo.map(id => qById.get(id)!.q) : undefined, opts.unanimousConcepts)
    }

    let data = await runMerge('', 'merge')

    const gOpts = opts.granularity === false ? null : (opts.granularity ?? {})
    if (gOpts) {
      const range = estimatePointRange(papers)
      const large = largeQuestionIds(papers)
      const gQuestions: FineQuestion[] = todo.map((id, i) => {
        const { q, paper } = qById.get(id)!
        return {
          ref: qRefs[i], paperId: paper.id, score: q.score, large: large.has(id), stem: q.stem, response: q.response,
          label: `${paper.year ?? paper.id} ${q.section} 第${q.no}题`,
        }
      })
      const scope: GranularityReport['scope'] = existing.length ? 'new' : 'all'
      const check = (d: RawMerge) => checkGranularity(d, gQuestions, { scope, range, shareLimit: gOpts.shareLimit })
      const before = check(data)
      const report: GranularityReport = { scope, range, before, remedy: 'none', candidates: [], chosen: 'original', final: before }
      const remedy = gOpts.remedy ?? 'split'
      const original = data
      if (before.triggered && remedy !== 'off') {
        let best = { tag: 'original', data, check: before }
        try {
          if (remedy === 'split' && before.suspects.length) {
            report.remedy = 'split'
            const groups: SplitGroup[] = before.suspects.map((ref) => {
              const refsIn = qRefs.filter((q) => data.assign[q] === ref)
              return {
                ref,
                name: data.newPoints.find((p) => p.ref === ref)?.name ?? ref,
                reasons: before.issues
                  .filter((x) => (x.kind === 'too_few' ? x.refs.includes(ref) : x.ref === ref))
                  .map((x) => (x.kind === 'too_few' ? `${x.message}，这个考点题数偏多（${refsIn.length} 题）` : x.message)),
                lines: refsIn.map((q) => questionLines[qRefs.indexOf(q)]),
                qRefs: refsIn,
              }
            })
            const usedRefs = new Set(Object.values(data.assign))
            const otherNames = [
              ...existing.map((p) => p.name),
              ...data.newPoints.filter((p) => usedRefs.has(p.ref) && !before.suspects.includes(p.ref)).map((p) => p.name),
            ]
            const split = await call<RawMerge>(
              {
                step: 'merge_split' + suffix,
                promptVersion: PROMPT_VERSIONS.merge_split,
                system: MERGE_SPLIT_SYSTEM,
                user: buildSplitUser({ groups, otherNames }),
                validate: makeSplitValidator(groups),
                ...common,
              },
              'split',
            )
            const composed = applySplit(data, groups, split)
            const c = check(composed)
            report.candidates.push({ tag: 'split', check: c })
            if (c.penalty < best.check.penalty) best = { tag: 'split', data: composed, check: c }
          } else if (remedy === 'resample') {
            report.remedy = 'resample'
            const max = Math.max(1, Math.floor(gOpts.maxResamples ?? 2))
            for (let i = 2; i <= max + 1; i++) {
              const tag = `resample#${i}`
              const d = await runMerge(`#g${i}`, 'resample')
              const c = check(d)
              report.candidates.push({ tag, check: c })
              if (c.penalty < best.check.penalty) best = { tag, data: d, check: c }
              if (!c.triggered) break
            }
          }
        } catch (e) {
          // 补救失败（校验不过、超预算、网络）不影响归并，沿用目前最好的结果
          report.error = (e as Error).message || String(e)
        }
        data = best.data
        report.chosen = best.tag
        report.final = best.check
      }
      if (opts.firstMergeFine && scope === 'all' && !report.error) {
        const pairs = findFinePairs(data, gQuestions, range.hi, firstVotes, report.chosen === 'split' ? original : undefined)
        const start = report.final
        const penalty = finePenalty(start.penalty, pairs, data, data)
        const fine: FineReport = { count: start.pointCount, upper: range.hi, pairs, before: penalty, after: penalty, joined: 0 }
        report.fine = fine
        if (pairs.length && remedy !== 'off') {
          try {
            const joins = await call({
              step: 'merge_join' + suffix, promptVersion: PROMPT_VERSIONS.merge_join, system: MERGE_JOIN_SYSTEM,
              user: buildJoinUser(data, pairs, qRefs, questionLines), validate: makeJoinValidator(data, pairs), ...common,
            }, 'join')
            const candidate = applyJoins(data, pairs, joins)
            const structural = check(candidate)
            fine.candidate = finePenalty(structural.penalty, pairs, data, candidate)
            // 同卷大题、分值占比和数量下限优先于去重，不能用少几个考点抵消新问题。
            const overweight = structural.issues.some(x => x.kind === 'score_share'
              && qRefs.some(q => candidate.assign[q] === x.ref && data.assign[q] !== x.ref))
            if (fine.candidate < penalty && structural.collisions <= start.collisions && !overweight
                && structural.pointCount >= Math.min(range.lo, start.pointCount)) {
              data = candidate
              fine.after = fine.candidate
              fine.joined = joins.length
              report.final = structural
            }
          } catch {
            report.error = '相近考点复核未完成，已保留复核前的分组'
          }
        }
      }
      granularity = report
    }
    applyMergeResult(data, { todo, qRefs, existing, assignment, outlineOut: outline })
  }

  // 组装考点：已有考点 + 新考点，questionIds 按 assignment 重建
  const byId = new Map(existing.map((p) => [p.id, p]))
  for (const pt of byId.values()) pt.questionIds = []
  for (const [qid, pid] of Object.entries(assignment)) byId.get(pid)?.questionIds.push(qid)
  const points = computeStats([...byId.values()], papers)
  const ids = new Set(points.map((p) => p.id))
  for (const id of Object.keys(outline)) if (!ids.has(id)) delete outline[id]
  return { points, assignment: pickAssignment(assignment, points), outline, calls, ...(granularity ? { granularity } : {}) }
}

/**
 * 把模型结果落到 existing / assignment 上（就地修改）。
 * 新考点：同名（规范化后）的合并；和已有考点同名的直接挂到已有考点；没被用到的丢掉。
 */
export function applyMergeResult(
  data: RawMerge,
  ctx: {
    todo: string[]
    qRefs: string[]
    existing: ExamPoint[]
    assignment: Record<string, string>
    /** 传了就把本次模型给的划重点标记（pointId → 标记）记进来 */
    outlineOut?: Record<string, 'must' | 'exclude'>
  },
): void {
  const { todo, qRefs, existing, assignment, outlineOut } = ctx
  const usedIds = new Set(existing.map((p) => p.id))
  const byName = new Map(existing.map((p) => [normalizePointName(p.name), p]))
  const refToId = new Map<string, string>()
  existing.forEach((p, i) => refToId.set(`E${i + 1}`, p.id))

  const usedRefs = new Set(Object.values(data.assign))
  for (const np of data.newPoints) {
    if (!usedRefs.has(np.ref)) continue
    const key = normalizePointName(np.name)
    const same = byName.get(key)
    if (same) {
      refToId.set(np.ref, same.id)
      for (const a of np.aliases) if (!same.aliases.includes(a) && a !== same.name) same.aliases.push(a)
      continue
    }
    let id = pointIdFor(np.name)
    for (let k = 2; usedIds.has(id); k++) id = pointIdFor(np.name, String(k))
    usedIds.add(id)
    const pt: ExamPoint = {
      id,
      name: np.name,
      aliases: np.aliases.filter((a) => a !== np.name),
      tier: 'none',
      stats: { papersHit: 0, papersTotal: 0, totalScore: 0, avgScorePerPaper: 0, responseTypes: [] },
      questionIds: [],
      slideRefs: [],
      origin: 'model',
    }
    existing.push(pt)
    byName.set(key, pt)
    refToId.set(np.ref, id)
  }
  for (const [ref, flag] of Object.entries(data.outline)) {
    const id = refToId.get(ref)
    const pt = existing.find((p) => p.id === id)
    if (pt) {
      pt.outlineFlag = flag
      if (outlineOut) outlineOut[pt.id] = flag
    }
  }
  todo.forEach((qid, i) => {
    const pid = refToId.get(data.assign[qRefs[i]])
    if (pid) assignment[qid] = pid
  })
}

function pickAssignment(assignment: Record<string, string>, points: ExamPoint[]): Record<string, string> {
  const ids = new Set(points.map((p) => p.id))
  const out: Record<string, string> = {}
  for (const [q, p] of Object.entries(assignment)) if (ids.has(p)) out[q] = p
  return out
}

function clonePoint(p: ExamPoint): ExamPoint {
  return {
    ...p,
    aliases: [...p.aliases],
    questionIds: [...p.questionIds],
    slideRefs: p.slideRefs.map((s) => ({ ...s })),
    stats: { ...p.stats, responseTypes: [...p.stats.responseTypes] },
  }
}

/**
 * 多次采样取共识：
 * 1. 每次采样里每道题的标签 = 已有考点编号（E*）或新考点名（规范化后）
 * 2. 两题的共现率 = 同组的采样次数 ÷ k；平均连接凝聚聚类，簇间平均共现率 > 0.5 才合并（过半数同意）
 * 3. 每个簇按（题 × 采样）投票选标签：E* 直接挂已有考点；新考点取得票最多且没被别的簇用掉的名字，其余名字做别名
 * 传入原题时，跨作答方式须有方法词佐证。可选允许至少三份全票支持的识记、阐释题跨题型。
 */
export function consensusMerge(samples: RawMerge[], qRefs: string[], questions?: Pick<Question, 'response' | 'stem' | 'options'>[], unanimousConcepts = false): RawMerge {
  const k = samples.length
  const n = qRefs.length
  if (!k || (questions && questions.length !== n)) throw new Error('共识需要成功的归并结果，题目与编号须逐一对应')
  // 每次采样：题 → 标签；标签 → 显示名、别名、划重点标记
  const display = new Map<string, Map<string, number>>() // 标签 → 原始名字计数
  const aliasPool = new Map<string, Set<string>>()
  const flagVotes = new Map<string, Map<'must' | 'exclude', number>>()
  const labels: string[][] = samples.map((smp) => {
    const refLabel = new Map<string, string>()
    const used = new Set(Object.values(smp.assign))
    for (const np of smp.newPoints) {
      if (!used.has(np.ref)) continue
      const label = 'N:' + normalizePointName(np.name)
      refLabel.set(np.ref, label)
      const d = display.get(label) ?? new Map<string, number>()
      d.set(np.name, (d.get(np.name) ?? 0) + 1)
      display.set(label, d)
      const a = aliasPool.get(label) ?? new Set<string>()
      for (const x of np.aliases) a.add(x)
      aliasPool.set(label, a)
    }
    const labelOf = (ref: string) => refLabel.get(ref) ?? ref // E* 原样
    const flags = new Map<string, Set<'must' | 'exclude'>>()
    for (const [ref, flag] of Object.entries(smp.outline)) {
      if (!used.has(ref)) continue
      const l = labelOf(ref)
      const seen = flags.get(l) ?? new Set()
      seen.add(flag)
      flags.set(l, seen)
    }
    // 同一次采样中同名考点只投一票，互相矛盾的标记弃权。
    for (const [l, seen] of flags) {
      if (seen.size !== 1) continue
      const [flag] = seen
      const m = flagVotes.get(l) ?? new Map<'must' | 'exclude', number>()
      m.set(flag, (m.get(flag) ?? 0) + 1)
      flagVotes.set(l, m)
    }
    return qRefs.map((q) => labelOf(smp.assign[q]))
  })

  const labelTotal = new Map<string, number>()
  for (const row of labels) for (const l of row) labelTotal.set(l, (labelTotal.get(l) ?? 0) + 1)

  const supports = questions && methodEvidence(questions, [...display.keys()].map(l => l.slice(2)))
  // 识记、阐释可以换问法。步骤、作图、证明等练习继续要求题面方法词相符。
  const concepts = unanimousConcepts && k >= 3 && questions?.map(q => CONCEPT_RESPONSES.has(q.response))
  // 矩阵存同组票数。相同作答方式也必须得到模型的同组票。
  const co: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let c = 0
      for (let s = 0; s < k; s++) if (labels[s][i] === labels[s][j]) c++
      if (supports && !supports(i, j) && !(concepts && c === k && concepts[i] && concepts[j])) continue
      co[i][j] = co[j][i] = c
    }
  }
  // 平均连接凝聚聚类
  const clusters: number[][] = qRefs.map((_, i) => [i])
  for (;;) {
    let bestSum = k
    let bestPairs = 2
    let bi = -1
    let bj = -1
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        let sum = 0
        for (const i of clusters[a]) for (const j of clusters[b]) sum += co[i][j]
        const pairs = clusters[a].length * clusters[b].length
        // 严格过半。按分数交叉相乘，平局保留卷面顺序最早的一对簇。
        if (sum * bestPairs > bestSum * pairs) {
          bestSum = sum
          bestPairs = pairs
          bi = a
          bj = b
        }
      }
    }
    if (bi < 0) break
    clusters[bi] = clusters[bi].concat(clusters[bj])
    clusters.splice(bj, 1)
  }

  // 给簇选标签：大簇先选
  clusters.sort((a, b) => b.length - a.length || a[0] - b[0])
  const taken = new Set<string>()
  const newPoints: RawMerge['newPoints'] = []
  const assign: Record<string, string> = {}
  const outline: RawMerge['outline'] = {}
  const rankVotes = (a: [string, number], b: [string, number]) =>
    b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  const nameOf = (label: string) =>
    [...display.get(label)!].sort(rankVotes)[0][0]
  for (const members of clusters) {
    const votes = new Map<string, number>()
    for (const i of members) for (let s = 0; s < k; s++) votes.set(labels[s][i], (votes.get(labels[s][i]) ?? 0) + 1)
    const ranked = [...votes.entries()].sort(rankVotes)
    const chosen = ranked.find(([l]) => !l.startsWith('N:') || !taken.has(l))?.[0] ?? ranked[0][0]
    let ref: string
    if (!chosen.startsWith('N:')) {
      ref = chosen // 已有考点 E*
    } else {
      ref = `N${newPoints.length + 1}`
      const baseName = nameOf(chosen)
      let name = baseName
      if (taken.has(chosen)) {
        // 只有同一个名字可用时，保留分组，并避开真实回包中已经出现的带序号名字。
        for (let serial = 2; ; serial++) {
          const suffix = `（${serial}）`
          name = baseName.slice(0, 40 - suffix.length) + suffix
          const label = 'N:' + normalizePointName(name)
          if (!taken.has(label) && !display.has(label)) break
        }
      }
      taken.add('N:' + normalizePointName(name))
      // 别名：主要落在这个簇里（过半票数）的其他新考点名，加上模型给的别名
      const aliases = new Set<string>(aliasPool.get(chosen) ?? [])
      for (const [l, c] of ranked) {
        if (l === chosen || !l.startsWith('N:') || c * 2 <= (labelTotal.get(l) ?? 0)) continue
        aliases.add(nameOf(l))
        for (const a of aliasPool.get(l) ?? []) aliases.add(a)
      }
      aliases.delete(name)
      newPoints.push({ ref, name, aliases: [...aliases].sort().slice(0, 5) })
    }
    const fv = flagVotes.get(chosen)
    if (fv) {
      const [flag, cnt] = [...fv.entries()].sort(rankVotes)[0]
      if (cnt * 2 > k) outline[ref] = flag
    }
    for (const i of members) assign[qRefs[i]] = ref
  }
  return { newPoints, assign, outline }
}
