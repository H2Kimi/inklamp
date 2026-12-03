/**
 * 助教对话的状态（按「课程 + 题目」一份，放在模块里）：
 * - 换题时流不停，回到这道题看到的是它跑到哪了或者已经跑完的结果（「回来接着聊」）
 * - 正文边到边攒着，约 50 ms 刷一次界面
 * - 中途出错：学生这条和老师这条都没保存，留着原请求，点「重试」原样再发
 */
import { useSyncExternalStore } from 'react'
import {
  ApiError, type TutorMessage, type TutorSendBody, type TutorStreamError, type TutorThread, createTutorThread, errorMessage, getTutorThread,
  isAbort, streamTutorMessage, tutorLiveFactIds, undoTutorRemember, TUTOR_QUICK_LABEL,
} from '../../api'
import { notifyError } from '../../lib/notify'

const FLUSH_MS = 50

export interface TutorStream {
  body: TutorSendBody
  /** 学生这一条（先放本地拼的，收到 student 事件后换成后端的） */
  student: TutorMessage
  /** 老师已经收到的正文 */
  text: string
  phase: 'waiting' | 'streaming' | 'error'
  error?: TutorStreamError
}

export interface TutorConv {
  courseId: string
  questionId: string
  load: 'loading' | 'ready' | 'error'
  loadError?: ApiError
  thread: TutorThread | null
  messages: TutorMessage[]
  stream: TutorStream | null
  /** 已经撤销（或在记忆里删掉了）的「已记下」 */
  undone: string[]
  /** 正在撤销的 */
  undoing: string[]
}

const convs = new Map<string, TutorConv>()
const subs = new Set<() => void>()
const keyOf = (courseId: string, questionId: string) => `${courseId}|${questionId}`

function emit() {
  for (const f of subs) f()
}

function patch(key: string, fn: (c: TutorConv) => Partial<TutorConv>) {
  const c = convs.get(key)
  if (!c) return
  convs.set(key, { ...c, ...fn(c) })
  emit()
}

const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, errorMessage(e)))

/* ------------------------------ 读 ------------------------------ */

/** 取对话（第一次进这道题，或回到这道题时没在流式就重取一次：作答记录可能变了） */
export async function loadConv(courseId: string, questionId: string) {
  const key = keyOf(courseId, questionId)
  const prev = convs.get(key)
  if (prev?.stream && prev.stream.phase !== 'error') return
  if (!prev) {
    convs.set(key, { courseId, questionId, load: 'loading', thread: null, messages: [], stream: null, undone: [], undoing: [] })
    emit()
  } else if (prev.load === 'error') {
    patch(key, () => ({ load: 'loading', loadError: undefined }))
  }
  try {
    let r = await getTutorThread(courseId, questionId)
    // 还没有对话就建一个（不调模型、不要 Key）：标题栏的出处、对应的课、「再来一道同类题」都来自它
    if (!r.thread) r = await createTutorThread(courseId, questionId)
    let gone: string[] = []
    const remembered = r.messages.flatMap((m) => (m.remembered ? [m.remembered.id] : []))
    if (remembered.length) {
      try {
        const live = await tutorLiveFactIds(courseId)
        gone = remembered.filter((id) => !live.has(id))
      } catch {
        /* 查不到就当都还在 */
      }
    }
    patch(key, (c) => {
      // 取的过程中开始了一条：别拿旧数据盖掉
      if (c.stream && c.stream.phase !== 'error') return { load: 'ready' }
      return { load: 'ready', loadError: undefined, thread: r.thread, messages: r.messages, undone: [...new Set([...c.undone, ...gone])] }
    })
  } catch (e) {
    if (isAbort(e)) return
    patch(key, (c) => (c.thread || c.messages.length ? { load: 'ready' } : { load: 'error', loadError: toApiError(e) }))
  }
}

/* ------------------------------ 发 ------------------------------ */

function displayText(body: TutorSendBody): string {
  return body.text?.trim() || (body.quick ? TUTOR_QUICK_LABEL[body.quick] : body.mode === 'guide' ? '引导我想' : '直接讲')
}

