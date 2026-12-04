/**
 * 后台任务：按往年卷或课程资料提取、归并、分层。
 * - 任务和步骤都存表；每一步的产物（试卷、题目、考点、归属）一完成就落库
 * - 失败或服务重启后，从第一个没完成的步骤续跑（已完成的步骤不再调模型）
 * - 进度通过订阅推给 SSE
 */
import { randomUUID } from 'node:crypto'
import { extract, ingest, llm as llmMod } from '@exam/core'
import type { AnalysisBasis, ExamPoint, LlmClient, Paper, Question } from '@exam/core'
import { type Db, all, fromJson, get, run, toJson, tx } from './db.ts'
import { ApiError } from './errors.ts'
import { analysisInputs, coverage, effectiveView, scheduleFromMaterials, syllabusChapters, syncMastery } from './analysis.ts'
import { trackLlm } from './llm.ts'
import { recognizeStoredPage, refreshVisionHeader } from './vision-store.ts'
import { attachQuestionSources } from './vision-sources.ts'
import {
  analysisBasis, analysisSourceStamp, getPages, getSource, insertAssignment, insertPoint, listSources, loadBasePoints, loadPapers, readAnalysis,
  outlineSourceStamps, saveAnalysis, savePaper, setExerciseAssignment, setSourceRole, setSourceTypePending, sourceTypePending, updatePointData,
} from './repo.ts'

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled'
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

/**
 * 学生首次分析时的归并默认值（12-04 定，依据 eval/reports/m4h-merge-deepseek.md 与 m4d-merge-fine.md）：
 * 原提示词、独立归并 5 次取共识、选择填空等概念题全票才跨题型同组；定向合并和教学目标提示词不开。
 * 推荐的 DeepSeek 在线代 33/49 题和近代史上四项门槛全过，GPT 与单次相当；每次分析的调用约为单次的 5 倍。
 * 增量加卷沿用已有考点，不受影响。
 */
export const FIRST_MERGE_DEFAULTS = { samples: 5 as const, unanimousConcepts: true }

export interface JobStepView {
  key: string
  label: string
  status: StepStatus
  result?: unknown
  error?: string
  /** 失败原因是额度不够（前端给「调高上限」） */
  budget?: true
  runs: number
  startedAt?: string
  finishedAt?: string
}

export interface JobView {
  id: string
  courseId: string
  kind: 'analyze' | 'vision'
  status: JobStatus
  error?: string
  /** 失败原因是额度不够（前端给「调高上限」） */
  budget?: true
  options: AnalyzeOptions
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  progress: { done: number; total: number }
  steps: JobStepView[]
}

export interface AnalyzeOptions {
  /** 已经提取过的往年卷也重新提取（同样的输入走缓存，不花钱） */
  reextract?: boolean
  firstMergeSamples?: 1 | 3 | 5
  firstMergeStudy?: boolean
  unanimousConcepts?: boolean
  firstMergeFine?: boolean
  vision?: { sourceId: string; double: boolean }
  basis?: AnalysisBasis
  sourceStamp?: string
  outlineStamp?: string
}

export type JobEvent =
  | { type: 'job'; jobId: string; status: JobStatus; error?: string; budget?: true }
  | { type: 'step'; jobId: string; key: string; label: string; status: StepStatus; index: number; total: number; result?: unknown; error?: string; budget?: true }
  | { type: 'log'; jobId: string; level: 'info' | 'warn'; message: string }

export const TERMINAL: readonly JobStatus[] = ['done', 'failed', 'canceled']

export interface JobDeps {
  db: Db
  /** 取模型客户端；没配 Key 时返回 null */
  llm: () => LlmClient | null
  now: () => Date
  mergeBatch: number
}

interface JobRow {
  id: string
  course_id: string
  kind: JobView['kind']
  status: JobStatus
  options_json: string
  error: string | null
  created_at: string
  updated_at: string
  started_at: string | null
  finished_at: string | null
}

interface StepRow {
  key: string
  label: string
  status: StepStatus
  result_json: string | null
  error: string | null
  runs: number
  started_at: string | null
  finished_at: string | null
}

type StepOutcome = { status: 'done' | 'skipped'; result: unknown }

interface MaterialRead {
  candidates: extract.MaterialCandidate[]
  exercises?: Question[]
}

function publicResult(key: string, result: unknown): unknown {
  const material = result as MaterialRead | null
  return key.startsWith('material:') && material?.candidates ? {
    candidates: material.candidates.length,
    ...(material.exercises ? { exercises: material.exercises.length } : {}),
  } : result
}

