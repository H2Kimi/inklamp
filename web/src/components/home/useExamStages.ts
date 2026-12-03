import { useEffect, useState } from 'react'
import { examStage } from '../../../../packages/core/src/learner/exam-eve.ts'
import { startOfNextDay } from '../../../../packages/core/src/learner/clock.ts'
import type { Course } from '../../api'

/** 窗口、标题和「今天」可能在首页打开期间改变，电脑从休眠唤醒时也要重算。 */
export function useExamStages(courses: Course[] | undefined) {
  const [now, setNow] = useState(() => new Date())
  const stages = new Map((courses ?? []).map(course => [course.id, examStage(course.makeup?.known === false ? null : course.examAt, now)]))
  const nextAt = Math.min(startOfNextDay(now).getTime(), ...Array.from(stages.values(), stage => stage.nextAt ?? Infinity))
  useEffect(() => {
    const update = () => setNow(new Date())
    const timer = window.setTimeout(update, Math.max(0, nextAt - Date.now()))
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
    }
  }, [nextAt])
  return { stages, now }
}
