/**
 * 拍照作答判分（M2-L）：纸上做大题，拍 1–3 张照片，AI 看图按步骤给分。接口说明见 server/README.md「拍照作答判分」。
 *
 * 流程：
 * 1. 选好照片就存在本机（草稿），同时报价：识别照片（走缓存的不算）+ 没有要点的先配要点 + 判分，按当前模型单价
 * 2. 学生确认报价后判：先识别照片（复用现有识别 vision.recognizePage，转成 Markdown + $LaTeX$），再按要点判分
 *    （photo_grade）；有程序答案的题，程序再核对一次最终答案，和 AI 判的不一样时以程序为准
 * 3. 判完只记作答（grader llm，进错题本），不动掌握度；学生确认或改分后才按现有规则算（和模拟冲刺的 AI 判分一致）
 * 4. 识别错了可以改字再判（不再识别照片）；照片可以删（判分结果和文字留着）
 * 照片和识别出的字只存在本机（数据库和模型缓存），不进课程包、不进日志。
 */
import { createHmac, randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { extract, learner, llm, mock, vision } from '@exam/core'
import type { Attempt } from '@exam/core'
import {
  PHOTO_GRADE_STEP, PHOTO_GRADE_SYSTEM, type PhotoGradeOutput, type PhotoGradeResult, buildPhotoGradeUser, cleanStudentText, gradeTokens,
  joinTranscripts, makePhotoGradeValidator, rubricTokens, settlePhotoGrade, STUDENT_TEXT_MAX, tidyResult,
} from '@exam/core/photo-grade/index.ts'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { budgetErrorExtra } from '../budget.ts'
import { activeStates, effectiveView, examInfo, syncMastery } from '../analysis.ts'
import { tx } from '../db.ts'
import { currentModelSettings } from '../model-key.ts'
import { type Course, getState, listCourseAttempts, saveState, totalLlmCost } from '../repo.ts'
import { Locks, jsonLlm, recordAttemptOnly, withModel } from '../lessons/common.ts'
import { currentPrice } from '../qgen/service.ts'
import { mockPayload } from '../mock/exam.ts'
import { getMock, listItems, updateAttemptRow } from '../mock/store.ts'
import { setItemScore } from '../mock/grading.ts'
import { visionPageCost } from '../vision-price.ts'
import type { PreparedImage } from '../vision-store.ts'
import { applyMockGrade, checkAttach, checkGrade, markPaper, mockConfirmed } from './mock.ts'
import { ensureRubric, needsRubric } from './rubric.ts'
import {
  type PhotoRecord, type StoredImage, clearImages, deleteRecord, getRecord, insertRecord, listByMock, listByQuestion, listImages, mockRecord, pruneDrafts,
  saveRecord, updateAttemptInput,
} from './store.ts'
import { type GradeTarget, livePoint, resolveMockItem, resolveQuestion } from './target.ts'

/** 一次最多几张照片 */
export const MAX_PHOTOS = 3
/** 练习页没带用时时按 5 分钟记 */
const DEFAULT_SECONDS = 300
/** 选了照片没判的草稿（练习页、错题本）留多久 */
const DRAFT_TTL_MS = 24 * 3600 * 1000

const locks = new WeakMap<AppContext, Locks>()
const locksOf = (ctx: AppContext) => {
  let l = locks.get(ctx)
  if (!l) locks.set(ctx, (l = new Locks()))
  return l
}

/* ============================== 看图模型 ============================== */

/** 识别实际走的连接（同 vision-quote.ts：识别用的客户端默认关思考） */
function visionConnection(ctx: AppContext) {
  const m = currentModelSettings(ctx)
  if (!m) return null
  return {
    conn: { provider: m.provider, protocol: m.protocol, baseUrl: m.baseUrl, thinking: 'disabled' as const },
    visionModel: m.visionModel ?? llm.providerPreset(m.provider).visionModel ?? vision.VISION_MODEL,
    configured: !!m.visionModel,
  }
}

/** 当前模型看不了图：400 needVision（前端给「换个能看图的模型」） */
export function checkVision(ctx: AppContext): void {
  const m = currentModelSettings(ctx)
  if (m && !m.visionModel) {
    const suggested = llm.providerPreset(m.provider).visionModel
    throw new ApiError(400, suggested ? `当前模型不能看图，可以在设置里换成 ${suggested}` : '当前模型不能看图，到设置里换一个能看图的模型', { needVision: true })
  }
}

function visionKeys(ctx: AppContext, jpeg: Uint8Array): { keys: string[]; req: ReturnType<typeof vision.visionRequest> } {
  const vc = visionConnection(ctx)
  const req = vision.visionRequest(jpeg, 1)
  return { req, keys: vc ? [llm.jsonCacheKey(vc.conn, req, vc.visionModel)] : [vision.visionCacheKey(req)] }
}

const cacheOf = (ctx: AppContext) => new llm.FileCache(join(ctx.config.dataDir, 'cache', 'llm'))

/** 这张照片识别过（走缓存，不花钱） */
async function recognizedBefore(ctx: AppContext, jpeg: Uint8Array): Promise<boolean> {
  const { req, keys } = visionKeys(ctx, jpeg)
  const hit = await cacheOf(ctx).get(keys[0])
  if (!hit) return false
  try {
    req.validate(hit.raw)
    return true
  } catch {
    return false
  }
}

/* ============================== 报价 ============================== */

export interface PhotoQuote {
  /** 判分时带回来（照片和模型设置变了要重新报价） */
  quote: string
  /** 合计大约多少钱（元） */
  expectedYuan: number
  /** 识别照片（识别过的不算） */
  readYuan: number
  /** 这道题还没有评分要点：先配一份（同一道题只配一次） */
  rubricYuan: number
  gradeYuan: number
  photos: number
  cachedPhotos: number
  needRubric: boolean
  spentYuan: number
  budgetYuan: number
}

const round6 = (x: number) => Number(x.toFixed(6))

function signature(ctx: AppContext, course: Course, rec: PhotoRecord, images: StoredImage[]): string {
  const vc = visionConnection(ctx)
  const m = currentModelSettings(ctx)
  const V = extract.PROMPT_VERSIONS
  return createHmac('sha256', ctx.token)
    .update(JSON.stringify([
      'photo-grade', course.id, rec.id, images.map((i) => i.sha), V.vision_page, V.photo_grade, V.photo_rubric,
      ...(vc && m ? [[vc.conn.provider, vc.conn.baseUrl, vc.visionModel, m.model]] : []),
    ]))
    .digest('hex')
}

function textCost(ctx: AppContext, t: { input: number; output: number }): number {
  const price = currentPrice(ctx)
  return llm.costYuan({ promptTokens: t.input, completionTokens: t.output }, price(t.input))
}

export async function quoteOf(ctx: AppContext, course: Course, rec: PhotoRecord, target: GradeTarget, images: StoredImage[]): Promise<PhotoQuote> {
  const vc = visionConnection(ctx)
  let readYuan = 0
  let cachedPhotos = 0
  for (const im of images) {
    if (im.jpeg && await recognizedBefore(ctx, im.jpeg)) cachedPhotos++
    else readYuan += visionPageCost(im.width, im.height, 1, vc ? { provider: vc.conn.provider, visionModel: vc.visionModel } : undefined)
  }
  const needRubric = needsRubric(target)
  const rubricYuan = needRubric ? textCost(ctx, rubricTokens({ stem: target.stem, ...(target.reference ? { reference: target.reference } : {}) })) : 0
  const gradeYuan = textCost(ctx, gradeTokens({ stem: target.stem, reference: target.rubric?.reference ?? target.reference ?? '', rubric: target.rubric?.items ?? 4, photos: images.length }))
  return {
    quote: signature(ctx, course, rec, images),
    expectedYuan: round6(readYuan + rubricYuan + gradeYuan),
    readYuan: round6(readYuan),
    rubricYuan: round6(rubricYuan),
    gradeYuan: round6(gradeYuan),
    photos: images.length,
    cachedPhotos,
    needRubric,
    spentYuan: totalLlmCost(ctx.db),
    budgetYuan: ctx.llmInfo.budgetYuan,
  }
}

/* ============================== 给浏览器的样子 ============================== */

export interface PhotoGradeView {
  id: string
  questionId: string
  pointId: string | null
  mock: { mockId: string; ord: number } | null
  /** draft 选好照片还没判 / graded AI 判了、等学生确认 / confirmed 学生确认过分 */
  status: 'draft' | 'graded' | 'confirmed'
  /** 还在的照片（删了就是空的） */
  photos: { n: number; width: number; height: number }[]
  photosDeleted: boolean
  max: number
  /** 草稿才有（模拟卷要交了卷才报价） */
  quote: PhotoQuote | null
  /** 照片转出来的文字 */
  recognized: string | null
  /** 判分用的文字（学生改过就是改过的） */
  transcript: string | null
  edited: boolean
  result: PhotoGradeResult | null
  /** 学生确认的分 */
  score: number | null
  /** 改完字再判一次大约多少钱 */
  regradeYuan: number | null
  costYuan: number
  createdAt: string
  gradedAt: string | null
  confirmedAt: string | null
}

async function targetOf(ctx: AppContext, course: Course, rec: PhotoRecord, prepare = false): Promise<GradeTarget> {
  return rec.mockId !== null && rec.mockOrd !== null
    ? resolveMockItem(ctx, course, rec.mockId, rec.mockOrd, { prepare })
    : resolveQuestion(ctx, course, rec.questionId, rec.pointId)
}

export async function viewOf(ctx: AppContext, course: Course, rec: PhotoRecord): Promise<PhotoGradeView> {
  const images = listImages(ctx.db, rec.id)
  const kept = images.filter((i) => i.jpeg)
  let status = rec.status
  let score = rec.score
  if (rec.mockId !== null && rec.mockOrd !== null && status === 'graded' && mockConfirmed(ctx, rec.mockId, rec.mockOrd)) {
    status = 'confirmed'
    const it = listItems(ctx.db, rec.mockId).find((x) => x.ord === rec.mockOrd)
    score = it?.grade?.score ?? score
  }
  let quote: PhotoQuote | null = null
  let max = rec.result?.max ?? 0
  let regradeYuan: number | null = null
  const submitted = rec.mockId === null || getMock(ctx.db, rec.mockId)?.status === 'submitted'
  if ((status === 'draft' && submitted) || status === 'graded' || !max) {
    try {
      const target = await targetOf(ctx, course, rec)
      max = target.max
      if (status === 'draft' && submitted && kept.length === images.length && kept.length > 0) quote = await quoteOf(ctx, course, rec, target, images)
      if (status === 'graded' && rec.transcript) {
        regradeYuan = round6(textCost(ctx, gradeTokens({ stem: target.stem, reference: target.rubric?.reference ?? target.reference ?? '', rubric: rec.result?.points.length ?? 4, photos: 0, transcript: rec.transcript })))
      }
    } catch {
      /* 题目被删了等：不报价，照旧给看结果 */
    }
  }
  return {
    id: rec.id,
    questionId: rec.questionId,
    pointId: rec.pointId,
    mock: rec.mockId !== null && rec.mockOrd !== null ? { mockId: rec.mockId, ord: rec.mockOrd } : null,
    status,
    photos: kept.map((i) => ({ n: i.ord, width: i.width, height: i.height })),
    photosDeleted: images.length > 0 && kept.length < images.length,
    max,
    quote,
    recognized: rec.recognized,
    transcript: rec.transcript,
    edited: rec.transcript !== null && rec.recognized !== null && rec.transcript !== rec.recognized,
    result: rec.result ? tidyResult(rec.result) : null,
    score,
    regradeYuan,
    costYuan: Math.round(rec.costYuan * 10000) / 10000,
    createdAt: rec.createdAt,
    gradedAt: rec.gradedAt,
    confirmedAt: rec.confirmedAt,
  }
}

export function recordOr404(ctx: AppContext, course: Course, id: string): PhotoRecord {
  const rec = getRecord(ctx.db, course.id, id)
  if (!rec) throw new ApiError(404, '这次拍照判分不存在，刷新一下')
  return rec
}

export function listRecords(ctx: AppContext, course: Course, q: { questionId?: string; mockId?: string; ord?: number }): PhotoRecord[] {
  if (q.mockId) {
    const m = getMock(ctx.db, q.mockId)
    if (!m || m.courseId !== course.id) throw new ApiError(404, '这套卷不存在')
    return listByMock(ctx.db, q.mockId).filter((r) => q.ord === undefined || r.mockOrd === q.ord)
  }
  if (q.questionId) return listByQuestion(ctx.db, course.id, q.questionId).slice(0, 5)
  throw new ApiError(400, '要带 questionId 或 mockId')
}

/* ============================== 选好照片 ============================== */

export interface CreateInput {
  questionId?: string
  pointId?: string
  mockId?: string
  ord?: number
  seconds?: number
  images: PreparedImage[]
}

/** 选好照片：存在本机（草稿），返回报价。模拟卷里同一道题再选一次就换掉原来的照片 */
export function createDraft(ctx: AppContext, course: Course, input: CreateInput): PhotoRecord {
  if (input.images.length < 1 || input.images.length > MAX_PHOTOS) throw new ApiError(400, `一次选 1 到 ${MAX_PHOTOS} 张照片`)
  checkVision(ctx)
  const now = ctx.now()
  pruneDrafts(ctx.db, new Date(now.getTime() - DRAFT_TTL_MS).toISOString())
  const at = now.toISOString()
  const base = {
    id: randomUUID(), courseId: course.id, status: 'draft' as const, recognized: null, transcript: null, result: null, score: null, attemptId: null,
    costYuan: 0, createdAt: at, gradedAt: null, confirmedAt: null, updatedAt: at,
  }
  if (input.mockId !== undefined) {
    if (input.ord === undefined) throw new ApiError(400, '要带上第几题')
    const { m, it } = checkAttach(ctx, course, input.mockId, input.ord)
    if (!it.questionId) throw new ApiError(409, '这道题还没出好')
    const old = mockRecord(ctx.db, m.id, it.ord)
    const rec: PhotoRecord = { ...base, questionId: it.questionId, pointId: it.pointId, mockId: m.id, mockOrd: it.ord, seconds: null }
    tx(ctx.db, () => {
      if (old) deleteRecord(ctx.db, old.id)
      insertRecord(ctx.db, rec, input.images)
      markPaper(ctx, m, it)
    })
    return rec
  }
  if (!input.questionId) throw new ApiError(400, '要带上是哪道题')
  const target = resolveQuestion(ctx, course, input.questionId, input.pointId)
  const seconds = input.seconds !== undefined && Number.isFinite(input.seconds) ? Math.max(1, Math.min(24 * 3600, Math.round(input.seconds))) : null
  const rec: PhotoRecord = { ...base, questionId: target.questionId, pointId: target.pointId, mockId: null, mockOrd: null, seconds }
  insertRecord(ctx.db, rec, input.images)
  return rec
}

/** 不判了：草稿整个删掉（照片一起删）；判过的只能删照片 */
export function discardDraft(ctx: AppContext, rec: PhotoRecord): void {
  if (rec.status !== 'draft') throw new ApiError(409, '已经判过了，只能删照片')
  deleteRecord(ctx.db, rec.id)
}

/** 删掉照片（判分结果和识别出的字留着）；识别结果的本机缓存也删掉 */
export function deletePhotos(ctx: AppContext, rec: PhotoRecord): void {
  for (const im of listImages(ctx.db, rec.id)) {
    if (!im.jpeg) continue
    const cache = cacheOf(ctx)
    for (const k of visionKeys(ctx, im.jpeg).keys) rmSync(cache.pathFor(k), { force: true })
  }
  clearImages(ctx.db, rec.id)
}

/* ============================== 判分 ============================== */

interface Graded {
  result: PhotoGradeResult
  costYuan: number
}

/** 按要点判一份文字（没有要点的先配） */
async function gradeText(ctx: AppContext, course: Course, t: GradeTarget, text: string): Promise<Graded> {
  const { rubric, costYuan: rubricCost } = await ensureRubric(ctx, course, t)
  const student = cleanStudentText(text)
  const client = jsonLlm(ctx, course.id)
  const request: llm.ChatJsonRequest<PhotoGradeOutput> = {
    step: PHOTO_GRADE_STEP,
    promptVersion: extract.PROMPT_VERSIONS.photo_grade,
    system: PHOTO_GRADE_SYSTEM,
    user: buildPhotoGradeUser({ courseName: course.name, response: t.response, score: t.max, stem: t.stem, reference: rubric.reference, rubric: rubric.items, finalIndex: rubric.finalIndex, student }),
    validate: makePhotoGradeValidator(rubric.items.length),
    temperature: 0,
    maxTokens: 3000,
    thinking: 'disabled',
  }
  const r = await withModel(() => client.chatJson(request), ctx)
  const result = settlePhotoGrade({ rubric, output: r.data, student, max: t.max, ...(t.spec ? { spec: t.spec } : {}) })
  return { result, costYuan: rubricCost + r.costYuan }
}

/** 练习页、错题本：记作答（grader llm，只记不动掌握度，进错题本）；以前记过的改对错和「我的答案」 */
function recordPractice(ctx: AppContext, course: Course, rec: PhotoRecord, target: GradeTarget, result: PhotoGradeResult, transcript: string): string | null {
  const input = transcript.slice(0, 2000) || null
  const all = listCourseAttempts(ctx.db, course.id)
  const old = rec.attemptId ? all.find((a) => a.id === rec.attemptId) : undefined
  if (old) {
    const { input: _input, ...attempt } = old
    tx(ctx.db, () => {
      updateAttemptRow(ctx.db, course.id, { ...attempt, correct: result.correct } as Attempt & Record<string, unknown>)
      updateAttemptInput(ctx.db, course.id, old.id, input)
    })
    return old.id
  }
  if (!target.pointId) return null
  const a: Attempt = {
    id: randomUUID(), pointId: target.pointId, questionId: target.questionId, at: ctx.now().toISOString(), correct: result.correct, confidence: 'maybe',
    confidenceDefault: true, hints: 0, seconds: rec.seconds ?? DEFAULT_SECONDS, novel: !all.some((x) => x.questionId === target.questionId), grader: 'llm',
  }
  recordAttemptOnly(ctx, course.id, a, input)
  return a.id
}

function apply(ctx: AppContext, course: Course, rec: PhotoRecord, target: GradeTarget, g: Graded, transcript: string): void {
  if (target.mock) applyMockGrade(ctx, course, target.mock.mockId, target.mock.ord, target.pointId, g.result, transcript)
  else rec.attemptId = recordPractice(ctx, course, rec, target, g.result, transcript)
}

/**
 * 按报价判：识别照片 → 配要点（没有的）→ 按要点判 → 程序核对最终答案 → 记作答（不动掌握度）。
 * 识别出的字先存下（判分那一步失败了，下次重试照片走缓存、不再花识别的钱）。
 */
export async function gradeRecord(ctx: AppContext, course: Course, id: string, quote: string): Promise<PhotoRecord> {
  const release = locksOf(ctx).acquire(id, '正在判这道题，等一下')
  try {
    const rec = recordOr404(ctx, course, id)
    if (rec.status !== 'draft') throw new ApiError(409, '这道题已经判过了')
    const images = listImages(ctx.db, rec.id)
    if (!images.length || images.some((i) => !i.jpeg)) throw new ApiError(409, '照片已经删了，重新选一下')
    if (rec.mockId !== null && rec.mockOrd !== null) checkGrade(ctx, course, rec.mockId, rec.mockOrd)
    const q = await quoteOf(ctx, course, rec, await targetOf(ctx, course, rec), images)
    if (quote !== q.quote) throw new ApiError(409, '照片或模型设置变了，请重新报价')
    checkVision(ctx)
    jsonLlm(ctx, course.id)
    if (q.expectedYuan > 0 && q.spentYuan + q.expectedYuan > q.budgetYuan + 1e-9) {
      throw new ApiError(402, llm.budgetMessage(q.spentYuan, q.budgetYuan), budgetErrorExtra(ctx, { ...q, neededYuan: q.expectedYuan }))
    }
    const target = await targetOf(ctx, course, rec, true)

    const client = jsonLlm(ctx, course.id)
    const texts: string[] = []
    let cost = 0
    for (const im of images) {
      const r = await withModel(() => vision.recognizePage(client, im.jpeg!, 1), ctx)
      texts.push(r.data.text)
      cost += r.costYuan
    }
    const recognized = joinTranscripts(texts)
    rec.recognized = recognized
    rec.transcript = recognized
    rec.costYuan += cost
    rec.updatedAt = ctx.now().toISOString()
    saveRecord(ctx.db, rec)
    if (!recognized.trim()) throw new ApiError(400, '照片里没认出字，换一张清楚点的再试')

    const g = await gradeText(ctx, course, target, recognized)
    apply(ctx, course, rec, target, g, recognized)
    const at = ctx.now().toISOString()
    Object.assign(rec, { status: 'graded', result: g.result, costYuan: rec.costYuan + g.costYuan, gradedAt: at, updatedAt: at })
    saveRecord(ctx.db, rec)
    return rec
  } finally {
    release()
  }
}

/** 识别错了改完字再判（不再识别照片；要点照旧）。学生确认过分的不能再判 */
export async function regradeRecord(ctx: AppContext, course: Course, id: string, text: string): Promise<PhotoRecord> {
  const release = locksOf(ctx).acquire(id, '正在判这道题，等一下')
  try {
    const rec = recordOr404(ctx, course, id)
    if (rec.status === 'draft') throw new ApiError(409, '还没判过，先按报价判一次')
    if (rec.status === 'confirmed') throw new ApiError(409, '分数已经确认过了')
    if (rec.mockId !== null && rec.mockOrd !== null) checkGrade(ctx, course, rec.mockId, rec.mockOrd, true)
    const t = text.replace(/\r\n?/g, '\n').trim()
    if (!t) throw new ApiError(400, '解答不能是空的')
    if (t.length > STUDENT_TEXT_MAX) throw new ApiError(400, `解答最多 ${STUDENT_TEXT_MAX} 字`)
    const target = await targetOf(ctx, course, rec, true)
    const g = await gradeText(ctx, course, target, t)
    apply(ctx, course, rec, target, g, t)
    const at = ctx.now().toISOString()
    Object.assign(rec, { transcript: t, result: g.result, costYuan: rec.costYuan + g.costYuan, gradedAt: at, updatedAt: at })
    saveRecord(ctx.db, rec)
    return rec
  } finally {
    release()
  }
}

/* ============================== 学生确认、改分 ============================== */

export interface ConfirmResult {
  rec: PhotoRecord
  /** 练习页、错题本第一次确认：和 POST /attempts 一样的结果（作答、掌握度、跟进、预计分） */
  attempt?: { attempt: Attempt & { input?: string }; state: learner.LearnerState; followUps: ReturnType<typeof learner.onAttempt>['followUps']; forecast: ReturnType<typeof learner.forecast> }
  /** 模拟卷：确认后的整套卷 */
  mock?: ReturnType<typeof mockPayload>
}

/**
 * 学生确认 AI 的分或改分：分夹在 0 到满分、按半分取整；得分到满分的 8 成算做对。
 * 第一次确认时按这次作答更新掌握度（作答早就记了，这里改对错、补上掌握度）；以后再改只改分和作答的对错。
 * 模拟卷里的题走模拟冲刺自己的打分（setItemScore），规则相同。
 */
export function confirmRecord(ctx: AppContext, course: Course, id: string, score: number): ConfirmResult {
  const release = locksOf(ctx).acquire(id, '正在判这道题，等一下')
  try {
    const rec = recordOr404(ctx, course, id)
    if (rec.status === 'draft' || !rec.result) throw new ApiError(409, '还没判过')
    const max = rec.result.max
    if (!Number.isFinite(score) || score < 0 || score > max) throw new ApiError(400, `分数要在 0 到 ${max} 之间`)
    const s = Math.round(score * 2) / 2
    const at = ctx.now().toISOString()
    if (rec.mockId !== null && rec.mockOrd !== null) {
      const m = getMock(ctx.db, rec.mockId)
      if (!m) throw new ApiError(404, '这套卷不存在')
      const next = setItemScore(ctx, course, m, rec.mockOrd, s)
      Object.assign(rec, { status: 'confirmed', score: s, confirmedAt: rec.confirmedAt ?? at, updatedAt: at })
      saveRecord(ctx.db, rec)
      return { rec, mock: mockPayload(ctx, course, next) }
    }
    const correct = mock.isCorrect(s, max)
    const row = rec.attemptId ? listCourseAttempts(ctx.db, course.id).find((a) => a.id === rec.attemptId) : undefined
    const first = rec.status === 'graded'
    Object.assign(rec, { status: 'confirmed', score: s, confirmedAt: rec.confirmedAt ?? at, updatedAt: at })
    if (!row) {
      saveRecord(ctx.db, rec)
      return { rec }
    }
    const { input, ...attempt } = row
    const a: Attempt = { ...attempt, correct }
    if (!first) {
      tx(ctx.db, () => {
        updateAttemptRow(ctx.db, course.id, a as Attempt & Record<string, unknown>)
        saveRecord(ctx.db, rec)
      })
      return { rec }
    }
    const view = effectiveView(ctx.db, course.id)
    const pid = livePoint(ctx, course.id, view, a.pointId)
    let res: ReturnType<typeof learner.onAttempt> | null = null
    tx(ctx.db, () => {
      updateAttemptRow(ctx.db, course.id, a as Attempt & Record<string, unknown>)
      saveRecord(ctx.db, rec)
      if (!pid) return
      let st = getState(ctx.db, course.id, pid)
      if (!st) {
        syncMastery(ctx.db, course.id, at, view)
        st = getState(ctx.db, course.id, pid)
      }
      if (!st) return
      res = learner.onAttempt(st, { ...a, pointId: pid }, ctx.now())
      saveState(ctx.db, res.state, at)
    })
    if (!res) return { rec }
    const done = res as ReturnType<typeof learner.onAttempt>
    return {
      rec,
      attempt: {
        attempt: input !== undefined ? { ...a, input } : a,
        state: done.state,
        followUps: done.followUps,
        forecast: learner.forecast(course.id, activeStates(ctx.db, course.id, view), { totalScore: examInfo(view.papers).totalScore }),
      },
    }
  } finally {
    release()
  }
}

/** 测试、路由用：模拟卷的给浏览器的样子 */
export function mockView(ctx: AppContext, course: Course, mockId: string) {
  const m = getMock(ctx.db, mockId)
  return m ? mockPayload(ctx, course, m) : undefined
}
