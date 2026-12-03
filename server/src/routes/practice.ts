/**
 * 某个考点的练习数据：考点（生效视图）、学习入口、掌握度、出处题目和作答汇总、能换数练的母题。
 * GET 只读：没有掌握度状态时返回 null，不在这里建。
 *
 * GET /courses/:id/practice/status → { memory: { [pointId]: 'unlearned' | 'solid' | 'fading' } }：练习页左栏每个考点的
 * 「还没学 / 记得牢 / 快忘了」（learner.memoryStatus；没有状态的考点不列，按还没学显示）
 *
 * 题目的「答案和思路」（见 ../solutions.ts）：
 * - GET /courses/:id/questions/:qid/solution → SolutionPayload（不调模型）
 * - POST 同一路径（SSE）：已有的直接 done；往年题没有就让模型写一份并存下（delta… → done | error）
 */
import { Hono } from 'hono'
import { learner } from '@exam/core'
import type { Question } from '@exam/core'
import { type AppContext, courseOr404 } from '../context.ts'
import { activeStates, effectiveView } from '../analysis.ts'
import { getState, listCourseAttempts, listOverrides } from '../repo.ts'
import { type AttemptSummary, matchVariants, mergedInto, summarizeByQuestion } from '../practice.ts'
import { examLessonByPoint } from '../lessons/syllabus.ts'
import { sseRun } from '../lessons/common.ts'
import { obtainSolution, prepareSolution, solutionPayload } from '../solutions.ts'
import { Id, parseOr400 } from '../schemas.ts'

export interface PracticeQuestion {
  id: string
  paperId: string
  year?: string
  code?: string
  section: string
  no: number
  score: number
  response: Question['response']
  displayType: string
  stem: string
  options?: string[]
  answer?: Question['answer']
  unreviewed?: true
  /** 这道题在几套卷里出现过（同一道题只列一次，出处取最新的一套） */
  occurrences: number
  attempts: AttemptSummary
}

export function practiceRoutes(ctx: AppContext): Hono {
  const r = new Hono()
  const { db } = ctx

  r.get('/courses/:id/points/:pid/practice', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const pid = c.req.param('pid')
    const view = effectiveView(db, co.id)
    const point = view.points.find((p) => p.id === pid)
    if (!point) {
      // 被学生合并掉的考点：告诉前端合并到哪了，方便跳过去
      const into = mergedInto(
        listOverrides(db, co.id).map((o) => o.op),
        pid,
        new Set(view.points.map((p) => p.id)),
      )
      if (into) {
        const name = view.points.find((p) => p.id === into)?.name ?? into
        return c.json({ error: `这个考点已经合并到「${name}」`, mergedInto: into }, 404)
      }
      return c.json({ error: '考点不存在' }, 404)
    }

    // 出处题目：同一道题只列一次，出处取年份最新的一套；排序：年份新的在前，同年按卷子、题号
    const want = new Set(point.questionIds)
    const picked = new Map<string, { q: Question; paperIdx: number; ord: number; year?: string; code?: string; paperId: string; n: number }>()
    view.papers.forEach((p, paperIdx) => {
      p.questions.forEach((q, ord) => {
        if (!want.has(q.id)) return
        const prev = picked.get(q.id)
        const n = (prev?.n ?? 0) + 1
        // 卷子按年份升序排，后出现的更新
        const take = !prev || (p.year ?? '') >= (prev.year ?? '')
        picked.set(
          q.id,
          take ? { q, paperIdx, ord, year: p.year, code: p.code, paperId: p.id, n } : { ...prev, n },
        )
      })
    })
    const summary = summarizeByQuestion(listCourseAttempts(db, co.id))
    const questions: PracticeQuestion[] = [...picked.values()]
      .sort((a, b) => (b.year ?? '').localeCompare(a.year ?? '') || a.paperIdx - b.paperIdx || a.ord - b.ord)
      .map(({ q, year, code, paperId, n }) => {
        const out: PracticeQuestion = {
          id: q.id,
          paperId,
          section: q.section,
          no: q.no,
          score: q.score,
          response: q.response,
          displayType: q.displayType,
          stem: q.stem,
          occurrences: n,
          attempts: summary.get(q.id) ?? { total: 0, wrong: 0 },
        }
        if (year) out.year = year
        if (code) out.code = code
        if (q.options) out.options = q.options
        if (q.answer) out.answer = q.answer
        if (q.unreviewed) out.unreviewed = true
        return out
      })

    const now = ctx.now()
    const s = getState(db, co.id, point.id)
    const state = s
      ? {
          ...s,
          effectivePhase: learner.effectivePhase(s, now),
          pAtExam: Math.round(learner.probAtExam(s) * 1000) / 1000,
          // 给学生看的记忆状态：还没学 / 记得牢 / 快忘了
          memory: learner.memoryStatus(s, now),
        }
      : null

    return c.json({
      point: { id: point.id, name: point.name, aliases: point.aliases, tier: point.tier, stats: point.stats },
      entry: learner.entryFor(co.base),
      state,
      questions,
      variants: matchVariants(point, questions.map((q) => q.stem)),
      // 讲这个考点的考点课（练习页「去上这节课」）；没有课程表或课程表里没有这个考点为 null
      lesson: examLessonByPoint(ctx.db, co.id).get(point.id) ?? null,
    })
  })

  r.get('/courses/:id/practice/status', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const now = ctx.now()
    const memory: Record<string, learner.MemoryStatus> = {}
    for (const s of activeStates(db, co.id)) memory[s.pointId] = learner.memoryStatus(s, now)
    return c.json({ memory })
  })

  r.get('/courses/:id/questions/:qid/solution', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const qid = parseOr400(Id, c.req.param('qid'), '题目')
    return c.json(solutionPayload(ctx, co, qid))
  })

  r.post('/courses/:id/questions/:qid/solution', (c) => {
    const co = courseOr404(ctx, c.req.param('id'))
    const qid = parseOr400(Id, c.req.param('qid'), '题目')
    // 题目不存在、课堂题、要调模型却没 Key：在开流之前报 HTTP 错误
    prepareSolution(ctx, co, qid)
    return sseRun(
      c,
      () => {},
      async (emit) => {
        const solution = await obtainSolution(ctx, co, qid, (text) => {
          void emit('delta', { text })
        })
        await emit('done', { solution })
      },
      ctx,
    )
  })

  return r
}
