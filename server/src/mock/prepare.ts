/**
 * 准备卷子：
 * - 开考前（prepareMock，阻塞）：要 AI 新出的题。先复用以前出过的（同一考点、这套卷里没用过、不在近几套卷里），不够再让 AI 出。
 * - 开考后（prepareKeys，后台）：没有答案的往年原题、习题让 AI 配答案（存下复用）。答案只有判分时才用，
 *   所以不让学生在开考前干等；交卷后判分时还没配完就等它配完（grading.ts）。
 * 同一套卷同时只准备一次；浏览器断开不中止，准备完照样存下。
 */
import { mock } from '@exam/core'
import type { ResponseType } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ApiError } from '../errors.ts'
import { effectiveView } from '../analysis.ts'
import { type Course, getCourse } from '../repo.ts'
import { listGen } from '../qgen/store.ts'
import { KEY_SMALL_BATCH, ensureKeys, generateQuestions, typeLabel } from '../qgen/service.ts'
import type { GenQuestion } from '../qgen/validate.ts'
import { inputFor, itemDataFromGen, keyFromGenKey } from './assemble.ts'
import { type ItemRow, type MockRow, getMock, listItems, saveItem, usedInMocks } from './store.ts'

export interface PrepareProgress {
  done: number
  total: number
  /** 正在做什么：「出题：矩阵的秩 · 填空题」 */
  label: string
}

interface Flight {
  progress: PrepareProgress
  listeners: Set<(p: PrepareProgress) => void>
  done: Promise<void>
}

const flights = new WeakMap<AppContext, Map<string, Flight>>()
const flightsOf = (ctx: AppContext) => {
  let m = flights.get(ctx)
  if (!m) flights.set(ctx, (m = new Map()))
  return m
}

/** 正在准备的进度（没在准备返回 null） */
export function preparing(ctx: AppContext, mockId: string): PrepareProgress | null {
  return flightsOf(ctx).get(mockId)?.progress ?? null
}

/** 开考前还要 AI 出题 */
export const needsPrepare = (items: ItemRow[]) => items.some((it) => it.source === 'generate')

/** 还有没配答案的题 */
export const needsKeys = (items: ItemRow[]) => items.some((it) => it.source !== 'generate' && !it.data.key && !!it.questionId)

