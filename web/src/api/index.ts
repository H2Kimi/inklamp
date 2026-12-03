/**
 * 每个后端接口一个函数（接口说明见 server/README.md）。
 * - 只有一个字段的包装（{ courses }、{ course }、{ job } …）在这里拆掉，直接返回里面的东西。
 * - GET 函数最后一个参数是 AbortSignal，给 useApi 用：useApi((s) => getPoints(id, s), [id])。
 * - 出错抛 ApiError（message 是后端的中文 error）；401 会自动切到「需要登录」。
 */
import { request, requestBlob, saveBlob, setNeedLogin, withQuery } from './client'
import type {
  AnswerSpec, AttemptInput, AttemptResult, Attempt, Course, CourseCreate, CoursePatch, DayPlanView, ForecastPayload, Health,
  Job, LearnerState, LlmUsageSummary, MasteryPayload, MistakeStatus, MistakesPayload, Override, OverrideRow, PackImportFields,
  PackImportResult, PackInspect, PaperSummary, PlanQuery, PointsPayload, PracticePayload, QuestionRow, Source, SourceDetail,
  SourceRole, UploadResult, VariantFamily, VariantQuestion, VerifyResult,
} from './types'

export * from './types'
export * from './offline'
import { attemptsChanged } from './attempts'
export { ApiError, errorMessage, isAbort, saveBlob } from './client'

const e = encodeURIComponent
const C = (courseId: string) => `/api/courses/${e(courseId)}`

/* ============================== 系统 ============================== */

export const getHealth = (signal?: AbortSignal) => request<Health>('/api/health', { signal })

/** 模型调用统计；不传 courseId 就是全部 */
export const getLlmUsage = (courseId?: string, signal?: AbortSignal) =>
  request<LlmUsageSummary>('/api/llm/usage', { query: { courseId }, signal })

/** 退出登录（清这个浏览器的 cookie），之后整页切到「需要登录」 */
export const logout = async () => {
  await request<{ ok: true }>('/api/logout', { method: 'POST' })
  setNeedLogin(true)
}

/* ============================== 课程 ============================== */

export const listCourses = async (signal?: AbortSignal) => (await request<{ courses: Course[] }>('/api/courses', { signal })).courses

export const createCourse = async (body: CourseCreate) =>
  (await request<{ course: Course }>('/api/courses', { method: 'POST', body })).course

/** 课程 + 最近一个分析任务 */
export const getCourse = (courseId: string, signal?: AbortSignal) =>
  request<{ course: Course; latestJob: Job | null }>(C(courseId), { signal })

/** 改名字、考试时间（null = 还不知道）、基础、只求及格、权重 */
export const updateCourse = async (courseId: string, patch: CoursePatch) =>
  (await request<{ course: Course }>(C(courseId), { method: 'PATCH', body: patch })).course

/** 删除课程和它的全部数据 */
export const deleteCourse = async (courseId: string) => {
  await request<{ ok: true }>(C(courseId), { method: 'DELETE' })
}

/* ============================== 资料 ============================== */

/** 上传资料（multipart，一次最多 30 个、合计 80 MB）。不填 role 时后端按文件名和卷头猜 */
export const uploadSources = (courseId: string, files: File[] | FileList, role?: SourceRole) => {
  const fd = new FormData()
  for (const f of Array.from(files)) fd.append('file', f, f.name)
  if (role) fd.append('role', role)
  return request<UploadResult>(`${C(courseId)}/sources`, { method: 'POST', body: fd })
}

export const listSources = async (courseId: string, signal?: AbortSignal) =>
  (await request<{ sources: Source[] }>(`${C(courseId)}/sources`, { signal })).sources

/** 资料详情：每页文字和块 */
export const getSource = (courseId: string, sourceId: string, signal?: AbortSignal) =>
  request<SourceDetail>(`${C(courseId)}/sources/${e(sourceId)}`, { signal })

