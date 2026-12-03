/**
 * 建课页、资料页、首页共用的文字和小算法（不含组件）。
 */
import type { Base, Job, JobStep, PlanAction, PlanItem, Source, SourceKind, SourceRole } from '../../api'
import { type LearnMode, link } from '../../lib/router'
import { isUsablePaper } from './student'

export * from './student'

export const ROLE_LABEL: Record<SourceRole, string> = {
  past_paper: '往年卷',
  slides: '课件',
  outline: '老师划的重点',
  exercises: '习题',
  textbook: '教材',
  notes: '笔记',
}

export const roleOf = (s: Source): SourceRole => s.role ?? 'notes'

export const KIND_LABEL: Record<SourceKind, string> = {
  docx: 'Word',
  pptx: 'PPT',
  pdf: 'PDF',
  txt: '文本',
  md: 'Markdown',
  image: '图片',
  legacy_office: '旧版',
  unsupported: '不支持',
}

/** 文件选择框接受的扩展名（后端不认识的也收，只是带 warning） */
export const ACCEPT = '.docx,.pptx,.pdf,.txt,.md,.png,.jpg,.jpeg,.webp,.doc,.ppt,.wps,.dps,.rtf'

/** 各档基础怎么开始（建课、导入课程包、课程页头改基础时显示） */
export const BASE_ENTRY: Record<Base, string> = {
  zero: '从第 1 课讲起',
  some: '先做题，不会再讲',
  reviewed: '直接刷题查漏洞',
}

export const BASES: { id: Base; label: string; entry: string }[] = [
  { id: 'zero', label: '0 基础', entry: BASE_ENTRY.zero },
  { id: 'some', label: '学过一点', entry: BASE_ENTRY.some },
  { id: 'reviewed', label: '复习过', entry: BASE_ENTRY.reviewed },
]

/**
 * 计划项的动作 → 文字、去哪（首页、计划页共用这一份）。
 * teach 去课堂上讲这个考点的那节课（to: 'lesson'），其余去练习页的对应模式。
 * interleave / prereq / mock 现在的排程不会产生；prereq 回到讲这个考点的课（课里的开场回顾会列出前置课）。
 */
export const ACTION: Record<PlanAction, { label: string; mode: LearnMode; to: 'lesson' | 'learn' | 'firstSteps' }> = {
  pretest: { label: '先试一题', mode: 'pretest', to: 'learn' },
  teach: { label: '上课', mode: 'teach', to: 'lesson' },
  practice: { label: '练习', mode: 'practice', to: 'learn' },
  review: { label: '复习', mode: 'review', to: 'learn' },
  first_steps: { label: '速览', mode: 'review', to: 'firstSteps' },
  interleave: { label: '穿插练习', mode: 'practice', to: 'learn' },
  prereq: { label: '补前置课', mode: 'teach', to: 'lesson' },
  mock: { label: '模拟', mode: 'practice', to: 'learn' },
}

/**
 * 计划项的链接：上课去那节课（计划项自带 lessonId 就用它，否则用课程表推出来的 lessonId；都没有就去课堂页），其余去练习页。
 */
export function planItemHref(item: Pick<PlanItem, 'courseId' | 'pointId' | 'action'> & { lessonId?: string | null }, lessonId?: string): string {
  const a = ACTION[item.action] ?? { label: item.action, mode: 'practice', to: 'learn' }
  if (a.to === 'firstSteps') return link.firstSteps(item.courseId)
  if (a.to === 'lesson') {
    const l = item.lessonId || lessonId
    return link.lesson(item.courseId, l ? { l } : undefined)
  }
  return link.learn(item.courseId, { point: item.pointId, mode: a.mode })
}

/**
 * 同一考点当天第二次起的练习 / 复习（排程故意隔开几小时再练一遍）：首页、计划页写「隔一会儿再练一遍」。
 * 按计划项的顺序算，返回和 items 一一对应的标记。
 */