/** 分析完排课程表（M2-B）：app.ts 按配置装上，见 lessons/syllabus.ts 的 syllabusAfterAnalysis */
export type SyllabusHook = (courseId: string) => Promise<StepOutcome>

export class JobRunner {
  private deps: JobDeps
  private listeners = new Map<string, Set<(e: JobEvent) => void>>()
  private running = new Map<string, Promise<void>>()
  private cancelReq = new Set<string>()
  /** 装上了：分析任务最后一步排课程表（config.autoSyllabus，测试默认不装） */
  syllabusHook: SyllabusHook | null = null

  constructor(deps: JobDeps) {
    this.deps = deps
  }

  private nowIso(): string {
    return this.deps.now().toISOString()
  }

  /* -------------------------- 查询 -------------------------- */

  get(jobId: string): JobView | undefined {
    const r = get<JobRow>(this.deps.db, 'SELECT * FROM jobs WHERE id = ?', jobId)
    return r ? this.view(r) : undefined
  }

  list(courseId: string, limit = 20): JobView[] {
    return all<JobRow>(this.deps.db, 'SELECT * FROM jobs WHERE course_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', courseId, limit).map(
      (r) => this.view(r),
    )
  }

  activeJobFor(courseId: string): JobView | undefined {
    const r = get<JobRow>(
      this.deps.db,
      "SELECT * FROM jobs WHERE course_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC LIMIT 1",
      courseId,
    )
    return r ? this.view(r) : undefined
  }

