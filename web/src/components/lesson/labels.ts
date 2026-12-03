/**
 * 课堂页的小工具（纯函数，单测在 web/tests）：记忆种类、段落种类、片段精度的中文；时间格式；母题 → 答案类型；
 * 回车发的是回答还是提问；这个浏览器记的会话 id；下课卡片按记忆现值显示。
 */
import type { AnswerSpec } from '../../api/types'
import type { LessonClip, LessonFinishWritten, LessonTurn, LessonView, MemFactKind, MemPayload } from '../../api/lesson'

/** 记忆的种类，写成「老师记得你」的说法（界面上不出现「偏好」「记号」「课堂记录」这类分类名） */
export const MEMORY_KIND_LABEL: Record<string, string> = {
  lesson_log: '讲过的要点',
  preference: '你喜欢的讲法',
  notation: '你的写法',
  misconception: '上次卡住的地方',
  note: '记一笔',
  question: '你问过的',
  mastery: '做题情况',
  clip_view: '看过的片段',
}

export const FACT_KINDS: [MemFactKind, string][] = [
  ['misconception', MEMORY_KIND_LABEL.misconception],
  ['preference', MEMORY_KIND_LABEL.preference],
  ['notation', MEMORY_KIND_LABEL.notation],
  ['note', MEMORY_KIND_LABEL.note],
]

/**
 * 正文里点了一条记忆：「联系前面：第 4 课」「上次你在这里卡住过」。
 * 记忆就是这节课自己以前记下的（currentNo 和它的课号一样）：写「接着上次这节课」，不写「联系前面：第 1 课」。
 */
export function refText(kind: string, lessonNo?: number, currentNo?: number): string {
  if (kind === 'misconception') return '上次你在这里卡住过'
  if (kind === 'question') return '你问过这个'
  if (kind === 'preference' || kind === 'notation') return '照你习惯的来'
  if (lessonNo !== undefined && lessonNo === currentNo) return '接着上次这节课'
  return lessonNo !== undefined ? `联系前面：第 ${lessonNo} 课` : '联系前面'
}

/** 「大约 35 分钟」；没有时长返回 null */
export function aboutMinutes(m: number | undefined): string | null {
  return m && m > 0 ? `大约 ${Math.round(m)} 分钟` : null
}

/** 片段精度（审查 5-10：「只到集」改「整集」） */
export const PRECISION_LABEL: Record<LessonClip['precision'], string> = {
  subtitle: '按字幕定位',
  chapter: '按章节定位',
  page: '整集',
}

/**
 * 片段卡的第一行（审查 5-10）：「宋浩 · 1.3 行列式的性质」。多集的视频用这一集的标题（分 P 标题），
 * 只有一集的用视频标题；视频标题常是「线性代数基础与解法全集|长期更新|…」这种长串，放进悬停提示。
 */
export function clipHeadline(c: Pick<LessonClip, 'upName' | 'title' | 'partTitle' | 'pageCount'>): string {
  const name = c.pageCount > 1 && c.partTitle ? c.partTitle : c.title
  return [c.upName, name].filter(Boolean).join(' · ')
}

/**
 * 视频栏每一段放哪个片段（审查后补 #16）：同一集整集视频不在几段里重复推荐。
 * 每段按后端排好的顺序挑第一个「前面几段没放过」的；都放过了就记下和第几段是同一集（sameAs，从 1 数）。
 * 定位到时间的片段按起点区分（同一集的不同段落不算重复）。
 */
export function pickSegmentClips(keys: string[], segments: Record<string, LessonClip[]>): Record<string, { clip: LessonClip | null; sameAs?: number }> {
  const used = new Map<string, number>()
  const id = (c: LessonClip) => `${c.bvid}:${c.page}:${c.startSec ?? ''}`
  const out: Record<string, { clip: LessonClip | null; sameAs?: number }> = {}
  keys.forEach((k, i) => {
    const list = segments[k] ?? []
    const fresh = list.find((c) => !used.has(id(c)))
    if (fresh) {
      used.set(id(fresh), i + 1)
      out[k] = { clip: fresh }
    } else if (list.length) out[k] = { clip: null, sameAs: used.get(id(list[0])) }
    else out[k] = { clip: null }
  })
  return out
}

