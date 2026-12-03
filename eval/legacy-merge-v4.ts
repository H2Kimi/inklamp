/**
 * 修复前（merge-points-v4，基线提交 ef19a80）的归并请求，原样复刻，只给评测用。
 * 用途：修复后的代码改了提示词，评测脚本仍能按 v4 的缓存键重放「修复前」的结果（命中 .data/cache/llm，不花钱），
 * 补跑新的独立调用时也用同一套请求。不要在产品代码里引用。
 */
import type { ExamPoint, LlmClient, LlmUsage, Paper, Question } from '../packages/core/src/types.ts'
import { applyMergeResult, computeStats, makeMergeValidator, clipMiddle, type RawMerge } from '../packages/core/src/extract/index.ts'

export const MERGE_PROMPT_VERSION_V4 = 'merge-points-v4'

export const MERGE_SYSTEM_V4 = `你是大学课程的期末复习助教。任务：把往年试卷里的题目归到「考点」。

考点 = 考试里反复出现的一类考法：考查同一个知识点、用同一套方法解的题归在一起。
考点名：中文，像教材目录或复习提纲里的说法；不要复述题目，不要带题号、年份、分值，不要写「综合题」「其他」「基础知识」这种名字。

怎么分（按顺序判断）：
1. 计算、解答、证明这类分值大的题：几套卷里只换了数字或字母、解题步骤相同的题（母题）归成一个考点，并且单独成考点，不要和解法不同的大题并在一起——哪怕它们属于同一章。比如会计课里「编制固定资产折旧分录」和「计算固定资产处置损益」同属一章，但要分成两个考点。
2. 选择、填空这类小题：按它考查的具体知识点或结论归；和某个大题考点用的是同一个结论、同一种方法时，可以归进那个考点。
3. 有小问（1）（2）的题：按整道题的主要任务归（通常是分值最大的那一问、往往是最后一问），不要只看第一问。
4. 检查：同一个考点里的题，应该能用同一套方法或同一个结论做出来；做不到就拆开。也不要一题一个考点——几道题考的是同一个结论就合并。

规则：
- 每道题必须恰好归到一个考点（有多个知识点时选最主要考查的那个）。
- 用户消息里如果列了「已有考点」（编号 E1、E2…）：它们是学生已经在用的考点，优先级高于上面的分法。题目考的知识点只要被某个已有考点覆盖（哪怕已有考点比上面的分法更粗、名字更宽泛），就归过去，不要为了分得更细而新建；只有所有已有考点都不涉及这道题的知识点时才新建，新建的考点不能和已有考点意思重叠。不要改已有考点的名字。没有列已有考点时，全部新建。
- 新建考点用编号 N1、N2…，给出 name，可以给 aliases（教材里的其他叫法，没有就空数组）。
- 如果给了「划重点」资料，在 outline 里标出资料明确说必考（must）或不考（exclude）的考点编号；没提到的不要标。没给资料就输出空对象。

只输出一个 JSON 对象，先列新考点，再列每道题的归属：
{"newPoints":[{"ref":"N1","name":"……","aliases":[]},{"ref":"N2","name":"……","aliases":[]}],"assign":{"q1":"N1","q2":"N2","q3":"N1"},"outline":{}}
assign 里要列出全部题目编号，每个编号只出现一次；值是 N 编号或已有考点的 E 编号。`

function questionLineV4(ref: string, q: Question, paper: Paper, stemChars: number): string {
  const meta = [paper.year ?? paper.id, q.section, `第${q.no}题`, `${q.score}分`, q.response].join(' ')
  let body = q.stem
  if (q.options?.length) body += ' 选项：' + q.options.join(' | ')
  return `${ref} [${meta}] ${clipMiddle(body, stemChars)}`
}

export function buildMergeUserV4(args: { questionLines: string[]; existingLines: string[]; totalQuestions: number; outlineText?: string }): string {
  const { questionLines, existingLines, totalQuestions } = args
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

export interface LegacyMergeOut {
  points: ExamPoint[]
  assignment: Record<string, string>
  /** 模型原始结果（题目编号 q1… 按 todo 顺序） */
  raw: RawMerge
  /** todo[i] 对应 q{i+1} */
  todo: string[]
  usage: LlmUsage
  cached: boolean
  costYuan: number
}

/** v4 的 mergePoints（单次调用、关思考），逻辑与 ef19a80 的 merge.ts 一致 */
export async function mergePointsV4(
  llm: LlmClient,
  papers: Paper[],
  opts: { existing?: ExamPoint[]; stepSuffix?: string; stemChars?: number } = {},
): Promise<LegacyMergeOut> {
  const stemChars = opts.stemChars ?? 200
  const existing = (opts.existing ?? []).map((p) => ({ ...p, aliases: [...p.aliases], questionIds: [...p.questionIds], slideRefs: p.slideRefs.map((s) => ({ ...s })), stats: { ...p.stats, responseTypes: [...p.stats.responseTypes] } }))
  const qById = new Map<string, { q: Question; paper: Paper }>()
  for (const p of papers) for (const q of p.questions) if (!qById.has(q.id)) qById.set(q.id, { q, paper: p })
  const assignment: Record<string, string> = {}
  for (const pt of existing) for (const qid of pt.questionIds) if (!(qid in assignment)) assignment[qid] = pt.id
  const todo = [...qById.keys()].filter((id) => !(id in assignment))
  const qRefs = todo.map((_, i) => `q${i + 1}`)
  const eRefs = existing.map((_, i) => `E${i + 1}`)
  const questionLines = todo.map((id, i) => {
    const { q, paper } = qById.get(id)!
    return questionLineV4(qRefs[i], q, paper, stemChars)
  })
  const existingLines = existing.map((pt, i) => {
    const alias = pt.aliases.length ? `（又称：${pt.aliases.join('、')}）` : ''
    const qs = pt.questionIds.map((qid) => qById.get(qid)?.q).filter((q): q is Question => !!q)
    const examples = qs.slice(0, 3).map((q) => clipMiddle(q.stem, 80))
    const count = qs.length ? ` 已有 ${qs.length} 题` : ''
    return `${eRefs[i]} ${pt.name}${alias}${count}${examples.length ? '，例题：' + examples.join(' ／ ') : ''}`
  })
  const step = 'merge_points' + (opts.stepSuffix ? `:${opts.stepSuffix}` : '')
  const user = buildMergeUserV4({ questionLines, existingLines, totalQuestions: qById.size })
  const res = await llm.chatJson({
    step, promptVersion: MERGE_PROMPT_VERSION_V4, system: MERGE_SYSTEM_V4, user,
    validate: makeMergeValidator(qRefs, eRefs), temperature: 0, maxTokens: 8192, thinking: 'disabled',
  } as Parameters<LlmClient['chatJson']>[0])
  const raw = res.data as RawMerge
  applyMergeResult(raw, { todo, qRefs, existing, assignment })
  const byId = new Map(existing.map((p) => [p.id, p]))
  for (const pt of byId.values()) pt.questionIds = []
  for (const [qid, pid] of Object.entries(assignment)) byId.get(pid)?.questionIds.push(qid)
  const points = computeStats([...byId.values()], papers)
  const ids = new Set(points.map((p) => p.id))
  const asg: Record<string, string> = {}
  for (const [q, p] of Object.entries(assignment)) if (ids.has(p)) asg[q] = p
  return { points, assignment: asg, raw, todo, usage: res.usage, cached: res.cached, costYuan: res.costYuan }
}
