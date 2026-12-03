/**
 * 课程、资料、试卷、题目。
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { extract, ingest, llm, type SourceRole } from '@exam/core'
import { z } from 'zod'
import { type AppContext, courseOr404, formBody, formFiles, formString, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { type QuotePrice, analyzeQuote, effectiveView, examAtOf, examInfo, questionRefs, syncMastery, usableSource } from '../analysis.ts'
import { tx } from '../db.ts'
import { currentModelSettings } from '../model-key.ts'
import { trackLlm } from '../llm.ts'
import { deleteCourseSheets } from '../sheets/store.ts'
import { deleteCourseSolutions } from '../solutions.ts'
import {
  type Course, type SourceInfo, analysisBasis, courseCounts, deleteCourse, deleteSource, getPages, getSource, insertCourse, listCourses,
  listSources, loadPapers, setSourceRole, setSourceTypePending, sourceTypePending, updateCourse, writeSourceHeader,
} from '../repo.ts'
import { CourseCreate, CoursePatch, parseOr400 } from '../schemas.ts'
import { ingestUpload, removeFileIfUnused, safeFileName } from '../uploads.ts'
import { currentLessonOf } from '../lessons/syllabus.ts'
import { originalVisionFiles, refreshPdfFormulaPages, refreshVisionHeader } from '../vision-store.ts'
import { makeupOf } from '../afterexam/service.ts'

const sourcePatch = z.union([z.object({ role: extract.sourceRoleSchema }), z.object({ auto: z.literal(true) })])

export function courseView(ctx: AppContext, c: Course) {
  const papers = loadPapers(ctx.db, c.id)
  const active = ctx.jobs.activeJobFor(c.id)
  const basis = analysisBasis(ctx.db, c.id)
  const materials = basis === 'materials' ? listSources(ctx.db, c.id).filter(usableSource) : []
  return {
    ...c,
    basis,
    materialsSparse: materials.length > 0 && materials.every((s) => !s.role || s.role === 'notes'),
    /** 排程实际用的考试时间（没填时按建课后两周） */
    examAtEffective: examAtOf(c),
    examInfo: examInfo(papers),
    counts: courseCounts(ctx.db, c.id),
    activeJobId: active?.id ?? null,
    /** 首页「继续上课：第 n 课」：进行中的第一节，否则第一节没上的；没有课程表或全上完了为 null（同 GET /syllabus 的 current） */
    currentLesson: currentLessonOf(ctx.db, c.id),
    /** 转了补考（M2-H）：侧栏、计划页、首页考试卡写「补考」，known 为 false 时写「补考日期还不知道」；没转为 null */
    makeup: makeupOf(ctx, c),
  }
}

function changeSourceType(ctx: AppContext, source: SourceInfo, role: SourceRole, pending = false): void {
  const { db } = ctx
  tx(db, () => {
    setSourceTypePending(db, source.courseId, source.id, pending)
    if (role === source.role) return
    setSourceRole(db, source.courseId, source.id, role)
    const pages = role === 'past_paper' ? getPages(db, source.courseId, source.id) : []
    writeSourceHeader(db, source.courseId, source.id, ingest.readExamHeader(pages.map((p) => p.text).join('\n')))
    if (role === 'past_paper' && source.visionRecognized) refreshVisionHeader(db, source.courseId, source.id)
  })
}

async function autoTypeSource(ctx: AppContext, source: SourceInfo): Promise<SourceInfo> {
  const { db } = ctx
  const pages = getPages(db, source.courseId, source.id)
  const typeByRules = extract.sourceRoleFromName(source.fileName, source.kind) ?? extract.sourceRoleFromContent({ ...source, pages })
  if (typeByRules) {
    changeSourceType(ctx, source, typeByRules)
  } else if (!pages[0]?.text.trim() || pages[0].garbled) {
    changeSourceType(ctx, source, 'notes', source.visionPages > 0)
  } else {
    setSourceTypePending(db, source.courseId, source.id, true)
    const client = ctx.llm()
    const settings = currentModelSettings(ctx)
    const cheapModel = settings && llm.PROVIDERS[settings.provider].model
    const role = await extract.classifySource({ ...source, pages },
      client ? trackLlm(client, db, { courseId: source.courseId, now: ctx.now }) : null, cheapModel || undefined)
    const current = getSource(db, source.courseId, source.id)
    if (current && sourceTypePending(db, source.courseId, source.id)) changeSourceType(ctx, current, role)
  }
  const result = getSource(db, source.courseId, source.id)
  if (!result) throw new ApiError(404, '资料已经删除')
  return result
}

