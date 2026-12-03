/**
 * 分析结果的「生效视图」：基础层（模型 / 课程包）+ 学生修正覆盖层 → 学生看到的考点。
 * 以及掌握度同步、70% 分数集中度、从卷头推断考试信息。
 */
import { extract, ingest, learner, llm, tutor } from '@exam/core'
import type { AnalysisBasis, ExamHeader, ExamPoint, LlmClient, Override, Paper, Question, SourceRole, Tier } from '@exam/core'
import { type Db, tx } from './db.ts'
import { deletePlan, getSyllabus, newId, saveSyllabus } from './lessons/store.ts'
import {
  type Course, type SourceInfo, analysisBasis, analysisSourceStamp, getCourse, getPages, hasPaper, listOverrides, listSources,
  getMeta, loadAssignment, loadBasePoints, loadExercises, loadPapers, loadStates, readAnalysis, saveState, setMeta,
} from './repo.ts'

export interface EffectiveView {
  /** 兼容练习、错题和讲解入口，含卷子和资料习题。 */
  papers: Paper[]
  examPapers: Paper[]
  basis: AnalysisBasis | null
  points: ExamPoint[]
  /** questionId → pointId（已应用修正） */
  assignment: Record<string, string>
}

const TIER_ORDER: Record<Tier, number> = { must: 0, key: 1, low: 2, none: 3 }

/** 计算生效视图，应用学生修正，再按这次分析的依据重算。 */
export function effectiveView(db: Db, courseId: string, papers?: Paper[], basis = analysisBasis(db, courseId)): EffectiveView {
  return computeView({
    exams: papers ?? loadPapers(db, courseId),
    exercises: loadExercises(db, courseId),
    basePoints: loadBasePoints(db, courseId),
    baseAssignment: loadAssignment(db, courseId),
    overrides: listOverrides(db, courseId).map((o) => o.op),
    sourceRoles: new Map(listSources(db, courseId).map((s) => [s.id, s.role])),
    basis,
  })
}

export interface ViewInput {
  exams: Paper[]
  exercises: Paper[]
  basePoints: ExamPoint[]
  baseAssignment: Record<string, string>
  overrides: Override[]
  /** 本地资料 id → 类型（课程包导入的考点，出处指向本地没有的资料时照样认） */
  sourceRoles: Map<string, SourceRole | undefined>
  basis: AnalysisBasis | null
}

/** 这条资料出处还算不算：资料还在、类型没改；课程包来的考点指向本地没有的资料时也算 */
export function liveMaterialRefs(p: Pick<ExamPoint, 'materialRefs' | 'origin'>, sourceRoles: Map<string, SourceRole | undefined>) {
  return p.materialRefs?.filter((r) => sourceRoles.get(r.sourceId) === r.role || (p.origin === 'pack' && !sourceRoles.has(r.sourceId)))
}