export const setSourceRole = async (courseId: string, sourceId: string, role: SourceRole) =>
  (await request<{ source: Source }>(`${C(courseId)}/sources/${e(sourceId)}`, { method: 'PATCH', body: { role } })).source

/** 删资料（连同它的页面、试卷、题目）。有任务在跑时 409 */
export const deleteSource = async (courseId: string, sourceId: string) => {
  await request<{ ok: true }>(`${C(courseId)}/sources/${e(sourceId)}`, { method: 'DELETE' })
}

/* ============================== 分析任务 ============================== */

/** 启动分析，返回新任务（202）。同一课程已有任务在跑 409；没有往年卷 400 */
export const startAnalyze = async (courseId: string, opts?: { reextract?: boolean }) =>
  (await request<{ job: Job }>(`${C(courseId)}/analyze`, { method: 'POST', body: opts ?? {} })).job

/** 最近 20 个任务，新的在前 */
export const listJobs = async (courseId: string, signal?: AbortSignal) =>
  (await request<{ jobs: Job[] }>(`${C(courseId)}/jobs`, { signal })).jobs

export const getJob = async (jobId: string, signal?: AbortSignal) =>
  (await request<{ job: Job }>(`/api/jobs/${e(jobId)}`, { signal })).job

/** SSE 地址（useJobEvents 用） */
export const jobEventsUrl = (jobId: string) => `/api/jobs/${e(jobId)}/events`

/** 从第一个没完成的步骤续跑 */
export const resumeJob = async (jobId: string) => (await request<{ job: Job }>(`/api/jobs/${e(jobId)}/resume`, { method: 'POST' })).job

/** 当前步骤跑完后停下 */
export const cancelJob = async (jobId: string) => (await request<{ job: Job }>(`/api/jobs/${e(jobId)}/cancel`, { method: 'POST' })).job

/* ============================== 考点与修正 ============================== */

/** 生效考点（基础层 + 学生修正） */
export const getPoints = (courseId: string, signal?: AbortSignal) => request<PointsPayload>(`${C(courseId)}/points`, { signal })

export const listOverrides = async (courseId: string, signal?: AbortSignal) =>
  (await request<{ overrides: OverrideRow[] }>(`${C(courseId)}/overrides`, { signal })).overrides

/** 提交修正（一条或按顺序一批，任一条不合法整批拒绝）；返回新的考点全貌和新修正的序号 */
export const addOverrides = (courseId: string, ops: Override | Override[]) =>
  request<PointsPayload & { seqs: number[] }>(`${C(courseId)}/overrides`, {
    method: 'POST',
    body: Array.isArray(ops) ? { overrides: ops } : ops,
  })

/** 撤销一条修正；返回新的考点全貌 */
export const deleteOverride = (courseId: string, seq: number) =>
  request<PointsPayload>(`${C(courseId)}/overrides/${seq}`, { method: 'DELETE' })

/* ============================== 试卷与题目 ============================== */

export const listPapers = async (courseId: string, signal?: AbortSignal) =>
  (await request<{ papers: PaperSummary[] }>(`${C(courseId)}/papers`, { signal })).papers

export const listQuestions = async (courseId: string, filter?: { paperId?: string; pointId?: string }, signal?: AbortSignal) =>
  (await request<{ questions: QuestionRow[] }>(`${C(courseId)}/questions`, { query: filter, signal })).questions

/* ============================== 学习 ============================== */

/** 提交作答（往年题自评；变式题由 verifyAnswer 核算后 grader: 'exact'） */
export const submitAttempt = async (courseId: string, body: AttemptInput) => {
  const r = await request<AttemptResult>(`${C(courseId)}/attempts`, { method: 'POST', body })
  attemptsChanged() // 侧栏错题本数字跟着重取
  return r
}

/** 最近的作答，新的在前 */
export const listAttempts = async (courseId: string, limit = 100, signal?: AbortSignal) =>
  (await request<{ attempts: (Attempt & { input?: string })[] }>(`${C(courseId)}/attempts`, { query: { limit }, signal })).attempts

