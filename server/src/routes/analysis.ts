/**
 * 分析任务（启动、查询、SSE 进度、续跑、取消）、考点列表、学生修正。
 */
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { extract } from '@exam/core'
import type { Override } from '@exam/core'
import { type AppContext, courseOr404, jsonBody } from '../context.ts'
import { ApiError } from '../errors.ts'
import { type EffectiveView, coverage, effectiveView, examInfo, questionRefs, sortPoints, syncMastery } from '../analysis.ts'
import { type JobEvent, TERMINAL } from '../jobs.ts'
import { addOverride, deleteOverride, listOverrides } from '../repo.ts'
import { AnalyzeBody, OverrideBody, parseOr400 } from '../schemas.ts'
import { tx } from '../db.ts'
import { mergedInto } from '../practice.ts'

/**
 * 修正指向的考点 / 题目必须存在（按批内顺序，前一条修正之后的状态）。
 * 报错不带内部 id：页面常见的情况是考点刚在别处被合并，告诉学生合并到哪了。
 * priorOps：已生效的修正 + 本批里排在前面的修正，用来查被合并掉的考点去了哪。
 */
function checkOverride(view: EffectiveView, op: Override, qids: Set<string>, priorOps: Override[]): void {
  const live = new Set(view.points.map((p) => p.id))
  const need = (id: string) => {
    if (live.has(id)) return
    const into = mergedInto(priorOps, id, live)
    const name = into ? view.points.find((p) => p.id === into)?.name : undefined
    throw new ApiError(400, name ? `这个考点已经合并到「${name}」，刷新后再改` : '这个考点已经不存在（可能刚被合并），刷新后再改')
  }
  switch (op.op) {
    case 'rename':
    case 'set_tier':
    case 'exclude':
      need(op.pointId)
      break
    case 'merge':
      need(op.into)
      for (const f of op.from) {
        if (f === op.into) throw new ApiError(400, '不能把考点合并进它自己')
        need(f)
      }
      break
    case 'move_question':
      if (!qids.has(op.questionId)) throw new ApiError(400, '这道题已经不在试卷里了（资料可能被删掉），刷新后再改')
      need(op.toPointId)
      break
  }
}

export function pointsPayload(ctx: AppContext, courseId: string) {
  const view = effectiveView(ctx.db, courseId)
  const refs = questionRefs(view.papers)
  const points = sortPoints(view.points).map((p) => ({
    ...p,
    /** 出处题目（同一道题出现在几套卷里就有几条） */
    questions: p.questionIds.flatMap((id) => refs.get(id) ?? []),
  }))
  const assigned = new Set(Object.keys(view.assignment))
  const unassigned = [...refs.keys()].filter((id) => !assigned.has(id)).length
  return {
    papersTotal: view.papers.length,
    questionsTotal: refs.size,
    unassignedQuestions: unassigned,
    coverage: coverage(view.points),
    examInfo: examInfo(view.papers),
    overrides: listOverrides(ctx.db, courseId).length,
    points,
  }
}

export function analysisRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const { db, jobs } = ctx

  /* ------------------------------ 任务 ------------------------------ */

  r.post('/courses/:id/analyze', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(AnalyzeBody, await jsonBody(c))
    const job = jobs.createAnalyzeJob(co.id, b)
    return c.json({ job }, 202)
  })

  r.get('/courses/:id/jobs', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json({ jobs: jobs.list(co.id) })
  })

  r.get('/jobs/:jobId', (c) => {
    const job = jobs.get(c.req.param('jobId'))
    if (!job) throw new ApiError(404, '任务不存在')
    return c.json({ job })
  })

  r.post('/jobs/:jobId/resume', (c) => c.json({ job: jobs.resume(c.req.param('jobId')) }, 202))

  r.post('/jobs/:jobId/cancel', (c) => c.json({ job: jobs.cancel(c.req.param('jobId')) }))

  /**
   * SSE 进度：先发一条 snapshot（任务当前全貌），之后推 step / log / job 事件，任务结束（done/failed/canceled）后关闭。
   */
  r.get('/jobs/:jobId/events', (c) => {
    const id = c.req.param('jobId')
    if (!jobs.get(id)) throw new ApiError(404, '任务不存在')
    return streamSSE(
      c,
      async (stream) => {
        const queue: JobEvent[] = []
        let wake: (() => void) | null = null
        let closed = false
        const off = jobs.subscribe(id, (e) => {
          queue.push(e)
          wake?.()
        })
        stream.onAbort(() => {
          closed = true
          wake?.()
        })
        try {
          const snap = jobs.get(id)!
          await stream.writeSSE({ event: 'snapshot', data: JSON.stringify(snap) })
          if (TERMINAL.includes(snap.status)) return
          while (!closed) {
            while (queue.length > 0) {
              const e = queue.shift()!
              await stream.writeSSE({ event: e.type, data: JSON.stringify(e) })
              if (e.type === 'job' && TERMINAL.includes(e.status)) return
            }
            await new Promise<void>((resolve) => {
              wake = resolve
            })
            wake = null
          }
        } finally {
          off()
        }
      },
      async () => {
        /* 客户端断开等，不用处理 */
      },
    )
  })

  /* ------------------------------ 考点 ------------------------------ */

  r.get('/courses/:id/points', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json(pointsPayload(ctx, co.id))
  })

  r.get('/courses/:id/overrides', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    return c.json({ overrides: listOverrides(db, co.id) })
  })

  /** 提交修正：单条 Override，或 { overrides: Override[] }（按顺序应用） */
  r.post('/courses/:id/overrides', async (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const b = parseOr400(OverrideBody, await jsonBody(c), '修正')
    const ops = ('overrides' in b ? b.overrides : [b]) as Override[]
    let view = effectiveView(db, co.id)
    const qids = new Set(view.papers.flatMap((p) => p.questions.map((q) => q.id)))
    const prior = listOverrides(db, co.id).map((o) => o.op)
    for (const op of ops) {
      checkOverride(view, op, qids, prior)
      prior.push(op)
      const next = extract.applyOverrides(view.points, view.assignment, [op], view.papers)
      view = { ...view, ...next }
    }
    const at = ctx.now().toISOString()
    const seqs = tx(db, () => ops.map((op) => addOverride(db, co.id, op, at)))
    syncMastery(db, co.id, at)
    return c.json({ seqs, ...pointsPayload(ctx, co.id) }, 201)
  })

  /** 撤销一条修正 */
  r.delete('/courses/:id/overrides/:seq', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const seq = Number(c.req.param('seq'))
    if (!Number.isInteger(seq) || !deleteOverride(db, co.id, seq)) throw new ApiError(404, '修正记录不存在')
    syncMastery(db, co.id, ctx.now().toISOString())
    return c.json(pointsPayload(ctx, co.id))
  })

  return r
}
