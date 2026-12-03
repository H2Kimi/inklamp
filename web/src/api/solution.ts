/**
 * 题目的「答案和思路」（接口见 server/README.md「答案和思路」，后端 server/src/solutions.ts）：
 * - 换数题、认得出的往年题：程序算的答案和分步（by: program）
 * - 其余往年题：AI 写的解答（by: model），界面标「AI 解答，仅供参考」；第一次点开时生成并存下，之后直接读
 */
import { ApiError, request } from './client'
import { streamPost } from './stream'

const e = encodeURIComponent

export const AI_SOLUTION_NOTE = 'AI 解答，仅供参考'

export type Solution =
  | { by: 'program'; answer: string; steps: string[] }
  | { by: 'answer'; source?: 'teacher' | 'textbook' | 'code_verified'; answer: string; steps: string[]; text: string }
  | { by: 'model'; text: string; createdAt: string; costYuan: number }

export interface SolutionPayload {
  kind: 'past' | 'variant' | 'lesson'
  solution: Solution | null
  /** 往年题还没有解答，可以让 AI 写一份 */
  canGenerate: boolean
}

export interface SolutionStreamError {
  error: string
  needKey?: boolean
  budget?: boolean
}

const url = (courseId: string, questionId: string) => `/api/courses/${e(courseId)}/questions/${e(questionId)}/solution`

export const getSolution = (courseId: string, questionId: string, signal?: AbortSignal) =>
  request<SolutionPayload>(url(courseId, questionId), { signal })

/**
 * 拿解答（没有就让 AI 写）：边写边回调 onDelta，写完返回解答。出错抛 ApiError（data 里可能有 needKey / budget）。
 */
export async function streamSolution(courseId: string, questionId: string, opts: { onDelta: (text: string) => void; signal?: AbortSignal }): Promise<Solution> {
  let result: Solution | null = null
  let failed: SolutionStreamError | null = null
  await streamPost(url(courseId, questionId), {}, {
    signal: opts.signal,
    onEvent: (ev) => {
      if (ev.event === 'delta') opts.onDelta((ev.data as { text: string }).text)
      else if (ev.event === 'done') result = (ev.data as { solution: Solution }).solution
      else if (ev.event === 'error') failed = ev.data as SolutionStreamError
    },
  })
  if (failed) {
    const f = failed as SolutionStreamError
    throw new ApiError(0, f.error, { data: f })
  }
  if (!result) throw new ApiError(0, '连接中断了，重试一下')
  return result
}

/* ============================== 练习页左栏的记忆状态 ============================== */

export type MemoryStatus = 'unlearned' | 'solid' | 'fading'

/** 每个考点「还没学 / 记得牢 / 快忘了」（没列出的按还没学） */
export const getMemoryStatus = async (courseId: string, signal?: AbortSignal) =>
  (await request<{ memory: Record<string, MemoryStatus> }>(`/api/courses/${e(courseId)}/practice/status`, { signal })).memory