export function repeatFlags(items: Pick<PlanItem, 'courseId' | 'pointId' | 'action'>[]): boolean[] {
  const seen = new Set<string>()
  return items.map((x) => {
    const k = `${x.courseId}\u0000${x.pointId}`
    const again = (x.action === 'practice' || x.action === 'review') && seen.has(k)
    seen.add(k)
    return again
  })
}

/**
 * 「上课」项写「上课」还是「接着上课」（审查 5-9 之后：没上完的课状态是 doing）。
 * status 从课程表摘要里按课 id 找；找不到就当没上过。
 */
export function lessonActionLabel(base: string, status: string | undefined): string {
  return status === 'doing' ? '接着上课' : base
}

export const REPEAT_LABEL = '隔一会儿再练一遍'
export const REPEAT_HINT = '隔开几个小时再练一遍，比连着练记得牢'

/** 长文件名取头尾（区分「…(1-A).docx」「…(1-B).docx」靠的是结尾） */
export function middleTruncate(s: string, max = 30): string {
  if (s.length <= max) return s
  const tail = Math.ceil((max - 1) * 0.5)
  return `${s.slice(0, max - 1 - tail)}…${s.slice(-tail)}`
}

/** 「2023-2024学年第一学期」→「2023–2024」 */
export function shortTerm(term?: string): string | undefined {
  if (!term) return undefined
  const m = /(\d{4})\s*[-－～~—–至]\s*(\d{4})/.exec(term)
  return m ? `${m[1]}–${m[2]}` : term
}

/** 一份往年卷的简称：「2023–2024 1-A」，读不出卷头就用文件名 */
export function paperLabel(s: Source): string {
  const t = shortTerm(s.header?.term)
  const parts = [t, s.header?.paperCode].filter(Boolean)
  return parts.length ? parts.join(' ') : middleTruncate(s.fileName.replace(/\.[^.]+$/, ''), 24)
}

/* ---------------------- 从往年卷卷头读到的考试信息 ---------------------- */

export interface InferredRow {
  key: string
  label: string
  value: string
  /** 出处（哪份卷）；没读到时说明按默认 */
  src: string
}

function mode<T>(vals: { v: T; s: Source }[]): { v: T; s: Source[] } | null {
  const m = new Map<T, Source[]>()
  for (const x of vals) m.set(x.v, [...(m.get(x.v) ?? []), x.s])
  let best: { v: T; s: Source[] } | null = null
  for (const [v, s] of m) if (!best || s.length > best.s.length) best = { v, s }
  return best
}

function srcOf(list: Source[], n: number): string {
  if (list.length === n && n > 1) return `${n} 套卷子上都这么写`
  const labels = [...new Set(list.map(paperLabel))]
  const names = labels.slice(0, 2).join('、')
  return labels.length > 2 ? `${names} 等 ${list.length} 套卷子上写的` : `${names} 卷子上写的`
}

/** 和后端 examInfo 的规则一致：取众数，读不出来用默认值（闭卷笔试、总分 100） */
export function inferExam(sources: Source[]): InferredRow[] {
  const papers = sources.filter(isUsablePaper)
  const pick = <T,>(get: (s: Source) => T | undefined) =>
    mode(papers.flatMap((s) => {
      const v = get(s)
      return v === undefined || v === null || v === '' ? [] : [{ v, s }]
    }))
  const n = papers.length
  const rows: InferredRow[] = []
  const school = pick((s) => s.header?.school)
  if (school) rows.push({ key: 'school', label: '学校', value: school.v, src: srcOf(school.s, n) })
  const form = pick((s) => s.header?.form)
  rows.push(form ? { key: 'form', label: '考试形式', value: form.v, src: srcOf(form.s, n) } : { key: 'form', label: '考试形式', value: '闭卷笔试', src: '卷子上没写，先这么算' })
  const minutes = pick((s) => s.header?.minutes)
  rows.push(minutes ? { key: 'minutes', label: '考试时长', value: `${minutes.v} 分钟`, src: srcOf(minutes.s, n) } : { key: 'minutes', label: '考试时长', value: '—', src: '卷子上没写' })
  const total = pick((s) => s.header?.totalScore)
  rows.push(total ? { key: 'total', label: '卷面总分', value: `${total.v} 分`, src: srcOf(total.s, n) } : { key: 'total', label: '卷面总分', value: '100 分', src: '卷子上没写，先这么算' })
  rows.push({
    key: 'papers',
    label: '往年卷',
    value: n ? `${n} 套` : '还没有',
    src: n ? papers.map(paperLabel).join('、') : '',
  })
  return rows
}