  private view(r: JobRow): JobView {
    const steps = all<StepRow>(this.deps.db, 'SELECT * FROM job_steps WHERE job_id = ? ORDER BY ord', r.id).map((s) => {
      const v: JobStepView = { key: s.key, label: s.label, status: s.status, runs: Number(s.runs) }
      if (s.result_json) v.result = publicResult(s.key, fromJson(s.result_json, null))
      if (s.error) v.error = s.error
      if (s.status === 'failed' && llmMod.isBudgetMessage(s.error)) v.budget = true
      if (s.started_at) v.startedAt = s.started_at
      if (s.finished_at) v.finishedAt = s.finished_at
      return v
    })
    const v: JobView = {
      id: r.id,
      courseId: r.course_id,
      kind: r.kind,
      status: r.status,
      options: fromJson<AnalyzeOptions>(r.options_json, {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      progress: { done: steps.filter((s) => s.status === 'done' || s.status === 'skipped').length, total: steps.length },
      steps,
    }
    if (r.error) v.error = r.error
    if (r.status === 'failed' && llmMod.isBudgetMessage(r.error)) v.budget = true
    if (r.started_at) v.startedAt = r.started_at
    if (r.finished_at) v.finishedAt = r.finished_at
    return v
  }

  /* -------------------------- 订阅 -------------------------- */

  subscribe(jobId: string, fn: (e: JobEvent) => void): () => void {
    let set = this.listeners.get(jobId)
    if (!set) {
      set = new Set()
      this.listeners.set(jobId, set)
    }
    set.add(fn)
    return () => {
      set.delete(fn)
      if (set.size === 0) this.listeners.delete(jobId)
    }
  }

  private emit(e: JobEvent): void {
    for (const fn of [...(this.listeners.get(e.jobId) ?? [])]) {
      try {
        fn(e)
      } catch {
        /* 订阅方出错不影响任务 */
      }
    }
  }

  /** 所有正在跑的任务结束（测试用） */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running.values()])
  }

  /* -------------------------- 生命周期 -------------------------- */

  /** 启动时调用：上次进程退出时没跑完的任务标成失败（可续跑） */
  recoverInterrupted(): number {
    const at = this.nowIso()
    const msg = 'Inklamp 重启过，分析停在了一半，点「接着分析」继续'
    return tx(this.deps.db, () => {
      run(this.deps.db, "UPDATE job_steps SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'", msg, at)
      return run(
        this.deps.db,
        "UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE status IN ('queued', 'running')",
        msg, at,
      ).changes
    })
  }

  /** 新建分析任务并开始运行 */
  createAnalyzeJob(courseId: string, opts: AnalyzeOptions = {}): JobView {
    const db = this.deps.db
    const active = this.activeJobFor(courseId)
    if (active) throw new ApiError(409, '这门课已经有任务在跑了')
    const { basis, stamp, outlineStamp, papers, extras, pendingQuestions } = analysisInputs(db, courseId, opts.reextract)
    if (!basis) throw new ApiError(400, '先上传一份能读的资料，比如课件、笔记或往年卷')
    if ((papers.length || pendingQuestions || extras.length) && !this.deps.llm()) {
      throw new ApiError(400, '分析资料要先接上 AI', { needKey: true })
    }
    const steps = [
      ...papers.map((s) => ({ key: `extract:${s.id}`, label: `读卷子：${s.fileName}` })),
      ...(basis === 'papers' ? [{ key: 'merge', label: '找出考点' }] : []),
      ...extras.map((s) => ({ key: `material:${s.id}`, label: `${s.role === 'exercises' ? '读习题' : '读资料'}：${s.fileName}` })),
      { key: 'stats', label: basis === 'papers' ? '算出哪些必考' : '归并知识点和分层' },
      // 分析完直接排课程表，「开始复习」就能进第一节课
      ...(this.syllabusHook ? [{ key: 'syllabus', label: '排课程表' }] : []),
    ]
    return this.queueJob(courseId, 'analyze', { reextract: opts.reextract, firstMergeSamples: opts.firstMergeSamples,
      firstMergeStudy: opts.firstMergeStudy, unanimousConcepts: opts.unanimousConcepts, firstMergeFine: opts.firstMergeFine,
      basis, sourceStamp: stamp, outlineStamp }, steps)
  }

  createVisionJob(courseId: string, sourceId: string, pages: number[], double: boolean): JobView {
    if (this.activeJobFor(courseId)) throw new ApiError(409, '这门课已经有任务在跑了')
    return this.queueJob(courseId, 'vision', { vision: { sourceId, double } },
      pages.map((p) => ({ key: `vision:${p}`, label: `识别第 ${p} 页` })))
  }

  private queueJob(courseId: string, kind: JobView['kind'], opts: AnalyzeOptions, steps: { key: string; label: string }[]): JobView {
    const db = this.deps.db
    const id = randomUUID()
    const at = this.nowIso()
    tx(db, () => {
      run(
        db,
        "INSERT INTO jobs (id, course_id, kind, status, options_json, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)",
        id, courseId, kind, toJson(opts), at, at,
      )
      steps.forEach((s, i) => {
        run(db, "INSERT INTO job_steps (job_id, ord, key, label, status) VALUES (?, ?, ?, ?, 'pending')", id, i, s.key, s.label)
      })
    })
    this.start(id)
    return this.get(id)!
  }

  /** 从第一个没完成的步骤续跑 */
  resume(jobId: string): JobView {
    const job = this.get(jobId)
    if (!job) throw new ApiError(404, '任务不存在')
    if (job.status === 'queued' || job.status === 'running') throw new ApiError(409, '任务正在运行')
    if (job.status === 'done') throw new ApiError(409, '任务已经完成了')
    const other = this.activeJobFor(job.courseId)
    if (other && other.id !== jobId) throw new ApiError(409, '这门课已经有别的分析任务在跑了')
    if (job.kind === 'analyze' && job.options.sourceStamp && job.options.sourceStamp !== analysisSourceStamp(this.deps.db, job.courseId)) {
      return this.createAnalyzeJob(job.courseId, { reextract: job.options.reextract, firstMergeSamples: job.options.firstMergeSamples,
        firstMergeStudy: job.options.firstMergeStudy, firstMergeFine: job.options.firstMergeFine, unanimousConcepts: job.options.unanimousConcepts })
    }
    const at = this.nowIso()
    tx(this.deps.db, () => {
      run(this.deps.db, "UPDATE job_steps SET status = 'pending', error = NULL WHERE job_id = ? AND status IN ('failed', 'running')", jobId)
      run(this.deps.db, "UPDATE jobs SET status = 'queued', error = NULL, finished_at = NULL, updated_at = ? WHERE id = ?", at, jobId)
    })
    this.cancelReq.delete(jobId)
    this.start(jobId)
    return this.get(jobId)!
  }

  /** 请求取消：当前步骤跑完后停下（已落库的结果保留，可以续跑） */
  cancel(jobId: string): JobView {
    const job = this.get(jobId)
    if (!job) throw new ApiError(404, '任务不存在')
    if (TERMINAL.includes(job.status)) return job
    this.cancelReq.add(jobId)
    return job
  }

  private start(jobId: string): void {
    if (this.running.has(jobId)) return
    const p = this.runLoop(jobId)
      .catch(() => {
        /* runLoop 自己处理错误；这里兜底，避免进程级 unhandled rejection */
      })
      .finally(() => {
        this.running.delete(jobId)
        this.cancelReq.delete(jobId)
      })
    this.running.set(jobId, p)
  }

  private setJob(jobId: string, status: JobStatus, error: string | null): void {
    const at = this.nowIso()
    const fin = TERMINAL.includes(status) ? at : null
    run(
      this.deps.db,
      'UPDATE jobs SET status = ?, error = ?, updated_at = ?, started_at = COALESCE(started_at, ?), finished_at = ? WHERE id = ?',
      status, error, at, at, fin, jobId,
    )
    const e: JobEvent = { type: 'job', jobId, status }
    if (error) e.error = error
    if (status === 'failed' && llmMod.isBudgetMessage(error)) e.budget = true
    this.emit(e)
  }

  private async runLoop(jobId: string): Promise<void> {
    const db = this.deps.db
    const job = this.get(jobId)
    if (!job) return
    this.setJob(jobId, 'running', null)
    const total = job.steps.length
    for (let i = 0; i < job.steps.length; i++) {
      const st = job.steps[i]
      if (st.status === 'done' || st.status === 'skipped') continue
      if (this.cancelReq.has(jobId)) {
        this.setJob(jobId, 'canceled', '已停下（做完的部分留着，可以接着分析）')
        return
      }
      run(db, "UPDATE job_steps SET status = 'running', runs = runs + 1, started_at = ?, finished_at = NULL WHERE job_id = ? AND key = ?", this.nowIso(), jobId, st.key)
      this.emit({ type: 'step', jobId, key: st.key, label: st.label, status: 'running', index: i, total })
      try {
        const out = await this.runStep(job, st.key)
        run(
          db,
          'UPDATE job_steps SET status = ?, result_json = ?, error = NULL, finished_at = ? WHERE job_id = ? AND key = ?',
          out.status, toJson(out.result), this.nowIso(), jobId, st.key,
        )
        this.emit({ type: 'step', jobId, key: st.key, label: st.label, status: out.status, index: i, total, result: publicResult(st.key, out.result) })
      } catch (e) {
        const msg = errorMessage(e)
        try {
          run(db, "UPDATE job_steps SET status = 'failed', error = ?, finished_at = ? WHERE job_id = ? AND key = ?", msg, this.nowIso(), jobId, st.key)
          this.emit({ type: 'step', jobId, key: st.key, label: st.label, status: 'failed', index: i, total, error: msg, ...(llmMod.isBudgetMessage(msg) && { budget: true as const }) })
          this.setJob(jobId, 'failed', `${st.label}失败：${msg}`)
        } catch {
          /* 数据库已关闭（进程退出中） */
        }
        return
      }
    }
    this.setJob(jobId, 'done', null)
  }

  private log(jobId: string, level: 'info' | 'warn', message: string): void {
    this.emit({ type: 'log', jobId, level, message })
  }

  private llmFor(job: JobView): LlmClient {
    const base = this.deps.llm()
    if (!base) throw new Error('没有模型 Key：到设置页填写')
    return trackLlm(base, this.deps.db, { courseId: job.courseId, jobId: job.id, now: this.deps.now })
  }

  private async runStep(job: JobView, key: string): Promise<StepOutcome> {
    if (job.kind === 'vision' && job.options.vision && key.startsWith('vision:')) {
      const { sourceId, double } = job.options.vision
      const result = await recognizeStoredPage(this.deps.db, this.llmFor(job), job.courseId, sourceId, Number(key.slice(7)), double)
      await this.classifyRecognizedSource(job, sourceId)
      return { status: 'done', result }
    }
    if (key.startsWith('extract:')) return this.extractStep(job, key.slice('extract:'.length))
    if (key.startsWith('material:')) return this.readMaterialStep(job, key.slice('material:'.length))
    if (key === 'merge') return this.mergeStep(job)
    if (key === 'stats') return this.statsStep(job)
    if (key === 'syllabus' && this.syllabusHook) {
      if (job.options.basis === 'materials' || syllabusChapters(this.deps.db, job.courseId).length) {
        return scheduleFromMaterials(this.deps.db, job.courseId, this.nowIso(), () => this.deps.llm() ? this.llmFor(job) : null)
      }
      return this.syllabusHook(job.courseId)
    }
    throw new Error(`未知步骤：${key}`)
  }

  private async classifyRecognizedSource(job: JobView, sourceId: string): Promise<void> {
    const db = this.deps.db
    if (!sourceTypePending(db, job.courseId, sourceId)) return
    const source = getSource(db, job.courseId, sourceId)
    const pages = getPages(db, job.courseId, sourceId)
    if (!source || !pages[0]?.vision?.recognized || !pages[0].text.trim()) return
    const role = await extract.classifySource({ ...source, pages }, this.llmFor(job))
    tx(db, () => {
      setSourceRole(db, job.courseId, sourceId, role)
      setSourceTypePending(db, job.courseId, sourceId, false)
      if (role === 'past_paper') refreshVisionHeader(db, job.courseId, sourceId)
    })
  }

  private async readMaterialStep(job: JobView, sourceId: string): Promise<StepOutcome> {
    const db = this.deps.db
    const source = getSource(db, job.courseId, sourceId)
    if (!source || source.role === 'past_paper') return { status: 'skipped', result: { reason: '资料已经变更' } }
    const chunks = ingest.materialChunks(getPages(db, job.courseId, sourceId))
    if (!chunks.length) return { status: 'skipped', result: { reason: '这份资料没有能读的文字，可以先识别' } }
    const llm = this.llmFor(job)
    const candidates: extract.MaterialCandidate[] = []
    const exercises = new Map<string, Question>()
    for (const parts of chunks) {
      if (source.role === 'exercises') {
        for (const { question, candidate } of await extract.extractExercises(llm, sourceId, parts)) {
          if (exercises.has(question.id)) continue
          exercises.set(question.id, { ...question, no: exercises.size + 1 })
          candidates.push(candidate)
        }
      } else {
        candidates.push(...await extract.extractMaterialPoints(llm, { id: sourceId, role: source.role ?? 'notes' }, parts))
      }
    }
    return { status: 'done', result: { candidates, ...(source.role === 'exercises' ? { exercises: [...exercises.values()] } : {}) } }
  }

  /* -------------------------- 步骤：提取 -------------------------- */

  private async extractStep(job: JobView, sourceId: string): Promise<StepOutcome> {
    const db = this.deps.db
    const src = getSource(db, job.courseId, sourceId)
    if (!src) return { status: 'skipped', result: { reason: '资料已经删除' } }
    const pages = getPages(db, job.courseId, sourceId)
    const usable = pages.filter((p) => !p.garbled && p.text.trim() !== '')
    if (usable.length === 0) {
      if (src.visionDirty && src.visionRecognized) {
        tx(db, () => {
          run(db, 'DELETE FROM papers WHERE course_id = ? AND source_id = ?', job.courseId, sourceId)
          run(db, 'UPDATE sources SET vision_dirty = 0 WHERE course_id = ? AND id = ?', job.courseId, sourceId)
        })
      }
      const reason = src.visionRecognized ? '识别出来没有文字，这份没法读' : '这份是照片或扫描件，要先识别（让 AI 看图读出文字）'
      this.log(job.id, 'warn', `${src.fileName}：${reason}`)
      return { status: 'skipped', result: { reason } }
    }
    if (usable.length < pages.length) {
      this.log(job.id, 'warn', `${src.fileName}：有 ${pages.length - usable.length} 页是乱码或没有文字，这些页的题可能漏掉`)
    }
    const flattened = usable.filter((p) => p.mathHeavy && !p.vision?.recognized).length
    if (flattened) this.log(job.id, 'warn', `${src.fileName}：有 ${flattened} 页公式尚未识别，可能有缺漏或排版不完整`)
    const text = usable.map((p) => p.text).join('\n\n')
    const input: Parameters<typeof extract.extractPaper>[1] = { sourceId: src.id, fileName: src.fileName, text }
    if (src.header) input.header = src.header
    const paper = await extract.extractPaper(this.llmFor(job), input,
      src.visionRecognized && text.length <= 8_000 ? { maxTokens: 8192 } : undefined)
    attachQuestionSources(paper, usable)
    tx(db, () => {
      savePaper(db, job.courseId, paper, this.nowIso())
      run(db, 'UPDATE sources SET vision_dirty = 0 WHERE course_id = ? AND id = ?', job.courseId, sourceId)
    })
    return {
      status: 'done',
      result: {
        paperId: paper.id,
        year: paper.year ?? null,
        code: paper.code ?? null,
        questions: paper.questions.length,
        scoreCheck: paper.scoreCheck,
      },
    }
  }

  /* -------------------------- 步骤：归并 -------------------------- */

  /**
   * 把还没有归属的题归到考点。已有考点（含学生修正后的名字）作为 existing 传进去，ID 不变。
   * 题多时按卷子分批，每批结果立即落库；续跑时已归属的题不会再送模型。
   */
  private async mergeStep(job: JobView): Promise<StepOutcome> {
    const db = this.deps.db
    const courseId = job.courseId
    const papers = loadPapers(db, courseId)
    if (papers.length === 0) return { status: 'skipped', result: { reason: '没有提取到任何试卷' } }
    const outlineText = this.outlineText(courseId)
    let batches = 0
    let created = 0
    let assigned = 0
    // 粒度检查触发过的批次（落进步骤结果；日志只走 SSE、不存库）
    const remedied: { batch: number; chosen: string; before: number; after: number; issues: string[]; error?: string }[] = []
    for (let guard = 0; guard < 1000; guard++) {
      const view = effectiveView(db, courseId, papers, 'papers')
      const pending = unassignedCounts(papers, view.assignment)
      const totalPending = pending.reduce((a, b) => a + b, 0)
      if (totalPending === 0) break
      // 取卷子前缀，未归属题数不超过一批（至少含一套有新题的卷子）
      let k = 0
      let cnt = 0
      while (k < papers.length && (cnt === 0 || cnt + pending[k] <= this.deps.mergeBatch)) {
        cnt += pending[k]
        k++
      }
      const subset = papers.slice(0, k)
      const opts: Parameters<typeof extract.mergePoints>[2] = {}
      const existing = new Map(view.points.map((p) => [p.id, p]))
      if (analysisBasis(db, courseId) === 'materials') {
        for (const p of effectiveView(db, courseId).points) if (!existing.has(p.id)) existing.set(p.id, p)
      }
      if (existing.size) opts.existing = [...existing.values()]
      else {
        opts.firstMergeSamples = job.options.firstMergeSamples ?? FIRST_MERGE_DEFAULTS.samples
        opts.firstMergeStudy = job.options.firstMergeStudy
        opts.unanimousConcepts = job.options.unanimousConcepts ?? FIRST_MERGE_DEFAULTS.unanimousConcepts
        opts.firstMergeFine = job.options.firstMergeFine
      }
      if (outlineText) opts.outlineText = outlineText
      const res = await extract.mergePoints(this.llmFor(job), subset, opts)
      const r = persistMerge(db, courseId, opts.existing ?? [], res, this.nowIso())
      created += r.created
      assigned += r.assigned
      batches++
      const after = unassignedCounts(papers, effectiveView(db, courseId, papers, 'papers').assignment).reduce((a, b) => a + b, 0)
      if (after >= totalPending) throw new Error('归并没有进展：模型没有给这些题分配考点')
      const initial = res.calls.filter(c => c.kind === 'merge')
      const failed = initial.filter(c => c.failed).length
      const cached = res.calls.filter(c => c.cached).length
      const extra = res.calls.length - initial.length
      this.log(job.id, failed ? 'warn' : 'info', `第 ${batches} 批归类 ${r.assigned} 道题，新建 ${r.created} 个考点。` +
        `归并调用 ${initial.length} 次，取得 ${initial.length - failed} 份有效回复` +
        `${extra ? `，另有 ${extra} 次粒度复核调用` : ''}${cached ? `，共 ${cached} 次直接读取已有回复` : ''}。`)
      const g = res.granularity
      if (g && (g.before.triggered || g.fine?.pairs.length)) {
        const issues = g.before.issues.map((x) => x.message)
        if (g.fine?.pairs.length) issues.push(`有 ${g.fine.pairs.length} 对相近考点`)
        const actions: string[] = []
        if (g.chosen !== 'original') actions.push(g.remedy === 'split' ? '拆分过宽的考点' : '重新归并')
        if (g.fine?.joined) actions.push(`合并 ${g.fine.joined} 对考点`)
        const what = actions.length ? actions.join('、') + `（${g.before.pointCount} → ${g.final.pointCount} 个考点）` : '沿用原分组'
        const chosen = g.fine?.joined ? (g.chosen === 'original' ? 'join' : g.chosen + '+join') : g.chosen
        this.log(job.id, g.error ? 'warn' : 'info', `第 ${batches} 批考点粒度复核：${issues.join('；')}。${what}${g.error ? `；补救失败：${g.error}` : ''}`)
        remedied.push({ batch: batches, chosen, before: g.before.pointCount, after: g.final.pointCount, issues, ...(g.error ? { error: g.error } : {}) })
      }
    }
    return { status: 'done', result: { batches, newPoints: created, assigned, ...(remedied.length ? { granularity: remedied } : {}) } }
  }

  private outlineText(courseId: string): string {
    const parts: string[] = []
    for (const s of listSources(this.deps.db, courseId)) {
      if (s.role !== 'outline') continue
      const t = getPages(this.deps.db, courseId, s.id)
        .filter((p) => !p.garbled)
        .map((p) => p.text)
        .join('\n')
      if (t.trim()) parts.push(t)
    }
    return parts.join('\n\n')
  }

  /* -------------------------- 步骤：统计 -------------------------- */

  private async statsStep(job: JobView): Promise<StepOutcome> {
    const db = this.deps.db
    const courseId = job.courseId
    const done = all<{ key: string; result_json: string }>(db,
      "SELECT key, result_json FROM job_steps WHERE job_id = ? AND status = 'done' AND key LIKE 'material:%' ORDER BY ord", job.id)
    const reads = done.map((r) => ({ id: r.key.slice('material:'.length), ...fromJson<MaterialRead>(r.result_json, { candidates: [] }) }))
    const candidates = reads.flatMap((r) => r.candidates)
    const basis = job.options.basis ?? 'papers'
    const previous = readAnalysis(db, courseId)
    const previousOutline = previous?.outlineStamp
    const outlineChanged = previousOutline && job.options.outlineStamp && previousOutline !== job.options.outlineStamp
    const outlineSources = outlineSourceStamps(db, courseId)
    // 卷子归并时按划重点给的必考 / 不考标记（基础层 outlineFlag）分不清出自哪份划重点：
    // 以前用过的划重点删了或改了才清掉（这次重读的划重点会给出新的出处标记）；只是新加了一份时照留
    const staleFlags = outlineChanged
      && (!previous?.outlineSources || Object.entries(previous.outlineSources).some(([id, stamp]) => outlineSources[id] !== stamp))
    const existing = loadBasePoints(db, courseId)
    const inView = new Map(effectiveView(db, courseId).points.map((p) => [p.id, p]))
    // 按往年卷分析：划重点的条目也交给模型和卷子里的考点按意思对（老师写的说法常和考点名不一样）
    const groups = candidates.length ? await extract.mergeMaterialPoints(this.llmFor(job), candidates,
      existing.map((p) => {
        const changed = inView.get(p.id)
        return changed ? { ...p, aliases: [...new Set([...p.aliases, changed.name, ...changed.aliases])] } : p
      }), { outlineAnchors: basis !== 'papers' }) : []
    // 按往年卷分析时对不上任何考点、也没有习题的划重点条目不新建考点，写进步骤结果，学生在考点页手动对应
    const outlineUnmatched = basis === 'papers'
      ? groups.filter((g) => !g.existing && !g.exerciseIds?.length && g.refs.some((r) => r.role === 'outline'))
        .map((g) => ({ name: g.name, signal: g.refs.find((r) => r.role === 'outline' && r.signal)?.signal ?? null }))
      : []
    if (basis === 'materials' && !groups.length && !inView.size) {
      throw new Error('资料里还没找到能复习的知识点，可以补传课件、笔记或习题后再试')
    }
    const at = this.nowIso()
    const { view, m } = tx(db, () => {
      if (staleFlags) {
        for (const p of existing) {
          if (!p.outlineFlag) continue
          delete p.outlineFlag
          updatePointData(db, courseId, p)
        }
      }
      const readIds = new Set(reads.map((r) => r.id))
      if (readIds.size) persistMaterials(db, courseId, basis, existing, groups, readIds, at)
      for (const r of reads) {
        if (r.exercises) savePaper(db, courseId, {
          id: r.id, sourceId: r.id, sourceRole: 'exercises', kind: 'unknown', header: {}, questions: r.exercises,
          scoreCheck: { actual: 0, expected: null, ok: false },
        }, at)
      }
      if (job.options.sourceStamp) saveAnalysis(db, courseId, { basis, sourceStamp: job.options.sourceStamp, outlineStamp: job.options.outlineStamp, outlineSources })
      const view = effectiveView(db, courseId)
      return { view, m: syncMastery(db, courseId, at, view) }
    })
    const cov = coverage(view.points)
    const tiers = { must: 0, key: 0, low: 0, none: 0 }
    for (const p of view.points) tiers[p.tier]++
    return {
      status: 'done',
      result: {
        basis: view.basis,
        papers: view.examPapers.length,
        exercises: view.papers.filter((p) => p.sourceRole).reduce((a, p) => a + p.questions.length, 0),
        questions: view.papers.reduce((a, p) => a + p.questions.length, 0),
        points: view.points.length,
        tiers,
        coverage: { share: cov.share, points: cov.points, totalScore: cov.totalScore },
        mastery: m,
        ...(outlineUnmatched.length ? { outlineUnmatched } : {}),
      },
    }
  }
}