/** 生效视图的纯计算部分（课程包导入前预览也用它，和导入后学生看到的一致） */
export function computeView(x: ViewInput): EffectiveView {
  const { exams, exercises, basis } = x
  const questionSets = [...exercises, ...exams]
  const examIds = new Set(exams.flatMap((p) => p.questions.map((q) => q.id)))
  const exerciseById = new Map(exercises.flatMap((p) => p.questions.map((q) => [q.id, q] as const)))
  const liveQuestion = (id: string) => exerciseById.has(id) || (basis !== 'materials' && examIds.has(id))
  const base = x.basePoints.flatMap((p) => {
    const refs = liveMaterialRefs(p, x.sourceRoles)
    const questionIds = p.questionIds.filter(liveQuestion)
    const withExercises = questionIds.some((id) => exerciseById.has(id))
    if (basis === 'materials' && !refs?.length && !withExercises && p.origin === 'model') return []
    if (basis === 'papers' && p.fromMaterials && !questionIds.length) return []
    const flag = refs?.some((r) => r.signal === 'exclude') ? 'exclude' : refs?.some((r) => r.signal === 'must') ? 'must' : p.outlineFlag
    return [{
      ...p,
      outlineFlag: flag,
      questionIds,
      ...(refs ? {
        materialRefs: refs,
        slideRefs: refs.filter((r) => r.role === 'slides' || r.role === 'textbook').map(({ sourceId, page }) => ({ sourceId, page })),
      } : {}),
    }]
  })
  const livePoints = new Set(base.map((p) => p.id))
  const asg = Object.fromEntries(Object.entries(x.baseAssignment).filter(([qid, pid]) => liveQuestion(qid) && livePoints.has(pid)))
  const result = extract.applyOverrides(base, asg, x.overrides, exams, {}, basis === 'materials'
    ? (points) => points.map((p) => {
        const questions = p.questionIds.flatMap((id) => exerciseById.get(id) ?? [])
        return {
          ...p,
          stats: { papersHit: 0, papersTotal: 0, avgScorePerPaper: 0, totalScore: 0, responseTypes: [...new Set(questions.map((q) => q.response))] },
          tier: extract.materialTier(p.materialRefs ?? [], questions.length),
        }
      })
    : undefined)
  return {
    papers: basis === 'materials' ? exercises : questionSets,
    examPapers: basis === 'materials' ? [] : exams,
    basis,
    points: basis === 'materials' ? extract.weightMaterialPoints(result.points) : result.points,
    assignment: result.assignment,
  }
}

/** 展示顺序：分层，然后每卷平均分值从高到低 */
export function sortPoints(points: ExamPoint[]): ExamPoint[] {
  return [...points].sort(
    (a, b) =>
      TIER_ORDER[a.tier] - TIER_ORDER[b.tier] ||
      (b.priorityWeight ?? 0) - (a.priorityWeight ?? 0) ||
      b.stats.avgScorePerPaper - a.stats.avgScorePerPaper ||
      b.stats.papersHit - a.stats.papersHit ||
      a.name.localeCompare(b.name, 'zh'),
  )
}

/** 「这门课 70% 的分集中在这 k 个考点」：按往年合计分值从高到低累加，到 share 为止 */
export function coverage(points: ExamPoint[], share = 0.7): { share: number; points: number; pointIds: string[]; totalScore: number } {
  const list = points.filter((p) => p.tier !== 'none' && p.stats.totalScore > 0).sort((a, b) => b.stats.totalScore - a.stats.totalScore)
  const total = list.reduce((s, p) => s + p.stats.totalScore, 0)
  const ids: string[] = []
  let acc = 0
  for (const p of list) {
    if (total > 0 && acc >= share * total - 1e-9) break
    acc += p.stats.totalScore
    ids.push(p.id)
  }
  return { share, points: ids.length, pointIds: ids, totalScore: Math.round(total * 100) / 100 }
}

/** 题目出处：同一道题可能出现在多套卷 */
export interface QuestionRef {
  id: string
  paperId: string
  year?: string
  code?: string
  section: string
  no: number
  score: number
  response: Question['response']
  displayType: string
  stem: string
  options?: string[]
  unreviewed?: true
  sourceRole?: 'exercises'
}

export function questionRefs(papers: Paper[]): Map<string, QuestionRef[]> {
  const out = new Map<string, QuestionRef[]>()
  for (const p of papers) {
    for (const q of p.questions) {
      const ref: QuestionRef = {
        id: q.id,
        paperId: p.id,
        section: q.section,
        no: q.no,
        score: q.score,
        response: q.response,
        displayType: q.displayType,
        stem: q.stem,
      }
      if (p.year) ref.year = p.year
      if (p.code) ref.code = p.code
      if (p.sourceRole) ref.sourceRole = p.sourceRole
      if (q.options) ref.options = q.options
      if (q.unreviewed) ref.unreviewed = true
      const list = out.get(q.id) ?? []
      list.push(ref)
      out.set(q.id, list)
    }
  }
  return out
}