export async function pool<T>(xs: T[], limit: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0
  let failed: unknown = null
  const run = async () => {
    while (i < xs.length && !failed) {
      const x = xs[i++]
      try {
        await fn(x)
      } catch (e) {
        failed = failed ?? e
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, run))
  if (failed) throw failed
}

function fill(it: ItemRow, g: GenQuestion): void {
  it.source = 'ai'
  it.questionId = g.id
  it.data = itemDataFromGen(g, it.data.response)
}

/* ============================== 开考前：AI 出题 ============================== */

async function doPrepare(ctx: AppContext, course: Course, m: MockRow, report: (p: PrepareProgress) => void): Promise<void> {
  const items = listItems(ctx.db, m.id)
  const view = effectiveView(ctx.db, course.id)
  const names = new Map(view.points.map((p) => [p.id, p.name]))
  const groups = new Map<string, { pointId: string; response: ResponseType; score: number; items: ItemRow[] }>()
  for (const it of items.filter((x) => x.source === 'generate')) {
    const k = `${it.pointId}\u0000${it.data.response}`
    const g = groups.get(k) ?? { pointId: it.pointId, response: it.data.response, score: it.score, items: [] }
    g.items.push(it)
    groups.set(k, g)
  }
  const total = groups.size
  let done = 0
  const tick = (label: string) => report({ done, total, label })

  // 这套卷里已经有的题、以前模拟卷里出过的题不复用
  const inPaper = new Set(items.flatMap((it) => (it.questionId ? [it.questionId] : [])))
  const used = new Set(usedInMocks(ctx.db, course.id).map((u) => u.questionId))

  await pool([...groups.values()], 3, async (g) => {
    const label = `出题：${names.get(g.pointId) ?? '考点'} · ${typeLabel(g.response)}`
    tick(label)
    const reuse = listGen(ctx.db, course.id, g.pointId).filter((s) => mock.compatible(g.response, s.q.response) && !inPaper.has(s.q.id) && !used.has(s.q.id))
    for (const it of g.items) {
      const s = reuse.shift()
      if (!s) break
      inPaper.add(s.q.id)
      fill(it, s.q)
      saveItem(ctx.db, it)
    }
    // 不够的让 AI 出；核对不过被丢掉的，再要一次（已经出过的题进了提示词，缓存键不同，会出新的）
    for (let round = 0; round < 2; round++) {
      const left = g.items.filter((it) => it.source === 'generate')
      if (!left.length) break
      const point = view.points.find((p) => p.id === g.pointId)
      const fresh = (await generateQuestions(ctx, course, { pointId: g.pointId, response: g.response, count: left.length, score: g.score }, point)).filter((q) => !inPaper.has(q.id))
      for (const it of left) {
        const q = fresh.shift()
        if (!q) break
        inPaper.add(q.id)
        fill(it, q)
        saveItem(ctx.db, it)
      }
    }
    done++
    tick(label)
    if (g.items.some((it) => it.source === 'generate')) throw new ApiError(502, `「${names.get(g.pointId) ?? '考点'}」的题没出够，重试一下`)
  })
  report({ done: total, total, label: '准备好了' })
}

/**
 * 开考前准备（AI 出题）。onProgress 收进度（后来的先收到当前进度）。已经准备好的直接返回。
 */
export async function prepareMock(ctx: AppContext, mockId: string, onProgress?: (p: PrepareProgress) => void): Promise<void> {
  const map = flightsOf(ctx)
  const running = map.get(mockId)
  if (running) {
    if (onProgress) {
      onProgress(running.progress)
      running.listeners.add(onProgress)
    }
    try {
      return await running.done
    } finally {
      if (onProgress) running.listeners.delete(onProgress)
    }
  }
  const m = getMock(ctx.db, mockId)
  if (!m) throw new ApiError(404, '这套卷不存在')
  if (m.status !== 'draft') return
  if (!needsPrepare(listItems(ctx.db, m.id))) return
  const course = getCourse(ctx.db, m.courseId)
  if (!course) throw new ApiError(404, '课程不存在')
  const flight: Flight = { progress: { done: 0, total: 1, label: '准备中' }, listeners: new Set(onProgress ? [onProgress] : []), done: Promise.resolve() }
  flight.done = (async () => {
    try {
      await doPrepare(ctx, course, m, (p) => {
        flight.progress = p
        for (const l of flight.listeners) l(p)
      })
    } finally {
      map.delete(mockId)
    }
  })()
  map.set(mockId, flight)
  try {
    await flight.done
  } finally {
    if (onProgress) flight.listeners.delete(onProgress)
  }
}

/* ============================== 开考后：配答案（后台） ============================== */

const keyFlights = new WeakMap<AppContext, Map<string, Promise<void>>>()
const keyFlightsOf = (ctx: AppContext) => {
  let m = keyFlights.get(ctx)
  if (!m) keyFlights.set(ctx, (m = new Map()))
  return m
}

/** 选择、填空几道一批；大题（要做一遍、写评分要点）一道一次，几批同时配 */
function keyBatches(items: ItemRow[]): ItemRow[][] {
  const small = items.filter((it) => it.data.kind === 'choice' || it.data.kind === 'blank')
  const big = items.filter((it) => it.data.kind === 'calc' || it.data.kind === 'text')
  const out: ItemRow[][] = []
  for (let i = 0; i < small.length; i += KEY_SMALL_BATCH) out.push(small.slice(i, i + KEY_SMALL_BATCH))
  for (const it of big) out.push([it])
  return out
}

/**
 * 给这套卷里没有答案的题配答案（存过的直接用）。同一套卷同时只配一次；后来的等前一个配完。
 * 出错时抛出（调用方决定怎么办：开考时只记日志，判分时报给学生）。
 */
export function prepareKeys(ctx: AppContext, mockId: string): Promise<void> {
  const map = keyFlightsOf(ctx)
  const running = map.get(mockId)
  if (running) return running
  const p = (async () => {
    const m = getMock(ctx.db, mockId)
    const course = m && getCourse(ctx.db, m.courseId)
    if (!m || !course) return
    const todo = listItems(ctx.db, mockId).filter((it) => it.source !== 'generate' && !it.data.key && it.questionId)
    if (!todo.length) return
    await pool(keyBatches(todo), 3, async (batch) => {
      const keys = await ensureKeys(
        ctx,
        course,
        batch.map((it) => ({ questionId: it.questionId!, response: it.data.response, score: it.score, stem: it.data.stem, ...(it.data.options ? { options: it.data.options } : {}) })),
      )
      // 重新读一遍再存（考试中作答在一直保存，不能用旧的行覆盖）
      const fresh = new Map(listItems(ctx.db, mockId).map((x) => [x.ord, x]))
      for (const it of batch) {
        const k = keys.get(it.questionId!)
        const cur = fresh.get(it.ord)
        if (!k || !cur || cur.data.key) continue
        cur.data.key = keyFromGenKey(k, cur.data.kind)
        // 开考后不改输入方式（学生可能已经按原来的格子或输入框写了）
        if (m.status === 'draft') cur.data.input = inputFor(cur.data.kind, cur.data.key, cur.data.options, cur.data.response, cur.data.family, cur.data.stem)
        if (k.brief) cur.data.brief = k.brief
        saveItem(ctx.db, cur)
      }
    })
  })().finally(() => map.delete(mockId))
  map.set(mockId, p)
  return p
}

/** 开考时在后台配答案：失败只记日志（判分时会再试） */
export function prepareKeysInBackground(ctx: AppContext, mockId: string): void {
  prepareKeys(ctx, mockId).catch((e: unknown) => {
    console.error('[mock] 配答案没成功，交卷判分时再试：', e instanceof Error ? e.message : e)
  })
}

/** 测试用：等进行中的准备都结束 */
export async function prepareIdle(ctx: AppContext): Promise<void> {
  const m = flights.get(ctx)
  const k = keyFlights.get(ctx)
  await Promise.allSettled([...(m ? [...m.values()].map((f) => f.done) : []), ...(k ? [...k.values()] : [])])
}
