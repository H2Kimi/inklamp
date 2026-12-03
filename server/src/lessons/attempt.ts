import { learner } from '@exam/core'
import type { Attempt } from '@exam/core'
import type { Db } from '../db.ts'
import { all, get, run, toJson } from '../db.ts'
import { getState, insertAttempt, saveState } from '../repo.ts'

type LessonAttempt = Attempt & { lessonItem?: string }
export interface Receipt { id: string; before: learner.LearnerState }

/** 课堂检查在讲解之后。只有真正作答才建立检索记忆。 */
function apply(state: learner.LearnerState, a: LessonAttempt) {
  const at = new Date(a.at)
  if (!a.lessonItem) return learner.onAttempt(state, a, at).state
  const cold = !learner.hasMemory(state) && ['unseen', 'pretested', 'dropped'].includes(state.phase)
  const next = learner.onAttempt(cold ? learner.onViewed(state, at) : state, a, at).state
  if (!a.correct) next.lessonWrong = (state.lessonWrong ?? 0) + 1
  return next
}

export function recordCheck(db: Db, courseId: string, a: LessonAttempt, input: string): Receipt {
  const before = getState(db, courseId, a.pointId)!
  insertAttempt(db, courseId, a, input)
  saveState(db, apply(before, a), a.at)
  return { id: a.id, before }
}

/** 作废只撤回本题的作答。按写入顺序重放期间的其他检索，并更新它们的撤回起点。 */
export function voidAttempts(db: Db, courseId: string, receipts: Receipt[], now: string) {
  const first = receipts[0]
  if (!first) return
  const start = get<{ n: number }>(db, 'SELECT rowid AS n FROM attempts WHERE id = ? AND course_id = ?', first.id, courseId)
  if (!start) return
  let state = first.before
  const current = getState(db, courseId, state.pointId)!
  for (const r of receipts) run(db, 'DELETE FROM attempts WHERE id = ? AND course_id = ?', r.id, courseId)
  const later = all<{ data_json: string }>(db, 'SELECT data_json FROM attempts WHERE course_id = ? AND point_id = ? AND rowid > ? ORDER BY rowid', courseId, state.pointId, start.n)
  for (const row of later) {
    const a = JSON.parse(row.data_json) as LessonAttempt
    // 旧版随堂闲聊只记日志。
    if (!a.lessonItem && a.grader === 'llm') continue
    if (a.lessonItem) run(db, `UPDATE lesson_turns SET meta_json = json_set(meta_json, '$.receipt.before', json(?))
      WHERE session_id IN (SELECT id FROM lesson_sessions WHERE course_id = ?) AND json_extract(meta_json, '$.receipt.id') = ?`, toJson(state), courseId, a.id)
    state = apply(state, a)
  }
  if (current.taughtAt && current.taughtAt > (state.taughtAt ?? '')) state = learner.onTaught(state, new Date(current.taughtAt))
  if (current.lessonRetestOn && current.lessonRetestOn !== first.before.lessonRetestOn) {
    state = { ...state, lessonRetestOn: current.lessonRetestOn, phase: current.phase, streak: 0, spacedOk: false, cooldownUntil: current.cooldownUntil }
  }
  saveState(db, { ...state, examAt: current.examAt, w: current.w, costMin: current.costMin }, now)
}