/* ---------------------- 分析任务 ---------------------- */

export const JOB_STATUS: Record<Job['status'], string> = {
  queued: '马上开始',
  running: '进行中',
  done: '做完了',
  failed: '没做完',
  canceled: '停下了',
}

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {})

/** 步骤的人话名字（按 key 取，旧任务存的老名字也换掉） */
const STEP_NAME: Record<string, string> = { merge: '找出考点', stats: '算出哪些必考' }

/**
 * 步骤名：读卷子的一步写「读卷子（1/3）2023–2024 1-A」，读出卷子前用文件名（头尾）。
 * nth / of：这是第几份、一共几份卷子（不传就不写）。
 */
export function stepTitle(st: JobStep, nth?: number, of?: number): string {
  if (st.key.startsWith('extract:')) {
    const r = obj(st.result)
    const year = typeof r.year === 'string' ? shortTerm(r.year) : undefined
    const code = typeof r.code === 'string' ? r.code : undefined
    const head = nth && of && of > 1 ? `读卷子（${nth}/${of}）` : '读卷子'
    if (year || code) return `${head} ${[year, code].filter(Boolean).join(' ')}`
    const file = st.label.replace(/^(?:提取题目|读卷子)[：:]\s*/, '')
    return `${head} ${middleTruncate(file.replace(/\.[^.]+$/, ''), 26)}`
  }
  return st.key === 'stats' && st.label === '归并知识点和分层' ? st.label : STEP_NAME[st.key] ?? st.label
}

/** 步骤结果的一句话（右侧灰字）；跳过的原因、失败的错误另外显示 */
export function stepSummary(st: JobStep): string | null {
  if (st.status !== 'done') return null
  const r = obj(st.result)
  if (st.key.startsWith('material:')) {
    const count = num(r.exercises)
    return count === undefined ? null : `${count} 道习题`
  }
  if (st.key.startsWith('extract:')) {
    const q = num(r.questions)
    const sc = obj(r.scoreCheck)
    const parts: string[] = []
    if (q !== undefined) parts.push(`${q} 道题`)
    if (sc.ok === false && num(sc.actual) !== undefined && num(sc.expected) !== undefined) parts.push(`读出 ${sc.actual}/${sc.expected} 分`)
    return parts.join(' · ') || null
  }
  if (st.key === 'merge') {
    const batches = num(r.batches)
    if (batches === 0) return '没有新题'
    const a = num(r.assigned)
    const p = num(r.newPoints)
    return [a !== undefined ? `${a} 道题分好了` : '', p ? `新找到 ${p} 个考点` : ''].filter(Boolean).join(' · ') || null
  }
  if (st.key === 'stats') {
    const p = num(r.points)
    const t = obj(r.tiers)
    const parts: string[] = []
    if (p !== undefined) parts.push(`${p} 个考点`)
    if (num(t.must)) parts.push(`必考 ${t.must}`)
    if (num(t.key)) parts.push(`重点 ${t.key}`)
    return parts.join(' · ') || null
  }
  return null
}

/** 跳过的原因 */
export function stepReason(st: JobStep): string | null {
  if (st.status !== 'skipped') return null
  const r = obj(st.result)
  return typeof r.reason === 'string' ? r.reason : null
}