export async function sendMessage(courseId: string, questionId: string, body: TutorSendBody) {
  const key = keyOf(courseId, questionId)
  const c = convs.get(key)
  if (!c || (c.stream && c.stream.phase !== 'error')) return
  const lastSeq = c.messages.at(-1)?.seq ?? 0
  const student: TutorMessage = { seq: lastSeq + 1, role: 'student', mode: body.mode, text: displayText(body), costYuan: 0, createdAt: new Date().toISOString(), ...(body.quick ? { quick: body.quick } : {}) }
  patch(key, () => ({ stream: { body, student, text: '', phase: 'waiting' } }))

  const fail = (err: TutorStreamError) => patch(key, (x) => (x.stream ? { stream: { ...x.stream, phase: 'error', error: err } } : {}))

  // 正文攒着，定时刷
  let buf = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    timer = null
    if (!buf) return
    const add = buf
    buf = ''
    patch(key, (x) => (x.stream ? { stream: { ...x.stream, text: x.stream.text + add, phase: 'streaming' } } : {}))
  }

  try {
    let thread = c.thread
    if (!thread) {
      const r = await createTutorThread(courseId, questionId)
      thread = r.thread
      patch(key, () => ({ thread: r.thread, messages: r.messages }))
    }
    let finished = false
    await streamTutorMessage(thread.id, body, {
      onEvent: (ev) => {
        if (ev.event === 'student') {
          patch(key, (x) => (x.stream ? { stream: { ...x.stream, student: ev.data } } : {}))
        } else if (ev.event === 'delta') {
          buf += ev.data.text
          timer ??= setTimeout(flush, FLUSH_MS)
        } else if (ev.event === 'done') {
          finished = true
          if (timer) clearTimeout(timer)
          timer = null
          buf = ''
          const d = ev.data
          patch(key, (x) => ({
            stream: null,
            messages: [...x.messages, d.student, d.message],
            thread: x.thread ? { ...x.thread, costYuan: d.thread.costYuan, updatedAt: d.message.createdAt } : x.thread,
          }))
        } else if (ev.event === 'error') {
          finished = true
          if (timer) clearTimeout(timer)
          timer = null
          flush()
          fail(ev.data)
        }
      },
    })
    if (!finished) {
      if (timer) clearTimeout(timer)
      flush()
      fail({ error: '连接中断了，重试一下' })
    }
  } catch (e) {
    if (timer) clearTimeout(timer)
    timer = null
    if (isAbort(e)) return
    const err = toApiError(e)
    const data = (err.data ?? {}) as { needKey?: boolean; budget?: boolean }
    fail({ error: err.message, ...(data.needKey ? { needKey: true } : {}), ...(data.budget ? { budget: true } : {}) })
  }
}

/** 出错后原样再发一次 */
export function retryMessage(courseId: string, questionId: string) {
  const c = convs.get(keyOf(courseId, questionId))
  if (!c?.stream || c.stream.phase !== 'error') return
  void sendMessage(courseId, questionId, c.stream.body)
}

/** 不重试了：去掉那条没发成的 */
export function dismissError(courseId: string, questionId: string) {
  patch(keyOf(courseId, questionId), (c) => (c.stream?.phase === 'error' ? { stream: null } : {}))
}

/* ------------------------------ 撤销「已记下」 ------------------------------ */

export async function undoRemember(courseId: string, questionId: string, factId: string) {
  const key = keyOf(courseId, questionId)
  patch(key, (c) => ({ undoing: [...c.undoing, factId] }))
  try {
    await undoTutorRemember(courseId, factId)
    patch(key, (c) => ({ undone: [...c.undone, factId], undoing: c.undoing.filter((x) => x !== factId) }))
  } catch (e) {
    // 已经被删掉了：当撤销成功
    if (e instanceof ApiError && e.status === 404) {
      patch(key, (c) => ({ undone: [...c.undone, factId], undoing: c.undoing.filter((x) => x !== factId) }))
      return
    }
    patch(key, (c) => ({ undoing: c.undoing.filter((x) => x !== factId) }))
    notifyError(e)
  }
}

/* ------------------------------ hook ------------------------------ */

const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => subs.delete(cb)
}

export function useTutorConv(courseId: string, questionId: string): TutorConv | undefined {
  const key = keyOf(courseId, questionId)
  return useSyncExternalStore(
    subscribe,
    () => convs.get(key),
    () => convs.get(key),
  )
}
