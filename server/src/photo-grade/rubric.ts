/**
 * 评分要点：现成的直接用（程序列的、模拟冲刺配的、AI 出题时带的）；没有的让模型配一份（步骤 photo_rubric），
 * 存进 qgen_keys（和模拟冲刺给往年原题配的答案同一张表、同一个格式），同一道题只配一次，模拟冲刺以后也直接用。
 * 有「看答案和思路」存下的解答或题目自带的答案时，按它拆要点（关思考，便宜）；都没有时让模型自己做一遍（思考 low）。
 */
import { extract, llm } from '@exam/core'
import {
  PHOTO_RUBRIC_STEP, PHOTO_RUBRIC_SYSTEM, type PhotoRubric, type RubricOutput, buildRubricUser, makeRubricValidator,
} from '@exam/core/photo-grade/index.ts'
import type { AppContext } from '../context.ts'
import type { Course } from '../repo.ts'
import { jsonLlm, withModel } from '../lessons/common.ts'
import { upsertKey } from '../qgen/store.ts'
import type { GenKey } from '../qgen/validate.ts'
import type { GradeTarget } from './target.ts'

const flights = new WeakMap<AppContext, Map<string, Promise<{ rubric: PhotoRubric; costYuan: number }>>>()
const flightsOf = (ctx: AppContext) => {
  let m = flights.get(ctx)
  if (!m) flights.set(ctx, (m = new Map()))
  return m
}

/** 这道题要不要先配要点（报价用） */
export const needsRubric = (t: GradeTarget) => !t.rubric

/** 拿到要点：现成的直接返回（0 元）；没有就配一份并存下（同一道题同时只配一次） */
export function ensureRubric(ctx: AppContext, course: Course, t: GradeTarget): Promise<{ rubric: PhotoRubric; costYuan: number }> {
  if (t.rubric) return Promise.resolve({ rubric: t.rubric, costYuan: 0 })
  const key = `${course.id}|${t.questionId}`
  const map = flightsOf(ctx)
  const running = map.get(key)
  if (running) return running
  const p = (async () => {
    const client = jsonLlm(ctx, course.id)
    const reference = t.reference?.trim() || undefined
    const request: llm.ChatJsonRequest<RubricOutput> = {
      step: PHOTO_RUBRIC_STEP,
      promptVersion: extract.PROMPT_VERSIONS.photo_rubric,
      system: PHOTO_RUBRIC_SYSTEM,
      user: buildRubricUser({ courseName: course.name, response: t.response, score: t.max, stem: t.stem, ...(t.options ? { options: t.options } : {}), ...(reference ? { reference } : {}) }),
      validate: makeRubricValidator(t.max),
      temperature: 0.1,
      maxTokens: 6000,
      thinking: reference ? 'disabled' : 'low',
    }
    const r = await withModel(() => client.chatJson(request), ctx)
    const out = r.data
    const finalIndex = out.rubric.length - 1
    // 模拟卷里的题有自己的判法，不往 qgen_keys 写（它的答案早就配好了）
    if (!t.mock) {
      const stored: GenKey & { finalIndex: number } = { v: 1, questionId: t.questionId, answer: out.answer, reference: out.reference, rubric: out.rubric, finalIndex }
      upsertKey(ctx.db, course.id, stored, { model: r.usage.model, promptVersion: extract.PROMPT_VERSIONS.photo_rubric, costYuan: r.costYuan, at: ctx.now().toISOString() })
    }
    const rubric: PhotoRubric = { items: out.rubric, finalIndex, reference: `${out.reference}\n\n答案：${out.answer}`, from: 'ai' }
    return { rubric, costYuan: r.costYuan }
  })().finally(() => map.delete(key))
  map.set(key, p)
  return p
}