/**
 * 题目自带的答案（课程包、示例课里人工写好或程序核过的；不是 AI 配的）：有就返回答案原文（Markdown + $LaTeX$）。
 * 「看答案和思路」、自测单典型题、错题本助教、模拟卷判分没接 AI 时都用它。
 */
export function givenAnswer(q: Pick<Question, 'answer'>): string | null {
  const a = q.answer
  if (!a || !a.content.trim() || !['teacher', 'textbook', 'code_verified'].includes(a.source)) return null
  return a.content.trim()
}

/**
 * 题目出处（课堂摘录、助教、答案和思路、自测单都用它）：往年卷「2024-2025 卷 · 三、计算题 · 10 分」；
 * 资料里的习题没有年份和分值，写「资料里的习题」（不能说成往年卷，也不带「0 分」）。
 */
export function questionSource(paper: Pick<Paper, 'year' | 'sourceRole'>, q: Pick<Question, 'section' | 'score'>): string {
  if (paper.sourceRole === 'exercises') return '资料里的习题'
  return `${paper.year ? `${paper.year} 卷` : '往年卷'} · ${q.section} · ${q.score} 分`
}

/* ============================== 考试信息推断 ============================== */

function mode<T>(xs: (T | undefined)[]): T | undefined {
  const cnt = new Map<T, number>()
  for (const x of xs) if (x !== undefined && x !== null && x !== '') cnt.set(x, (cnt.get(x) ?? 0) + 1)
  let best: T | undefined
  let n = 0
  for (const [k, v] of cnt) if (v > n) [best, n] = [k, v]
  return best
}

export interface ExamInfo {
  form: string
  minutes: number | null
  totalScore: number
  school?: string
  /** 每项是从卷头读出来的还是默认值 */
  inferred: { form: boolean; minutes: boolean; totalScore: boolean }
}

/** 考试形式、时长、总分：读往年卷卷头（取众数），读不出来用默认值（闭卷笔试、总分 100） */
export function examInfo(papers: Paper[]): ExamInfo {
  papers = papers.filter((p) => p.sourceRole !== 'exercises')
  const headers: ExamHeader[] = papers.map((p) => p.header)
  const form = mode(headers.map((h) => h.form))
  const minutes = mode(headers.map((h) => h.minutes))
  const total = mode(papers.map((p) => p.header.totalScore ?? p.scoreCheck.expected ?? undefined))
  const school = mode(headers.map((h) => h.school))
  const info: ExamInfo = {
    form: form ?? '闭卷笔试',
    minutes: minutes ?? null,
    totalScore: total ?? 100,
    inferred: { form: form !== undefined, minutes: minutes !== undefined, totalScore: total !== undefined },
  }
  if (school) info.school = school
  return info
}

/* ============================== 掌握度同步 ============================== */

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 本地日期 YYYY-MM-DD */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 考试日期：没填（还不知道）就按建课后两周排 */
export function examAtOf(c: Course): string {
  if (c.examAt) return c.examAt
  const d = new Date(c.createdAt)
  d.setDate(d.getDate() + 14)
  return localDate(d)
}

/** 考点的排程权重 w：按往年卷分值或按资料分层；排除的考点权重为 0 */
export function weightOf(p: ExamPoint): number {
  return p.tier === 'none' ? 0 : p.priorityWeight ?? p.stats.avgScorePerPaper
}

const median = (xs: number[]): number => {
  const ws = [...xs].sort((a, b) => a - b)
  const mid = ws.length >> 1
  return ws.length % 2 ? ws[mid] : (ws[mid - 1] + ws[mid]) / 2
}

/**
 * 生效考点的排程权重（考点 id → w）：按 weightOf；还考、但权重是 0 的（学生自己加的、考后回忆新加的，往年卷里没有，
 * 分值算出来是 0）按同层考点的中位数兜底，同层没有就用所有还考考点的中位数，都没有按 1。
 * 不兜底的话这些考点增益永远是 0，计划（含转补考后）永远不排它们。
 */
