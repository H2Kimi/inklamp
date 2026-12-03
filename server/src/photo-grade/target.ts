/**
 * 拍照判的是哪道题：题面、满分、考点，以及现成的评分要点和程序答案。
 * - 换数题（variant:…）：程序按 seed 算的答案和分步 → 程序列要点，最终答案程序核对
 * - 往年题、习题：认得出的（math.stemSteps）同上；其余用模拟冲刺给它配过的要点（qgen_keys），
 *   都没有时带上「看答案和思路」存下的解答或题目自带的答案，先配一份要点（rubric.ts）
 * - AI 出的题（gen:…）：出题时带的要点；程序核对过的按程序算的答案核对最终答案
 * - 模拟卷里的一道题：卷子里存的判法（按要点判的那份），没配好答案时先配
 * 课堂题（lesson:…）和选择题不用拍照交。
 */
import { math, mock } from '@exam/core'
import type { AnswerSpec, ResponseType } from '@exam/core'
import { type PhotoRubric, programRubric } from '@exam/core/photo-grade/index.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { type EffectiveView, effectiveView } from '../analysis.ts'
import { type Course, listOverrides } from '../repo.ts'
import { mergedInto, parseVariantId } from '../practice.ts'
import { readStoredSolution } from '../solutions.ts'
import { getGen, getKey } from '../qgen/store.ts'
import { isGenId } from '../qgen/resolve.ts'
import { getMock, listItems, type ItemRow, type MockRow } from '../mock/store.ts'
import { prepareKeys } from '../mock/prepare.ts'

/** 换数题没有分值：按一道 10 分的计算题算 */
export const VARIANT_SCORE = 10
/** 往年题没写分值时 */
export const DEFAULT_SCORE = 10

export interface GradeTarget {
  questionId: string
  /** 作答记在哪个考点（生效视图里的）；找不到为 null（只记判分，不记作答） */
  pointId: string | null
  stem: string
  options?: string[]
  response: ResponseType
  max: number
  /** 程序答案：有就核对最终答案 */
  spec?: AnswerSpec
  /** 现成的评分要点 */
  rubric?: PhotoRubric
  /** 没有要点时，配要点用的参考解答 */
  reference?: string
  mock?: { mockId: string; ord: number }
}

/** 考点被合并过时顺着合并找现在的考点 */
export function livePoint(ctx: AppContext, courseId: string, view: EffectiveView, pid: string | null | undefined): string | null {
  if (!pid) return null
  if (view.points.some((p) => p.id === pid)) return pid
  return mergedInto(listOverrides(ctx.db, courseId).map((o) => o.op), pid, new Set(view.points.map((p) => p.id)))
}

function checkResponse(response: ResponseType): void {
  if (mock.kindOf(response) === 'choice') throw new ApiError(400, '选择题、判断题直接选就行，不用拍照')
}

/** 存下的要点（模拟冲刺配的、拍照判分时配的）→ 要点；配要点时写的最后一条是最终答案 */
function storedRubric(ctx: AppContext, courseId: string, questionId: string, max: number): PhotoRubric | undefined {
  const k = getKey(ctx.db, courseId, questionId) as (ReturnType<typeof getKey> & { finalIndex?: number }) | undefined
  if (!k?.rubric?.length) return undefined
  const items = mock.scaleRubric(k.rubric, max)
  const reference = [k.reference ?? '', `答案：${k.answer}`].filter(Boolean).join('\n\n')
  const finalIndex = typeof k.finalIndex === 'number' && k.finalIndex >= 0 && k.finalIndex < items.length ? k.finalIndex : -1
  return { items, finalIndex, reference, from: 'ai' }
}

function exampleOf(stem: string): math.ExampleSteps | null {
  try {
    return math.stemSteps(stem)
  } catch {
    return null
  }
}