function persistMaterials(
  db: Db, courseId: string, basis: AnalysisBasis, existing: ExamPoint[], groups: extract.MaterialGroup[], readIds: Set<string>, at: string,
): void {
  const updates = new Map(groups.map((g) => [g.id, g]))
  for (const p of existing) {
    const g = updates.get(p.id)
    if (!g && !p.materialRefs?.some((r) => readIds.has(r.sourceId))) continue
    const refs = extract.mergeMaterialRefs([...(p.materialRefs ?? []).filter((r) => !readIds.has(r.sourceId)), ...(g?.refs ?? [])])
    updatePointData(db, courseId, {
      ...p,
      ...(g?.description ? { description: g.description } : {}),
      // 卷面考点的名字、别名和题目归属继续由原有归并负责。
      aliases: basis === 'materials' && g ? [...new Set([...p.aliases, ...g.aliases])].filter((a) => a !== p.name) : p.aliases,
      materialRefs: refs,
      slideRefs: refs.filter((r) => r.role === 'slides' || r.role === 'textbook').map(({ sourceId, page }) => ({ sourceId, page })),
    })
  }
  for (const g of groups) {
    if (!g.existing) {
      if (basis === 'papers' && !g.exerciseIds?.length) continue
      insertPoint(db, courseId, {
        id: g.id, name: g.name, description: g.description, aliases: g.aliases, origin: 'model', fromMaterials: true,
        tier: 'none', stats: { papersHit: 0, papersTotal: 0, totalScore: 0, avgScorePerPaper: 0, responseTypes: [] },
        questionIds: [], materialRefs: g.refs,
        slideRefs: g.refs.filter((r) => r.role === 'slides' || r.role === 'textbook').map(({ sourceId, page }) => ({ sourceId, page })),
      }, at)
    }
    for (const qid of g.exerciseIds ?? []) setExerciseAssignment(db, courseId, qid, g.id)
  }
}