/** 秒 → 「12:05」或「1:02:05」 */
export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** 秒 → 「47 分钟」「40 秒」 */
export function minutes(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} 秒`
  return `${Math.round(sec / 60)} 分钟`
}

/** 片段多长（定位到时间时是起止之差，只到集时是整集） */
export function clipLength(c: LessonClip): number | null {
  if (c.startSec !== null && c.endSec !== null && c.endSec > c.startSec) return c.endSec - c.startSec
  return c.durationSec
}

/** 母题 → 答案类型（检查题卡片不下发答案，输入提示按类型给） */
const FAMILY_ANSWER_TYPE: Record<string, AnswerSpec['type']> = {
  matrix_equation: 'matrix',
  inverse_matrix: 'matrix',
  max_independent_set: 'independent_set',
  cofactor_combination: 'scalar',
  determinant: 'scalar',
  matrix_rank: 'scalar',
  // 其余（方程组通解、特征对、相关性判定、概率论各类）答案是文字，按 text 给提示（M2-I）
}

export function familyAnswerType(family: string): AnswerSpec['type'] {
  return FAMILY_ANSWER_TYPE[family] ?? 'text'
}

/** 金额：¥0.0135 → 「¥0.014」 */
export const yuan = (x: number) => `¥${x < 0.1 ? x.toFixed(3) : x.toFixed(2)}`

/** 有问题的课：后端给了 problem 就用；否则按记忆现算（同 server recapProblem：本课的易错点、本课考点最近一次做错） */
export function problemOf(lesson: LessonView, mem: MemPayload | undefined): string | undefined {
  if (lesson.problem) return lesson.problem
  if (!mem || lesson.status === 'todo') return undefined
  const mis = mem.facts.find((f) => f.kind === 'misconception' && f.lessonId === lesson.id)
  if (mis) return mis.text
  for (const pid of lesson.pointIds) {
    const m = mem.mastery.find((x) => x.pointId === pid)
    if (m && !m.lastCorrect) return `「${m.pointName}」最近一次做错了`
  }
  return undefined
}

/** 去掉公式和 Markdown 记号，给 title 属性、短标签用 */
export function plain(s: string): string {
  return s
    .replace(/\$+([^$]*)\$+/g, '$1')
    .replace(/\\[a-zA-Z]+\s*/g, '')
    .replace(/[{}*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/* ------------------------------ 回车发的是回答还是提问 ------------------------------ */

/** 一开口就是在问。「可以」不算：老师问「你能自己先试一下吗？」时，学生常答「可以，第一步…」 */
const ASK_START = /^(为什么|为啥|怎么|如何|什么是|啥是|能不能|能否|可不可以|请问|我想问|还有个问题)/

/** 一开口就是在问、或者老师没在等回答时打了问号，算提问；其余算回答 */
export function answerOrAsk(text: string, last: Pick<LessonTurn, 'text' | 'meta'> | undefined): 'answer' | 'ask' {
  const t = text.trim()
  if (!last || ASK_START.test(t)) return 'ask'
  const paras = last.text.split(/\n\s*\n/).filter((p) => p.trim())
  const tutorAsked = /[？?]/.test(paras[paras.length - 1] ?? '') || (last.meta?.options.length ?? 0) > 0
  if (/[？?]$/.test(t) && !tutorAsked) return 'ask'
  return 'answer'
}

/* ------------------------------ 这个浏览器记的会话 id ------------------------------ */

/**
 * 按「课程 + 课」记：导入的课程沿用课程包里的课 id，两门课会有同一个课 id。
 * 旧版只按课 id 记（legacySessionKey），读的时候也认，但会话的 courseId 对得上才用。
 */
export const sessionKey = (courseId: string, lessonId: string) => `ecw.lesson.session.${courseId}.${lessonId}`
export const legacySessionKey = (lessonId: string) => `ecw.lesson.session.${lessonId}`

/* ------------------------------ 下课卡片按记忆现值显示 ------------------------------ */

/**
 * 下课卡片画的是下课那一刻写下的快照；之后在「全部记忆」里改过、删过的，按 GET /memory 的现值显示：
 * 改过的换成新文字，删掉的不再显示。记忆还没取到时原样返回。
 */
export function liveWritten(w: LessonFinishWritten, mem: MemPayload | undefined): LessonFinishWritten {
  if (!mem) return w
  const log = w.log ? mem.lessonLogs.find((l) => l.id === w.log!.id) : undefined
  const facts = new Map(mem.facts.map((f) => [f.id, f]))
  const qs = new Map(mem.questions.map((q) => [q.id, q]))
  return {
    ...w,
    log: log ? { id: log.id, summary: log.summary, performance: log.performance } : null,
    facts: w.facts.flatMap((f) => {
      const m = facts.get(f.id)
      return m ? [{ id: f.id, kind: m.kind, text: m.text }] : []
    }),
    questions: w.questions.flatMap((q) => {
      const m = qs.get(q.id)
      return m ? [{ id: q.id, text: m.text }] : []
    }),
  }
}

/* ------------------------------ 「全部记忆」的条数 ------------------------------ */

/** editable：能改能删的（清空会删掉的）；total：再加上只读的做题情况和看过的片段 */
export function memoryCounts(mem: MemPayload): { editable: number; total: number } {
  const editable = mem.lessonLogs.length + mem.facts.length + mem.questions.length
  return { editable, total: editable + mem.mastery.length + (mem.clipViews?.length ?? 0) }
}