/** 练习页、错题本里的一道题 */
export function resolveQuestion(ctx: AppContext, course: Course, questionId: string, pointId?: string | null): GradeTarget {
  const view = effectiveView(ctx.db, course.id)
  if (questionId.startsWith('lesson:')) throw new ApiError(400, '课堂题不用拍照交')

  const v = parseVariantId(questionId)
  if (v) {
    let ex: math.ExampleSteps
    try {
      ex = math.exampleSteps(v.family, v.seed)
    } catch {
      throw new ApiError(404, '这道题不存在')
    }
    const pid = livePoint(ctx, course.id, view, pointId)
    if (!pid) throw new ApiError(400, '换数题要带上考点')
    return { questionId, pointId: pid, stem: ex.stem, response: 'math_steps', max: VARIANT_SCORE, spec: ex.answer, rubric: programRubric(ex, VARIANT_SCORE) }
  }

  if (isGenId(questionId)) {
    const g = getGen(ctx.db, course.id, questionId)?.q
    if (!g) throw new ApiError(404, '这道题不存在')
    checkResponse(g.response)
    const max = g.score > 0 ? g.score : DEFAULT_SCORE
    const spec = g.verified?.spec
    const reference = [g.reference ?? g.solution, `答案：${g.verified?.content ?? g.answer}`].filter(Boolean).join('\n\n')
    const rubric: PhotoRubric | undefined = g.rubric?.length
      ? { items: mock.scaleRubric(g.rubric, max), finalIndex: -1, reference, from: 'ai' }
      : storedRubric(ctx, course.id, questionId, max)
    return {
      questionId, pointId: livePoint(ctx, course.id, view, pointId ?? g.pointId), stem: g.stem, ...(g.options?.length ? { options: g.options } : {}),
      response: g.response, max, ...(spec ? { spec } : {}), ...(rubric ? { rubric } : { reference }),
    }
  }

  // 往年题、习题：同一道题出现在几套卷里时取年份最新的一套
  let found: { stem: string; options?: string[]; response: ResponseType; score: number; answer?: string; spec?: AnswerSpec } | null = null
  for (const p of view.papers) {
    const q = p.questions.find((x) => x.id === questionId)
    if (q) {
      found = {
        stem: q.stem, ...(q.options?.length ? { options: q.options } : {}), response: q.response, score: q.score,
        ...(q.answer?.content ? { answer: q.answer.content } : {}),
        ...(q.answer?.spec && q.answer.spec.type !== 'choice' && q.answer.spec.type !== 'text' ? { spec: q.answer.spec as AnswerSpec } : {}),
      }
    }
  }
  if (!found) throw new ApiError(404, '这道题不存在（原题所在的资料可能被删掉了）')
  checkResponse(found.response)
  if (found.options?.length) throw new ApiError(400, '选择题、判断题直接选就行，不用拍照')
  const max = found.score > 0 ? found.score : DEFAULT_SCORE
  const pid = livePoint(ctx, course.id, view, pointId ?? view.assignment[questionId])
  const base = { questionId, pointId: pid, stem: found.stem, response: found.response, max }
  const ex = exampleOf(found.stem)
  if (ex) return { ...base, spec: ex.answer, rubric: programRubric(ex, max) }
  const rubric = storedRubric(ctx, course.id, questionId, max)
  if (rubric) return { ...base, ...(found.spec ? { spec: found.spec } : {}), rubric }
  const reference = readStoredSolution(ctx, course.id, questionId) ?? found.answer
  return { ...base, ...(found.spec ? { spec: found.spec } : {}), ...(reference ? { reference } : {}) }
}

/** 模拟卷里能拍照交的题：简答、计算、证明、论述（考场里是大文本框的那种） */
export const photoItem = (it: ItemRow) => it.data.input.type === 'essay'

export function mockItemOr404(ctx: AppContext, course: Course, mockId: string, ord: number): { m: MockRow; it: ItemRow } {
  const m = getMock(ctx.db, mockId)
  if (!m || m.courseId !== course.id) throw new ApiError(404, '这套卷不存在')
  const it = listItems(ctx.db, mockId).find((x) => x.ord === ord)
  if (!it) throw new ApiError(404, '这道题不存在')
  return { m, it }
}

/**
 * 模拟卷里的一道题。prepare：参考答案还没配好时先配（判分时）；报价时不配，按「要先配要点」估价。
 */
export async function resolveMockItem(ctx: AppContext, course: Course, mockId: string, ord: number, opts: { prepare: boolean }): Promise<GradeTarget> {
  let { it } = mockItemOr404(ctx, course, mockId, ord)
  if (!photoItem(it)) throw new ApiError(400, '这道题直接填答案就行，不用拍照')
  if (!it.questionId) throw new ApiError(409, '这道题还没出好')
  if (!it.data.key && opts.prepare) {
    await prepareKeys(ctx, mockId)
    it = mockItemOr404(ctx, course, mockId, ord).it
    if (!it.data.key) throw new ApiError(502, '这道题的参考答案还没配好，重试一下')
  }
  const key = it.data.key
  const questionId = it.questionId
  if (!questionId) throw new ApiError(409, '这道题还没出好')
  const view = effectiveView(ctx.db, course.id)
  const base: GradeTarget = {
    questionId, pointId: livePoint(ctx, course.id, view, it.pointId), stem: it.data.stem, ...(it.data.options?.length ? { options: it.data.options } : {}),
    response: it.data.response, max: it.score, mock: { mockId, ord },
  }
  if (!key) return base
  if (key.gradeBy === 'rubric' && key.rubric?.length) {
    return { ...base, rubric: { items: mock.scaleRubric(key.rubric, it.score), finalIndex: -1, reference: key.reference ?? '', from: key.keyFrom === 'program' ? 'program' : 'ai' } }
  }
  if (key.gradeBy === 'program' && key.spec) return { ...base, spec: key.spec, reference: key.reference ?? '' }
  return { ...base, reference: key.reference ?? '' }
}
