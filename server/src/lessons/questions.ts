/** 课堂里的整题和单步题共用一个待答位置。只有 attachQuestion 在生成成功后分配新题号。 */
import { randomUUID } from 'node:crypto'
import { math, tutor } from '@exam/core'
import type { OralQuiz } from './quiz.ts'
import type { Db } from '../db.ts'
import { get } from '../db.ts'
import { ApiError } from '../errors.ts'
import { seedFor } from './common.ts'
import { matchesKey } from './gate.ts'
import { anchorLeak, answerKeys, computedOriginal, type LessonAnchor } from './anchor.ts'
import type { SegGate, StepPath } from './progress.ts'
import type { CheckCard, CheckResult, CheckState, SessionState } from './session.ts'
import type { SessionRow } from './store.ts'
import { insertLessonQuestion } from './store.ts'

export interface WholeQuestion { family: math.VariantFamilyId; seed: number; stem: string }

/** 公开题卡的种子没有意义。讲评和审稿必须取当时实际判的那份题。 */
export function checkExample(st: CheckState, state: SessionState) {
  if (st.anchor === 'original') return state.anchor && computedOriginal(state.anchor.stem)
  return st.family ? math.exampleSteps(st.family, st.seed) : undefined
}

/** 口头题有时也给了完整的数值行列式。只接单独求一个具名余子式的问法。 */
function oralCofactor(stem: string) {
  const target = /(?:求|计算)(?:元素\s*\$?a_\{\d\d\}\$?\s*的)?\s*(代数余子式\s*\$?A|余子式\s*\$?M)_\{([1-9])([1-9])\}\$?(?:\s*的值)?[。．？?]\s*(?:只填一个数[。．]?)?$/u.exec(stem)
  if (!target) return
  try {
    const matrices = math.extractLatexMatrices(stem)
    const plain = [...stem.matchAll(/\[\[(?:[\d.,+\- /]+\],\[)*[\d.,+\- /]+\]\]/g)]
    if (matrices.length + plain.length !== 1) return
    const a = matrices[0]?.rows ?? math.parseMatrixInput(plain[0][0])
    const i = Number(target[2]) - 1, j = Number(target[3]) - 1
    if (a.length < 2 || a.length > 6 || i >= a.length || j >= a.length || a.some(row => row.length !== a.length)) return
    const value = math.cofactor(a, i, j)
    return { i, j, answer: math.qs(target[1].startsWith('余') && (i + j) % 2 ? math.qNeg(value) : value) }
  } catch {
    // 含参数或非数值矩阵仍按普通概念题处理。
    return
  }
}

export function cofactorQuizKey(stem: string) {
  return oralCofactor(stem)?.answer
}

/** 单个余子式无需模型再认行列或心算。原题留在历史中，单步只展示当前问题。 */
export function cofactorQuizSteps(stem: string) {
  const q = oralCofactor(stem)
  return q && [
    { stem: '先在原题中定位元素。划去第几行、第几列？按行号、列号填写。', answers: [`${q.i + 1},${q.j + 1}`] },
    { stem: '在原题中划去上述行和列，按原题要求填写余子式的值，留意符号。', answers: [q.answer] },
  ]
}

export { concludedValues, revealsIndex, revealsKey, revealsShortTerm, stemStatesAnswer } from './leaks.ts'

export function drawQuestion(s: SessionRow<SessionState>, family: math.VariantFamilyId): WholeQuestion {
  const generator = math.variantFamily(family)!
  const used = new Set([...s.state.examples, ...s.state.checks].filter(c => c.family === family && c.seed >= 0).map(c => c.seed))
  for (const { path } of Object.values(s.state.gates ?? {})) {
    if (path?.family === family && path.seed !== undefined) used.add(path.seed)
  }
  const salt = s.state.questionSalt ??= randomUUID()
  const recent = new Set([...used].slice(-12).map(seed => generator.make(seed).stem))
  let alternative: WholeQuestion | undefined
  for (let n = 1; n <= 100; n++) {
    const seed = seedFor(salt, s.lessonId, s.state.ordinal ?? 1, 'check', s.state.checks.length + n)
    if (used.has(seed)) continue
    const v = generator.make(seed)
    const stem = v.stem
    const anchor = s.state.anchor
    if (anchor && (anchorLeak(anchor, stem) || family === anchor.family &&
      answerKeys(v.answer).some(a => math.verifyAnswer(anchor.answer, a).ok))) continue
    const question = { family, seed, stem }
    if (!recent.has(stem)) return question
    if (stem !== s.state.gates?.[s.state.plan.segments[s.segment]?.key]?.stem) alternative = question
  }
  if (alternative) return alternative
  throw new ApiError(503, '暂时没找到不同的同类题，请重试')
}