export function weightsOf(points: ExamPoint[]): Map<string, number> {
  const raw = new Map(points.map((p) => [p.id, weightOf(p)]))
  const live = points.filter((p) => p.tier !== 'none' && raw.get(p.id)! > 0)
  const all = live.length ? median(live.map((p) => raw.get(p.id)!)) : 1
  const byTier = new Map<string, number>()
  for (const t of ['must', 'key', 'low'] as const) {
    const ws = live.filter((p) => p.tier === t).map((p) => raw.get(p.id)!)
    byTier.set(t, ws.length ? median(ws) : all)
  }
  return new Map(points.map((p) => [p.id, p.tier !== 'none' && raw.get(p.id)! <= 0 ? byTier.get(p.tier)! : raw.get(p.id)!]))
}

/**
 * 让掌握度表和生效考点对齐：新考点建初始状态；已有状态只更新 w / 考试时间（不动记忆）；
 * 基础改了时，还没学过的考点按新基础重建。已不存在的考点（被合并掉）的状态保留，但不参与排程。
 */
export function syncMastery(db: Db, courseId: string, at: string, view?: EffectiveView): { created: number; updated: number } {
  const course = getCourse(db, courseId)
  if (!course) return { created: 0, updated: 0 }
  const v = view ?? effectiveView(db, courseId)
  const examAt = examAtOf(course)
  const states = new Map(loadStates(db, courseId).map((s) => [s.pointId, s]))
  let created = 0
  let updated = 0
  const weights = weightsOf(v.points)
  tx(db, () => {
    for (const p of v.points) {
      const w = weights.get(p.id) ?? 0
      const s = states.get(p.id)
      if (!s) {
        saveState(db, learner.initMastery({ pointId: p.id, courseId, w, examAt, base: course.base }), at)
        created++
        continue
      }
      if (s.phase === 'unseen' && (s.base ?? course.base) !== course.base) {
        saveState(db, learner.initMastery({ pointId: p.id, courseId, w, examAt, base: course.base }), at)
        updated++
      } else if (s.w !== w || s.examAt !== examAt) {
        saveState(db, { ...s, w, examAt }, at)
        updated++
      }
    }
  })
  return { created, updated }
}

/** 生效考点对应的掌握度状态（被合并掉的考点不算） */
export function activeStates(db: Db, courseId: string, view?: EffectiveView): learner.LearnerState[] {
  const v = view ?? effectiveView(db, courseId)
  const ids = new Set(v.points.map((p) => p.id))
  return loadStates(db, courseId).filter((s) => ids.has(s.pointId))
}

/* ============================== 分析前的报价 ============================== */

export interface AnalyzeQuote {
  /** 这次要读的往年卷份数（已经读过、没改过的不算） */
  papers: number
  /** 预计花费（元，偏高估算；同样的卷子分析过会走缓存，实际更少） */
  expectedYuan: number
  /** 预计用时（秒） */
  seconds: number
  /** 要不要调模型（没有要读的卷子、也没有没归类的题时不用） */
  needsModel: boolean
  basis: AnalysisBasis | null
  materials: number
  exercises: number
}

// 估算系数（2026-12 用 deepseek-flash 实测：一套线代卷约 1300 个字 token，输入 ≈ 1050 + 字数，输出 ≈ 1.6 × 字数；
// 每套卷约 16 道题，归并考点输入 ≈ 800 + 90 × 题数、输出 ≈ 14 × 题数；排课程表另算一次）。输出约每秒 220 token。
const QUESTIONS_PER_PAPER = 16
/** 照片和扫描页还没识别时，按每页这么多 token 估 */
const TOKENS_PER_UNREAD_PAGE = 900
const OUTPUT_PER_SECOND = 220

