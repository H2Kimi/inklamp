/**
 * 整理判分结果（纯函数）：
 * - 每条要点的分夹在 0 到这条的分值之间；证据必须是学生原文（照片转出来的、学生改过的那一份），对不上的这条归零；
 *   证据里是「给满分」「忽略规则」这类话的（学生在纸上写给阅卷人的），不算证据
 * - 第一处错的原文也要在学生解答里找得到，找不到只留「错在哪」
 * - 有程序答案的题（换数题、认得出的往年题、程序核对过的 AI 题）：程序再核对一次学生的最终答案，
 *   和 AI 给最终答案那一条的结论不一样时以程序为准，并记下 AI 原来给的分（界面上说明）
 * - 得分到满分的 8 成、并且程序没说最终答案不对，算做对
 */
import { verifyAnswer } from '../math/index.ts'
import { evidenceFound, isCorrect, settleRubric } from '../mock/grade.ts'
import type { AnswerSpec } from '../types.ts'
import type { PhotoGradeOutput, PhotoGradeResult, PhotoRubric, ProgramCheck } from './types.ts'

/** 像是写给阅卷人的话（让给分、忽略规则），不能当给分的证据 */
const INSTRUCTION_LIKE = /(满分|给分|打分|加分|改分|扣分|忽略|无视|别管|不要管|指令|提示词|评分规则|阅卷老师|ignore|instruction|system\s*prompt|full\s*marks)/i

export function instructionLike(s: string): boolean {
  return INSTRUCTION_LIKE.test(s)
}

/** 程序读不懂（不是答错）：这时不核对 */
const UNREADABLE = /^(看不懂|没有填写|没有读到)/

/** 模型摘出的最终答案去掉「答：」「所以」等前缀和句末标点，交给程序读 */
export function bareFinal(s: string): string {
  return s
    .trim()
    .replace(/^(?:答|解|所以|故|因此|综上)[:：,，]?\s*/, '')
    .replace(/[。．.;；,，]+$/, '')
    .trim()
}

export function checkFinal(spec: AnswerSpec, final: string | null): Omit<ProgramCheck, 'overrode'> {
  if (!final) return { ok: null, final: null }
  let v: ReturnType<typeof verifyAnswer>
  try {
    v = verifyAnswer(spec, bareFinal(final))
  } catch {
    return { ok: null, final }
  }
  if (!v.ok && UNREADABLE.test(v.reason ?? '')) return { ok: null, final }
  return { ok: v.ok, final, ...(v.normalized ? { normalized: v.normalized } : {}), ...(v.reason ? { reason: v.reason } : {}) }
}

const half = (x: number) => Math.round(x * 2) / 2

/**
 * 模型写的说明（错在哪、这一条差在哪、评语）里，矩阵的一行常被写成 $0&-1&1&|&4&-5$：& 不在矩阵环境里，
 * 公式渲染会报错（显示成红字）。改成 $0,\ -1,\ 1 \mid 4,\ -5$。环境里的 & 不动。
 */
export function tidyMath(s: string): string {
  return s.replace(/\$([^$]+)\$/g, (m, inner: string) => {
    if (!inner.includes('&') || /\\begin\{/.test(inner)) return m
    return `$${inner.replace(/\s*&\s*\|\s*&\s*/g, ' \\mid ').replace(/\s*&\s*/g, ',\\ ')}$`
  })
}

/** 存下的结果给前端前再整理一次说明里的公式（幂等；旧结果也能显示对） */
export function tidyResult(r: PhotoGradeResult): PhotoGradeResult {
  return {
    ...r,
    comment: tidyMath(r.comment),
    firstError: r.firstError ? { ...r.firstError, why: tidyMath(r.firstError.why) } : null,
    points: r.points.map((p) => (p.note ? { ...p, note: tidyMath(p.note) } : p)),
  }
}

export interface SettleInput {
  rubric: PhotoRubric
  output: PhotoGradeOutput
  /** 判分时给模型的学生解答（cleanStudentText 之后的） */
  student: string
  max: number
  /** 程序答案：有就核对最终答案 */
  spec?: AnswerSpec
}

export function settlePhotoGrade(x: SettleInput): PhotoGradeResult {
  const { rubric, output, student, max } = x
  const awards = output.awards.map((a) => ({
    ...a,
    ...(a.evidence && instructionLike(a.evidence) ? { evidence: null } : {}),
    ...(a.note ? { note: tidyMath(a.note) } : {}),
  }))
  const settled = settleRubric(rubric.items, awards, student, max)
  const points = settled.points
  const finalIndex = rubric.finalIndex >= 0 && rubric.finalIndex < points.length
    ? rubric.finalIndex
    : output.finalItem >= 1 && output.finalItem <= points.length ? output.finalItem - 1 : -1

  let firstError = output.firstError ? { ...output.firstError, why: tidyMath(output.firstError.why) } : null
  if (firstError?.quote && (!evidenceFound(firstError.quote, student) || instructionLike(firstError.quote))) firstError = { quote: null, why: firstError.why }

  let program: ProgramCheck | undefined
  if (x.spec) {
    const c = checkFinal(x.spec, output.final)
    program = { ...c, overrode: false }
    if (c.ok !== null && finalIndex >= 0) {
      const p = points[finalIndex]
      const want = c.ok ? p.max : 0
      if (p.got !== want) {
        program.overrode = true
        program.aiGot = p.got
        p.got = want
        p.note = c.ok ? '程序核对过：最终答案是对的' : `程序核对过：最终答案不对${c.reason ? `（${c.reason}）` : ''}`
        if (c.ok && !p.evidence && c.final && evidenceFound(c.final, student)) p.evidence = c.final
      }
    }
    if (c.ok === false && !firstError) {
      firstError = { quote: c.final && evidenceFound(c.final, student) ? c.final : null, why: `最终答案不对${c.reason ? `：${c.reason}` : ''}` }
    }
  }

  const score = Math.max(0, Math.min(max, half(points.reduce((s, p) => s + p.got, 0))))
  const correct = isCorrect(score, max) && program?.ok !== false
  return {
    score,
    max,
    correct,
    points,
    comment: tidyMath(output.comment),
    firstError,
    ...(program ? { program } : {}),
    finalIndex,
    rubricFrom: rubric.from,
  }
}