/** 看完讲解（只记已看过，不动记忆参数） */
export const markTaught = async (courseId: string, pointId: string) =>
  (await request<{ state: LearnerState }>(`${C(courseId)}/points/${e(pointId)}/taught`, { method: 'POST' })).state

export const getMastery = (courseId: string, signal?: AbortSignal) => request<MasteryPayload>(`${C(courseId)}/mastery`, { signal })

/** 预计卷面分 */
export const getForecast = (courseId: string, signal?: AbortSignal) => request<ForecastPayload>(`${C(courseId)}/forecast`, { signal })

/** 某个考点的练习数据（M1A 4.1）。考点被合并掉时 404，ApiError.data.mergedInto 是现在的考点 id */
export const getPointPractice = (courseId: string, pointId: string, signal?: AbortSignal) =>
  request<PracticePayload>(`${C(courseId)}/points/${e(pointId)}/practice`, { signal })

/** 当天计划（默认跨全部课程） */
export const getPlan = async (q?: PlanQuery, signal?: AbortSignal) =>
  (await request<{ plan: DayPlanView }>('/api/plan', { query: q ? { ...q } : undefined, signal })).plan

/** 错题本（M1A 4.2）。不传 courseId 跨全部课程；status 默认 all */
export const listMistakes = (q?: { courseId?: string; status?: MistakeStatus | 'all' }, signal?: AbortSignal) =>
  request<MistakesPayload>('/api/mistakes', { query: q, signal })

/* ============================== 答案核算与变式 ============================== */

/** 代码核算答案（independent_set 类型时任意正确的极大无关组都算对）。标准答案本身写错时 400 */
export const verifyAnswer = (spec: AnswerSpec, input: string) =>
  request<VerifyResult>('/api/math/verify', { method: 'POST', body: { spec, input } })

export const listVariantFamilies = async (signal?: AbortSignal) =>
  (await request<{ families: VariantFamily[] }>('/api/math/variants', { signal })).families

/** 生成一道变式题；同一 seed 结果相同，不给 seed 就随机。题目 id 约定为 `variant:${family}:${seed}` */
export const getVariant = (family: string, seed?: number, signal?: AbortSignal) =>
  request<VariantQuestion>(`/api/math/variants/${e(family)}`, { query: { seed }, signal })

export const variantQuestionId = (family: string, seed: number) => `variant:${family}:${seed}`

/* ============================== 课程包 ============================== */

/** 课程包下载地址（也可以直接放在 <a href download> 上） */
export const packUrl = (courseId: string) => `${C(courseId)}/pack`

/** 下载课程包为 Blob（出错时能拿到中文错误）；fileName 来自响应头 */
export const fetchPack = (courseId: string) => requestBlob(packUrl(courseId))

/** 下载并保存课程包 */
export async function downloadPack(courseId: string, fallbackName = 'course.cpack') {
  const { blob, fileName } = await fetchPack(courseId)
  saveBlob(blob, fileName ?? fallbackName)
}

/** 只解析校验课程包，给导入前确认用 */
export const inspectPack = (file: File) => {
  const fd = new FormData()
  fd.append('file', file, file.name)
  return request<PackInspect>('/api/packs/inspect', { method: 'POST', body: fd })
}

/** 导入成一门新课（201）；name / examAt / base 可选 */
export const importPack = (file: File, fields?: PackImportFields) => {
  const fd = new FormData()
  fd.append('file', file, file.name)
  if (fields?.name) fd.append('name', fields.name)
  if (fields?.examAt) fd.append('examAt', fields.examAt)
  if (fields?.base) fd.append('base', fields.base)
  return request<PackImportResult>('/api/packs/import', { method: 'POST', body: fd })
}

/** 拼带查询参数的接口地址（少数需要自己 fetch 的场景） */
export { withQuery }
export * from './tutor'
export * from './lesson'
export * from './vision'
export * from './model'
export * from './bili'
export * from './sheets'
export * from './mock'
export * from './backup'