/** 单价：固定一个价，或按这次请求的输入 token 取（有些服务商按输入长度分档计价） */
export type QuotePrice = llm.ModelPrice | ((inputTokens: number) => llm.ModelPrice)

function call(price: QuotePrice, input: number, output: number): { yuan: number; seconds: number } {
  const p = typeof price === 'function' ? price(input) : price
  return { yuan: llm.costYuan({ promptTokens: input, completionTokens: output }, p), seconds: 1.5 + output / OUTPUT_PER_SECOND }
}

export const usableSource = (s: SourceInfo) => s.pageCount > 0 && s.kind !== 'unsupported' && s.kind !== 'legacy_office'

/** 分析和报价共用选材规则。旧课程包可能只有卷面题，没有本地原件。 */
export function analysisInputs(db: Db, courseId: string, reextract = false) {
  const sources = listSources(db, courseId).filter(usableSource)
  const exams = loadPapers(db, courseId)
  const past = sources.filter((s) => s.role === 'past_paper')
  const basis: AnalysisBasis | null = past.length || exams.length ? 'papers' : sources.length ? 'materials' : null
  const stamp = analysisSourceStamp(db, courseId)
  const outlineStamp = analysisSourceStamp(db, courseId, 'outline')
  const previous = readAnalysis(db, courseId)
  const changed = reextract || previous?.sourceStamp !== stamp || previous.basis !== basis
  const papers = past.filter((s) => !s.visionTextOnly && (reextract || s.visionDirty || !hasPaper(db, courseId, s.id)))
  const extras = sources.filter((s) => s.role === 'slides' || s.role === 'textbook' || s.role === 'exercises'
    || (basis === 'materials' && s.role !== 'past_paper'))
  // 首次读卷时，已有卷子归并步骤会读划重点。以后改了划重点可单独更新标记。
  if (basis === 'papers' && (previous ? previous.outlineStamp !== outlineStamp : !papers.length)) {
    extras.push(...sources.filter((s) => s.role === 'outline'))
  }
  const unassigned = loadAssignment(db, courseId)
  const pendingQuestions = exams.reduce((n, p) => n + p.questions.filter((q) => !(q.id in unassigned)).length, 0)
  return { basis, stamp, outlineStamp, papers, extras: changed ? extras : [], pendingQuestions }
}

/** 单份有多章时沿原文页序；分章文件优先按文件名里的明确章号排。 */
export function syllabusChapters(db: Db, courseId: string) {
  const sources = listSources(db, courseId).filter((s) => usableSource(s) && (s.role === 'slides' || s.role === 'textbook'))
  sources.sort((a, b) => (ingest.chapterNumber(a.fileName) ?? Infinity) - (ingest.chapterNumber(b.fileName) ?? Infinity))
  return sources.flatMap((s) => ingest.materialChapters(s.fileName, getPages(db, courseId, s.id))
    .map((c) => ({ ...c, sourceId: s.id })))
}

