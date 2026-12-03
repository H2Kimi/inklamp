/**
 * 课堂的后台预取（不阻塞接口、失败不影响上课）：
 * - 开课后给这节课找 B 站片段，找完再给开场回顾里有问题的前置课找（queueSessionClips）；
 * - 下课后给下一节课生成分段计划（还没有的话）并找片段（session.ts 的 prefetchNextLesson 用这里的 track）。
 * 配置 clipPrefetch（环境变量 CLIP_PREFETCH=0）关掉时什么都不做。
 */
import type { tutor } from '@exam/core'
import type { AppContext } from '../context.ts'
import { ClipSearchError, type QueueResult, clipSearchesIdle, queueClipSearch } from '../bili/index.ts'

const pending = new WeakMap<AppContext, Set<Promise<void>>>()

function pendingOf(ctx: AppContext): Set<Promise<void>> {
  let s = pending.get(ctx)
  if (!s) pending.set(ctx, (s = new Set()))
  return s
}

/** 跑一个后台任务：吞掉错误（只对意料之外的错误打一行，不带内部细节），测试可以用 backgroundIdle 等它 */
export function track(ctx: AppContext, what: string, fn: () => Promise<void>): void {
  const set = pendingOf(ctx)
  const p = (async () => {
    try {
      await fn()
    } catch (e) {
      console.warn(`[lesson] ${what}没成功：${e instanceof Error ? e.message.slice(0, 120) : '未知错误'}`)
    }
  })()
  set.add(p)
  void p.finally(() => set.delete(p))
}

/**
 * 给一节课排队找片段（后台）。返回排队结果（status、新开时带 promise）；关掉预取、课不存在或出错时返回 null。
 * 找过且分段计划没变的不会重找（见 queueClipSearch），所以每次开课都可以调。
 */
export function queueLessonClips(ctx: AppContext, courseId: string, lessonId: string): QueueResult | null {
  if (!ctx.config.clipPrefetch) return null
  try {
    return queueClipSearch(ctx, { courseId, lessonId })
  } catch (e) {
    if (!(e instanceof ClipSearchError)) console.warn(`[lesson] 找片段没排上：${e instanceof Error ? e.message.slice(0, 120) : '未知错误'}`)
    return null
  }
}

/**
 * 开课时：先给这节课找片段；找完再给开场回顾里「有问题」的前置课找（那几节课以前没找过、或者上次失败了），
 * 这样「回看片段」下次读会话时就有了。B 站请求全进程排一个队，先找这节课的，学生最先用到。
 */
export function queueSessionClips(ctx: AppContext, courseId: string, lessonId: string, recap: tutor.Recap): void {
  const q = queueLessonClips(ctx, courseId, lessonId)
  const problems = recap.items.filter((it) => it.state === 'problem').map((it) => it.lessonId)
  if (!problems.length || !ctx.config.clipPrefetch) return
  track(ctx, '给有问题的前置课找片段', async () => {
    await q?.promise
    for (const id of problems) queueLessonClips(ctx, courseId, id)
  })
}

/** 等这个应用的后台预取全部结束（测试、评测用）：预取下一节的分段计划、找片段 */
export async function backgroundIdle(ctx: AppContext): Promise<void> {
  const set = pendingOf(ctx)
  while (set.size) await Promise.allSettled([...set])
  await clipSearchesIdle(ctx.db)
}
