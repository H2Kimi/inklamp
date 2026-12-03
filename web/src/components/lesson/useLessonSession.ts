/**
 * 一节课的会话：找回 / 开课 / 一轮一轮上（SSE，正文节流到约 50 ms 渲染一次）/ 停止 / 重试 / 下课。
 * - 刷新页面接着上：这个浏览器按「课程 + 课」记下最近的会话 id（只是个方便，读不到就按课的状态来）；
 *   取回来的会话要是别的课程的（导入的课程沿用包里的课 id），丢掉不用。
 *   课在「进行中」时开课接口会直接返回进行中的会话。
 * - 暂缓先保存；生成失败时保留这次提交供重试。停止时把写的字放回输入框。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { getPlan } from '../../api'
import { planQuery } from '../../lib/planPrefs'
import { ApiError, errorMessage, isAbort } from '../../api/client'
import {
  type LessonFinishWritten, type LessonSessionPayload, type LessonTurnBody, type LessonTurnDone, type LessonView,
  finishLessonSession, getLessonSession, isLessonNeedKey, openLessonSession, streamLessonTurn,
} from '../../api/lesson'
import { legacySessionKey, sessionKey } from './labels'
import type { PendingTurn } from './Turns'

const FLUSH_MS = 50

// 手机通过局域网地址上课时，普通网页也可以用随机字节生成提交编号。
function newSubmissionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function lsGet(k: string): string | null {
  try {
    return window.localStorage.getItem(k)
  } catch {
    return null
  }
}
function lsSet(k: string, v: string) {
  try {
    window.localStorage.setItem(k, v)
  } catch {
    /* 存不了就算了 */
  }
}
function lsDel(k: string) {
  try {
    window.localStorage.removeItem(k)
  } catch {
    /* 删不了就算了 */
  }
}

const maxSeq = (p: LessonSessionPayload) => p.turns.reduce((m, t) => Math.max(m, t.seq), 0)

const ACTION_TEXT: Record<string, string> = {
  start: '开始上课',
  next: '我会了，下一段',
  rephrase: '没听懂，换个讲法',
  hint: '提示一下',
  skip: '先往下（记成没掌握）',
}

export const studentTextOf = (b: LessonTurnBody) => (b.action === 'check' ? (b.answer ?? '') : b.text?.trim() || ACTION_TEXT[b.action] || '')

/** 同一节课的开课请求在途时复用（StrictMode 下 effect 会跑两次，开课接口同一时间只许一个） */
const opening = new Map<string, Promise<LessonSessionPayload>>()
function openOnce(courseId: string, lessonId: string, restart: boolean) {
  const k = `${courseId}:${lessonId}:${restart}`
  let p = opening.get(k)
  if (!p) {
    p = getPlan(planQuery()).catch(() => undefined).then(() => openLessonSession(courseId, lessonId, restart)).finally(() => opening.delete(k))
    opening.set(k, p)
  }
  return p
}

function applyDone(p: LessonSessionPayload, d: LessonTurnDone): LessonSessionPayload {
  if (maxSeq(p) > d.turn.seq) return p
  let turns = p.turns.filter((t) => t.seq !== d.student.seq && t.seq !== d.turn.seq)
  const chk = d.student.check
  if (chk) {
    turns = turns.map((t) =>
      t.checkCard?.checkId === chk.checkId ? { ...t, checkCard: { ...t.checkCard, answered: true, correct: chk.correct } } : t,
    )
  }
  const voided = d.student.voidedCheckId
  if (voided) turns = turns.map(t => {
    if (t.check?.checkId === voided) return { ...t, check: { ...t.check, voided: true } }
    if (t.checkCard?.checkId === voided) return { ...t, checkCard: { ...t.checkCard, answered: true, correct: undefined } }
    return t
  })
  return {
    ...p,
    session: { ...p.session, ...d.session },
    turns: [...turns, d.student, d.turn].sort((a, b) => a.seq - b.seq),
  }
}

export type LoadState =
  | { status: 'loading' }
  /** 没有会话：还没开课、或者上完了（由页面决定显示开课卡片还是上完了） */
  | { status: 'idle' }
  | { status: 'ready' }
  | { status: 'error'; error: ApiError }