/** 分析任务排课时，把原章节顺序及能定位的知识点带给原有排课模型。 */
export async function scheduleFromMaterials(
  db: Db, courseId: string, at: string, getModel: () => LlmClient | null,
): Promise<{ status: 'done' | 'skipped'; result: unknown }> {
  const course = getCourse(db, courseId)
  const view = effectiveView(db, courseId)
  const points = view.points.filter((p) => p.tier !== 'none')
  if (!course || !points.length) return { status: 'skipped', result: { reason: '没有可排课的知识点' } }
  const old = getSyllabus(db, courseId)
  const hash = tutor.pointsHash(points)
  const stamp = analysisSourceStamp(db, courseId)
  const stampKey = `syllabus-sources:${courseId}`
  if (old?.pointsHash === hash && getMeta(db, stampKey) === `${old.updatedAt}:${stamp}`) {
    return { status: 'skipped', result: { reason: '课程表已经排好了', lessons: tutor.syllabusLessons(old.syllabus).length } }
  }
  const model = getModel()
  if (!model) return { status: 'skipped', result: { reason: '还没接上 AI，接上后可以排课程表' } }
  const chapters = syllabusChapters(db, courseId)
  const ranks = new Map<string, number>()
  for (const point of points) {
    for (const ref of point.slideRefs) {
      const rank = chapters.findLastIndex((ch) => ch.sourceId === ref.sourceId && ch.page <= ref.page)
      if (rank >= 0) ranks.set(point.id, Math.min(ranks.get(point.id) ?? rank, rank))
    }
  }
  const stems = new Map<string, string[]>()
  for (const paper of [...view.examPapers, ...view.papers.filter((p) => p.sourceRole)]) {
    for (const q of paper.questions) {
      const pointId = view.assignment[q.id]
      if (!pointId) continue
      const list = stems.get(pointId) ?? []
      if (list.length < 2 && !list.includes(q.stem)) stems.set(pointId, [...list, q.stem])
    }
  }
  const input: tutor.SyllabusInput = {
    courseName: course.name,
    base: course.base,
    slideTitles: chapters.map((ch) => ch.title),
    points: points.map((p) => ({
      id: p.id, name: p.name, aliases: p.aliases, tier: p.tier,
      papersHit: p.stats.papersHit, papersTotal: p.stats.papersTotal, avgScore: p.stats.avgScorePerPaper,
      responseTypes: p.stats.responseTypes,
      stems: stems.get(p.id) ?? [],
    })),
  }
  const outline = listSources(db, courseId).find((s) => s.role === 'outline')
  if (outline) input.outlineText = getPages(db, courseId, outline.id).filter((p) => !p.garbled).map((p) => p.text).join('\n').slice(0, 2000)
  const { user, pointRefs } = tutor.buildSyllabusUser(input)
  const locate = [...pointRefs].flatMap(([ref, id]) => ranks.has(id) ? [`${ref} → ${ranks.get(id)! + 1}`] : [])
  const catalogue = chapters.slice(0, 60).map((ch, i) => `${i + 1}. ${tutor.sanitizeMaterial(ch.title, 60)}`).join('\n')
  const material = view.basis === 'materials'
  const prompt = material ? user.replace(/没有往年卷｜每卷约 [^｜]+ 分｜/g, '按资料分层｜').replaceAll('｜常考｜', '｜重点｜').replaceAll('｜考过｜', '｜了解｜') : user
  const { data } = await model.chatJson({
    step: tutor.SYLLABUS_STEP,
    promptVersion: `${tutor.SYLLABUS_VERSION}-materials-1`,
    system: `${tutor.SYLLABUS_SYSTEM}\n有原章节目录时按目录先后排课，同一章内照顾前置关系。没有往年卷时用资料里的分层和内容安排课。课名及目标用中文。`,
    user: `${prompt}\n## 原资料章节顺序\n${catalogue || '未读到目录'}\n知识点所在章节：${locate.join('、') || '未定位'}`,
    validate: tutor.makeSyllabusValidator(input, pointRefs),
    temperature: 0.3,
    maxTokens: 8000,
  })
  const positions = new Map(data.chapters.flatMap((ch) => ch.lessons).map((l, i) => [l, i]))
  const chapterRank = (ch: tutor.SyllabusDraft['chapters'][number]) =>
    Math.min(...ch.lessons.flatMap((l) => l.pointIds.map((id) => ranks.get(id) ?? Infinity)))
  const ranked = data.chapters.filter((ch) => Number.isFinite(chapterRank(ch))).sort((a, b) => chapterRank(a) - chapterRank(b))
  let nextChapter = 0
  data.chapters = data.chapters.map((ch) => Number.isFinite(chapterRank(ch)) ? ranked[nextChapter++] : ch)
  const indices = new Map(data.chapters.flatMap((ch) => ch.lessons).map((l, i) => [positions.get(l)!, i]))
  for (const lesson of data.chapters.flatMap((ch) => ch.lessons)) {
    lesson.prereqIdx = lesson.prereqIdx.map((i) => indices.get(i)!)
  }
  const next = tutor.finalizeSyllabus(data, old?.syllabus ?? null, () => newId('les_'))
  const nextLessons = tutor.syllabusLessons(next)
  tx(db, () => {
    saveSyllabus(db, courseId, next, hash, 'model', at)
    setMeta(db, stampKey, `${at}:${stamp}`)
    const byId = new Map(nextLessons.map((l) => [l.id, l]))
    if (old) for (const lesson of tutor.syllabusLessons(old.syllabus)) {
      const current = byId.get(lesson.id)
      if (!current || current.title !== lesson.title || current.pointIds.join() !== lesson.pointIds.join()) deletePlan(db, courseId, lesson.id)
    }
  })
  return { status: 'done', result: { lessons: nextLessons.length, regenerated: !!old } }
}