/** 每套卷里还没归属的题数（同 id 的题只在第一次出现时计数） */
function unassignedCounts(papers: Paper[], asg: Record<string, string>): number[] {
  const seen = new Set<string>()
  return papers.map((p) => {
    let n = 0
    for (const q of p.questions) {
      if (seen.has(q.id)) continue
      seen.add(q.id)
      if (!(q.id in asg)) n++
    }
    return n
  })
}

/**
 * 把一次 mergePoints 的结果写进基础层：
 * - 新考点（基础层里没有的 id）插入；名字和已有考点的名字或别名相同的，并回已有考点
 * - 已有考点只补本次模型给的划重点标记（res.outline）和新别名（名字不动，学生改名在覆盖层里）
 * - 只为还没有归属的题写归属
 */
function persistMerge(
  db: Db,
  courseId: string,
  before: ExamPoint[],
  res: { points: ExamPoint[]; assignment: Record<string, string>; outline?: Record<string, 'must' | 'exclude'> },
  at: string,
): { created: number; assigned: number } {
  let created = 0
  let assigned = 0
  tx(db, () => {
    const base = new Map(loadBasePoints(db, courseId).map((p) => [p.id, p]))
    const prev = new Map(before.map((p) => [p.id, p]))
    // 学生改过名的考点：模型可能按旧名（现在是别名）新建一个同名考点，这里并回已有考点
    const byAlias = new Map<string, string>()
    for (const p of before) for (const a of p.aliases) byAlias.set(extract.normalizePointName(a), p.id)
    for (const p of before) byAlias.set(extract.normalizePointName(p.name), p.id)
    const redirect = new Map<string, string>()
    for (const p of res.points) {
      const b = base.get(p.id)
      if (!b) {
        const same = byAlias.get(extract.normalizePointName(p.name))
        if (same && base.has(same)) {
          redirect.set(p.id, same)
          continue
        }
        insertPoint(db, courseId, { ...p, origin: 'model' }, at)
        base.set(p.id, p)
        created++
        continue
      }
      const old = prev.get(p.id)
      const newAliases = p.aliases.filter((a) => !(old?.aliases ?? []).includes(a) && a !== b.name && !b.aliases.includes(a))
      // 只写本次模型给的划重点标记：p 来自生效视图（已应用学生修正），
      // 它的 outlineFlag 可能是合并修正继承来的，写进基础层就撤销不掉了
      const modelFlag = res.outline?.[p.id]
      const flag = modelFlag && !b.outlineFlag ? modelFlag : undefined
      if (newAliases.length || flag) {
        const upd: ExamPoint = { ...b, aliases: [...b.aliases, ...newAliases] }
        if (flag) upd.outlineFlag = flag
        updatePointData(db, courseId, upd)
      }
    }
    for (const [qid, raw] of Object.entries(res.assignment)) {
      const pid = redirect.get(raw) ?? raw
      if (base.has(pid) && insertAssignment(db, courseId, qid, pid)) assigned++
    }
  })
  return { created, assigned }
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message.slice(0, 1000) || e.name
  return String(e).slice(0, 1000)
}