export function courseRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const { db } = ctx

  r.get('/courses', (c) => c.json({ courses: listCourses(db).map((co) => courseView(ctx, co)) }))

  r.post('/courses', async (c) => {
    const b = parseOr400(CourseCreate, await jsonBody(c))
    const at = ctx.now().toISOString()
    const course: Course = {
      id: randomUUID(),
      name: b.name,
      examAt: b.examAt ?? null,
      base: b.base,
      passOnly: b.passOnly ?? false,
      weight: b.weight ?? 1,
      origin: 'local',
      createdAt: at,
      updatedAt: at,
    }
    insertCourse(db, course)
    return c.json({ course: courseView(ctx, course) }, 201)
  })

  r.get('/courses/:id', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const latest = ctx.jobs.list(co.id, 1)[0] ?? null
    return c.json({ course: courseView(ctx, co), latestJob: latest })
  })

  r.patch('/courses/:id', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(CoursePatch, await jsonBody(c))
    const patch: Parameters<typeof updateCourse>[2] = {}
    if (b.name !== undefined) patch.name = b.name
    if (b.examAt !== undefined) patch.examAt = b.examAt
    if (b.base !== undefined) patch.base = b.base
    if (b.passOnly !== undefined) patch.passOnly = b.passOnly
    if (b.weight !== undefined) patch.weight = b.weight
    const at = ctx.now().toISOString()
    updateCourse(db, co.id, patch, at)
    if (patch.examAt !== undefined || patch.base !== undefined) syncMastery(db, co.id, at)
    return c.json({ course: courseView(ctx, courseOr404(ctx, co.id)) })
  })

  /**
   * 「开始分析」前的报价：这次要读几份卷、大约多少钱、多久（不调模型）。
   * 按当前设置的服务商和型号取价（按输入分档）；还没接上模型时按 DeepSeek 默认型号估。
   */
  r.get('/courses/:id/analyze/quote', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const m = currentModelSettings(ctx)
    const price: QuotePrice = m
      ? (input) => llm.modelPrice(m.provider, m.model, input)
      : llm.DEFAULT_PRICES[ctx.llmInfo.model] ?? llm.DEFAULT_PRICES[llm.PROVIDERS.deepseek.model]
    return c.json(analyzeQuote(db, co.id, price))
  })

  r.delete('/courses/:id', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    if (ctx.jobs.activeJobFor(co.id)) throw new ApiError(409, '这门课有分析任务在跑，等它结束或取消后再删')
    const shas = new Set([...listSources(db, co.id).map((s) => s.id), ...originalVisionFiles(db, co.id)])
    // 课程和它存在 meta 表里的 AI 解答、自测单、一页纸一起删（都是按真题和资料写的，不能留下）；
    // 模拟卷、AI 出的题、考后回忆在各自的表里，随课程级联删除
    tx(db, () => {
      deleteCourse(db, co.id)
      deleteCourseSolutions(ctx, co.id)
      deleteCourseSheets(db, co.id)
    })
    for (const sha of shas) removeFileIfUnused(db, ctx.config.dataDir, sha)
    return c.json({ ok: true })
  })

  /* ------------------------------ 资料 ------------------------------ */

  r.post('/courses/:id/sources', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const form = await formBody(c)
    const roleRaw = formString(form, 'role')
    const role: SourceRole | undefined = roleRaw ? parseOr400(extract.sourceRoleSchema, roleRaw, '资料类型') : undefined
    if (ctx.jobs.activeJobFor(co.id)) throw new ApiError(409, '等分析结束后再添加资料')
    const files = formFiles(form)
    if (files.length === 0) throw new ApiError(400, '没有收到文件（表单字段名用 file）')
    if (files.length > ctx.config.limits.filesPerUpload) throw new ApiError(400, `一次最多上传 ${ctx.config.limits.filesPerUpload} 个文件`)
    const sources = []
    const errors: { fileName: string; error: string }[] = []
    for (const f of files) {
      const buf = new Uint8Array(await f.arrayBuffer())
      if (buf.byteLength === 0) {
        errors.push({ fileName: safeFileName(f.name), error: '空文件' })
        continue
      }
      const result = await ingestUpload(
          { db, dataDir: ctx.config.dataDir, convertLegacy: ctx.config.convertLegacy, now: ctx.now },
          co.id,
          f.name,
          buf,
          role ?? extract.sourceRoleFromName(f.name),
      )
      if (result.duplicate && result.kind === 'pdf') {
        sources.push({ ...await refreshPdfFormulaPages(ctx, result, buf), duplicate: true })
      } else {
        sources.push(role || result.duplicate ? result : { ...await autoTypeSource(ctx, result), duplicate: false })
      }
    }
    if (sources.length === 0) throw new ApiError(400, `没有可用的文件：${errors.map((e) => `${e.fileName}（${e.error}）`).join('、')}`)
    return c.json({ sources, errors }, 201)
  })

  r.get('/courses/:id/sources', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json({ sources: listSources(db, co.id) })
  })

  r.get('/courses/:id/sources/:sid', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const s = getSource(db, co.id, c.req.param('sid'))
    if (!s) throw new ApiError(404, '资料不存在')
    return c.json({ source: s, pages: getPages(db, co.id, s.id) })
  })

  r.patch('/courses/:id/sources/:sid', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const s = getSource(db, co.id, c.req.param('sid'))
    if (!s) throw new ApiError(404, '资料不存在')
    const b = parseOr400(sourcePatch, await jsonBody(c), '资料类型')
    if (ctx.jobs.activeJobFor(co.id)) throw new ApiError(409, '等分析结束后再改资料类型')
    if ('auto' in b) return c.json({ source: await autoTypeSource(ctx, s) })
    changeSourceType(ctx, s, b.role)
    return c.json({ source: getSource(db, co.id, s.id) })
  })

  r.delete('/courses/:id/sources/:sid', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const s = getSource(db, co.id, c.req.param('sid'))
    if (!s) throw new ApiError(404, '资料不存在')
    if (ctx.jobs.activeJobFor(co.id)) throw new ApiError(409, '这门课有分析任务在跑，等它结束后再删资料')
    const shas = new Set([s.id, ...originalVisionFiles(db, co.id, s.id)])
    deleteSource(db, co.id, s.id)
    for (const sha of shas) removeFileIfUnused(db, ctx.config.dataDir, sha)
    syncMastery(db, co.id, ctx.now().toISOString())
    return c.json({ ok: true })
  })

  /* ------------------------------ 试卷与题目 ------------------------------ */

  r.get('/courses/:id/papers', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const papers = loadPapers(db, co.id).map(({ questions, ...p }) => ({
      ...p,
      questionCount: questions.length,
      sections: [...new Set(questions.map((q) => q.section))],
    }))
    return c.json({ papers })
  })

  r.get('/courses/:id/questions', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const paperId = c.req.query('paperId')
    const pointId = c.req.query('pointId')
    const view = effectiveView(db, co.id)
    const names = new Map(view.points.map((p) => [p.id, p.name]))
    const refs = questionRefs(view.papers)
    const out = []
    for (const p of view.papers) {
      if (paperId && p.id !== paperId) continue
      for (const q of p.questions) {
        const pid = view.assignment[q.id] ?? null
        if (pointId && pid !== pointId) continue
        out.push({
          ...q,
          year: p.year ?? null,
          code: p.code ?? null,
          ...(p.sourceRole ? { sourceRole: p.sourceRole } : {}),
          pointId: pid,
          pointName: pid ? (names.get(pid) ?? null) : null,
          /** 这道题在几套卷里出现过 */
          occurrences: refs.get(q.id)?.length ?? 1,
        })
      }
    }
    return c.json({ questions: out })
  })

  return r
}