export function useLessonSession(courseId: string, lesson: LessonView, opts: { onChanged: () => void; onStopped: (text: string) => void; onNeedKey: () => void }) {
  const [payload, setPayload] = useState<LessonSessionPayload | null>(null)
  /** 拿到会话时已有的最后一轮（之前的「已记下」要对照记忆看还在不在；之后的以本页操作为准） */
  const [adoptedSeq, setAdoptedSeq] = useState(0)
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const [pending, setPending] = useState<PendingTurn | null>(null)
  const [openBusy, setOpenBusy] = useState<'start' | 'restart' | null>(null)
  const [openError, setOpenError] = useState<ApiError | null>(null)
  const [finishing, setFinishing] = useState(false)
  const pendingBody = useRef<LessonTurnBody | null>(null)
  const [pendingBodyView, setPendingBodyView] = useState<LessonTurnBody | null>(null)
  const ctrl = useRef<AbortController | null>(null)
  const raw = useRef('')
  const optsRef = useRef(opts)
  useEffect(() => {
    optsRef.current = opts
  })
  const sidRef = useRef<string | null>(null)

  const adopt = useCallback(
    (p: LessonSessionPayload) => {
      sidRef.current = p.session.id
      lsSet(sessionKey(courseId, lesson.id), p.session.id)
      setAdoptedSeq(maxSeq(p))
      setPayload(p)
      setLoad({ status: 'ready' })
    },
    [courseId, lesson.id],
  )

  // 进页面：先找这个浏览器记下的会话；课在进行中就让后端返回进行中的会话；否则显示开课 / 上完了
  const boot = useCallback(async () => {
    setLoad({ status: 'loading' })
    const key = sessionKey(courseId, lesson.id)
    const legacy = legacySessionKey(lesson.id)
    const own = lsGet(key)
    const sid = own ?? lsGet(legacy)
    if (sid) {
      try {
        const p = await getLessonSession(sid)
        const mine = p.session.courseId === courseId && p.session.lessonId === lesson.id
        if (mine) {
          // 旧版按课 id 记的：确认是这门课的才搬到新键（别的课程的留给它自己）
          if (!own) lsDel(legacy)
          if (p.session.status !== 'abandoned' && (p.session.status === 'open' || lesson.status === 'done')) return adopt(p)
        } else if (own) lsDel(key)
      } catch (e) {
        // 会话没了：忘掉这个 id，按课的状态来
        if (e instanceof ApiError && e.status === 404) lsDel(own ? key : legacy)
      }
    }
    if (lesson.status === 'doing') {
      try {
        adopt(await openOnce(courseId, lesson.id, false))
      } catch (e) {
        if (isLessonNeedKey(e)) {
          optsRef.current.onNeedKey()
          setLoad({ status: 'idle' })
        } else setLoad({ status: 'error', error: toApi(e) })
      }
      return
    }
    setLoad({ status: 'idle' })
    // 只在进这节课时跑一次（课的状态之后会被这里的操作改掉，不跟着重跑）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, lesson.id, adopt])

  const booted = useRef(false)
  useEffect(() => {
    if (booted.current) return
    booted.current = true
    void boot()
  }, [boot])

  const flush = useCallback(() => {
    const t = raw.current
    setPending((p) => (p && p.text !== t ? { ...p, text: t } : p))
  }, [])

  const send = useCallback(
    async (body: LessonTurnBody, sid?: string) => {
      const id = sid ?? sidRef.current
      if (!id || ctrl.current) return
      body = { ...body, submissionId: body.submissionId ?? newSubmissionId() }
      const ac = new AbortController()
      ctrl.current = ac
      raw.current = ''
      pendingBody.current = body
      setPendingBodyView(body)
      setPending({ studentText: studentTextOf(body), text: '', streaming: true })
      const timer = setInterval(flush, FLUSH_MS)
      try {
        const d = await streamLessonTurn(id, body, {
          signal: ac.signal,
          onStudent: (t) => setPending((p) => (p ? { ...p, student: t } : p)),
          onDelta: (t) => {
            raw.current += t
          },
          onCheck: (c) => setPending((p) => (p ? { ...p, check: c } : p)),
        })
        clearInterval(timer)
        setPayload((p) => (p ? applyDone(p, d) : p))
        setPending(null)
        pendingBody.current = null
        optsRef.current.onChanged()
      } catch (e) {
        clearInterval(timer)
        let feedback = e
        if (body.action === 'skip') {
          try {
            const saved = await getLessonSession(id)
            if (sidRef.current === id) setPayload(p => p && maxSeq(p) <= maxSeq(saved) ? saved : p)
            if (saved.session.gate?.phase === 'deferred') feedback = new Error('这段已暂缓。下一段还没准备好，点重试继续。')
            optsRef.current.onChanged()
          } catch { /* 网络还没恢复，原提交仍可重试。 */ }
        }
        if (isAbort(e)) {
          setPending(null)
          pendingBody.current = null
          if (body.action === 'answer' || body.action === 'ask') optsRef.current.onStopped(body.text ?? '')
        } else {
          if (isLessonNeedKey(e)) optsRef.current.onNeedKey()
          const t = raw.current
          setPending((p) => (p ? { ...p, text: t, streaming: false, error: feedback } : p))
        }
      } finally {
        ctrl.current = null
      }
    },
    [flush],
  )

  const stop = useCallback(() => ctrl.current?.abort(), [])
  const retry = useCallback(() => {
    const b = pendingBody.current
    if (b) void send(b)
  }, [send])
  const dismiss = useCallback(() => {
    setPending(null)
    pendingBody.current = null
  }, [])

  // 卸载时停掉进行中的一轮
  useEffect(() => () => ctrl.current?.abort(), [])

  /** 开课（restart：重新上这节课）；新开的会话直接上第一轮 */
  const begin = useCallback(
    async (restart = false) => {
      setOpenBusy(restart ? 'restart' : 'start')
      setOpenError(null)
      try {
        const p = await openOnce(courseId, lesson.id, restart)
        adopt(p)
        setPending(null)
        optsRef.current.onChanged()
        if (p.session.status === 'open' && p.turns.length === 0) void send({ action: 'start' }, p.session.id)
      } catch (e) {
        if (isLessonNeedKey(e)) optsRef.current.onNeedKey()
        setOpenError(toApi(e))
      } finally {
        setOpenBusy(null)
      }
    },
    [courseId, lesson.id, adopt, send],
  )

  const finish = useCallback(async (): Promise<boolean> => {
    const id = sidRef.current
    if (!id) return false
    setFinishing(true)
    try {
      const r = await finishLessonSession(id)
      const { written, ...rest } = r
      setPayload({ ...rest, finish: rest.finish ?? written })
      optsRef.current.onChanged()
      return true
    } catch (e) {
      if (isLessonNeedKey(e)) optsRef.current.onNeedKey()
      throw e
    } finally {
      setFinishing(false)
    }
  }, [])

  const setFinish = useCallback((w: LessonFinishWritten) => setPayload((p) => (p ? { ...p, finish: w } : p)), [])

  /** 重取会话（开场回顾的片段 clipId 是读会话时现算的：后台找完片段、换了一个之后要重取） */
  const reload = useCallback(async () => {
    const id = sidRef.current
    if (!id) return
    try {
      const next = await getLessonSession(id)
      // 有一轮在路上时取回来的可能比手上的旧：只拿开场回顾
      setPayload((p) => (!p || p.session.id !== next.session.id ? p : maxSeq(next) >= maxSeq(p) && !ctrl.current ? next : { ...p, recap: next.recap }))
    } catch {
      /* 留着手上的 */
    }
  }, [])

  return { payload, adoptedSeq, load, pending, pendingBody: pending ? pendingBodyView : null, send, stop, retry, dismiss, begin, openBusy, openError, finish, finishing, setFinish, reload, boot }
}

function toApi(e: unknown): ApiError {
  return e instanceof ApiError ? e : new ApiError(0, errorMessage(e))
}