export function checkQuestion(g: SegGate, state: SessionState, input: string): CheckResult {
  const st = state.checks.find(c => c.id === g.checkId)
  const spec = g.path?.items[g.path.index]?.answer ?? (st?.anchor === 'original' ? state.anchor?.answer : st && math.variantFamily(st.family)!.make(st.seed).answer)
  if (!spec) return { source: g.source ?? 'tutor', checkId: g.checkId!, correct: matchesKey(g.answers ?? [], input, g.stem), normalized: input, expected: '' }
  const result = math.verifyAnswer(spec, input)
  const parts = !g.path && math.checkVariantParts(spec, input) || undefined
  const wrong = parts?.filter(p => !p.correct).map(p => p.label)
  const reason = parts && wrong ? `${parts.length} 问对了 ${parts.length - wrong.length} 问${wrong.length ? '，错在' + wrong.join('、') : result.ok ? '' : '，再检查填写顺序和重复项目'}。` : result.ok ? result.reason : undefined
  return { source: 'program', checkId: g.checkId!, correct: result.ok, normalized: result.normalized, expected: '', ...(reason ? { reason } : {}), ...(parts ? { parts } : {}) }
}

interface NewQuestion {
  segment: tutor.LessonSegment
  progress: SegGate
  pointId: string | null
  whole?: WholeQuestion
  original?: LessonAnchor
  variant?: boolean
  path?: StepPath
  quiz?: OralQuiz | null
}

export function attachQuestion(db: Db, s: SessionRow<SessionState>, seq: number, now: string, q: NewQuestion) {
  const item = q.path?.items[q.path.index]
  const family = q.original?.family ?? (item?.answer ? q.path!.family : q.whole?.family)
  const seed = q.original ? -1 : item?.answer ? q.path!.seed : q.whole?.seed
  const stem = item?.stem ?? q.original?.stem ?? q.whole?.stem ?? q.quiz?.stem
  if (!stem) throw new ApiError(502, '这道题没有出完整，请重试')
  const oral = item?.answers ? item : q.quiz
  const answers = oral?.answers
  const cardQuestion = !!(q.original || family)
  const id = family ? `C${s.state.checks.length + 1}` : `Q${seq}`
  const fullStem = item?.answer && q.path ? '题目条件：' + q.path.stem + '\n\n这一步只答：' + stem : stem
  let questionId = id
  if (q.original && !item) questionId = q.original.questionId
  else if (q.pointId) questionId = insertLessonQuestion(db, s.courseId, {
    lessonId: s.lessonId, sessionId: s.id, pointId: q.pointId, stem: fullStem, reference: null,
  }, now).id
  const { wrong = 0, streak = 0, required = 1 } = q.progress
  const gate: SegGate = {
    status: q.progress.status === 'remedy' || item ? 'remedy' : 'waiting', kind: family ? 'card' : 'chat',
    checkId: id, questionId, pointId: q.pointId, stem, wrong, streak, required,
    source: q.original?.rubric ? 'tutor' : cardQuestion ? 'program' : oral?.source ?? 'tutor',
    ...(oral?.checkedCalculation ? { checkedCalculation: oral.checkedCalculation } : {}),
    beforeItem: { wrong, streak, required }, hints: 0, ...(answers ? { answers } : {}), ...(q.path ? { path: q.path } : {}),
  }
  let card: CheckCard | undefined
  if (cardQuestion && seed !== undefined) {
    const anchor = q.original ? 'original' : q.variant ? 'variant' : undefined
    const check: CheckState = { id, segmentKey: q.segment.key, family: family ?? '', seed, pointId: q.pointId, turnSeq: seq, answers: 0, ...(anchor ? { anchor } : {}), ...(item ? { step: q.path!.index } : {}) }
    s.state.checks.push(check)
    if (family) card = { checkId: id, family, label: math.variantFamily(family)!.label, seed, stem: fullStem, segmentKey: q.segment.key, pointId: q.pointId,
      ...(anchor ? { anchor } : {}), ...(q.original ? { inputKind: q.original.answer.type } : {}),
      questionId: questionId ?? id, ...(item ? { step: { index: q.path!.index + 1, total: q.path!.items.length }, inputKind: item.answer!.type } : {}) }
  }
  return { gate, card }
}

export function unseenQuestion(db: Db, courseId: string, sessionId: string, g: SegGate, card?: CheckState): boolean {
  if (g.path || g.itemWrong || !g.questionId) return false
  const practiceId = card && card.anchor !== 'original' ? `variant:${card.family}:${card.seed}` : g.questionId
  if (get(db, 'SELECT 1 FROM attempts WHERE course_id=? AND question_id IN (?,?) LIMIT 1', courseId, g.questionId, practiceId)) return false
  if (g.kind === 'chat') return !get(db, 'SELECT 1 FROM lesson_questions WHERE course_id=? AND stem=? AND id<>? LIMIT 1', courseId, g.stem ?? '', g.questionId)
  return !get(db, `SELECT 1 FROM lesson_turns t JOIN lesson_sessions s ON s.id=t.session_id
    WHERE s.course_id=? AND t.role='tutor' AND json_extract(t.meta_json,'$.check.stem')=?
    AND (s.id<>? OR json_extract(t.meta_json,'$.check.checkId')<>?) LIMIT 1`, courseId, g.stem ?? '', sessionId, g.checkId!)
}