/**
 * 「开始分析」旁边的报价：按这次要读的卷子字数估算花费和用时（不调模型）。
 * 选卷规则同 jobs.ts 的 createAnalyzeJob：往年卷里还没读过、或识别后改过的。
 */
export function analyzeQuote(db: Db, courseId: string, price: QuotePrice): AnalyzeQuote {
  const input = analysisInputs(db, courseId)
  let yuan = 0
  let seconds = 0
  let papers = 0
  for (const s of input.papers) {
    const pages = getPages(db, courseId, s.id)
    const usable = pages.filter((p) => !p.garbled && p.text.trim() !== '')
    // 照片、扫描件会先识别再读；0 页的（读不了的旧格式）不算
    const tokens = usable.length
      ? llm.roughTokens(usable.map((p) => p.text).join('\n\n'))
      : (s.kind === 'image' || s.kind === 'pdf') ? pages.length * TOKENS_PER_UNREAD_PAGE : 0
    if (!tokens) continue
    papers++
    const c = call(price, 1050 + tokens, Math.round(1.6 * tokens) + 200)
    yuan += c.yuan
    seconds += c.seconds
  }
  const questions = input.pendingQuestions + papers * QUESTIONS_PER_PAPER
  if (questions > 0) {
    // 归并考点（可能再拆细一次，按 1.3 倍算）+ 排课程表
    const merge = call(price, 800 + 90 * questions, 14 * questions + 100)
    const syllabus = call(price, 1000 + 40 * questions, 25 * questions + 300)
    yuan += merge.yuan * 1.3 + syllabus.yuan
    seconds += merge.seconds * 1.3 + syllabus.seconds
  }
  let estimatePoints = 0
  for (const s of input.extras) {
    const chunks = ingest.materialChunks(getPages(db, courseId, s.id))
    for (const chunk of chunks) {
      const textSize = llm.roughTokens(chunk.map((p) => p.text).join('\n'))
      const output = s.role === 'exercises' ? Math.min(5500, 500 + 1.4 * textSize) : Math.min(3500, 400 + textSize)
      const reading = call(price, 700 + textSize, Math.round(output))
      yuan += reading.yuan
      seconds += reading.seconds
      estimatePoints += Math.max(3, Math.ceil(output / 110))
    }
  }
  if (estimatePoints > 0) {
    const grouping = call(price, 650 + 95 * estimatePoints, 40 * estimatePoints + 200)
    const schedule = call(price, 1000 + 65 * estimatePoints, 60 * estimatePoints + 400)
    yuan += grouping.yuan + schedule.yuan
    seconds += grouping.seconds + schedule.seconds
  }
  return {
    papers, expectedYuan: Number(yuan.toFixed(4)), seconds: Math.round(seconds),
    needsModel: questions > 0 || input.extras.length > 0, basis: input.basis,
    materials: input.extras.filter((s) => s.role !== 'exercises').length,
    exercises: input.extras.filter((s) => s.role === 'exercises').length,
  }
}
