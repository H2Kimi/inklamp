/**
 * 生成公共课包 server/assets/public-courses/<id>.cpack。可以重跑：模型调用全部走本地缓存，
 * 大纲和提示词不变时整套 ¥0。
 *
 *   node scripts/public-courses/build.ts [--course=physics-1] [--budget=0.95] [--cache-only]
 *
 * 每门课：
 *   1. 大纲（scripts/public-courses/courses/<id>.ts，手写）：章 → 课 → 知识点，分层按常见考法估计；
 *   2. 出题：有母题的知识点用母题出计算题（答案由程序算）；其余由模型起草（draft.ts），然后核对：
 *      - 能程序核对的先核。线代按矩阵重算，高数、概率和物理按 mathjs 重算；
 *      - 另一次调用只看题目独立作答，代码比对（选择题比字母，数比数值，写法不同的让模型判断是不是同一个结果）；
 *        没有程序核对的题，两次答案一致才收；
 *      - 近代史：选择题另做一遍对答案，所有题的史实逐条核对，有一条不对就不收；
 *      - 包里不能出现的字（学校、老师、卷号、教材出版信息）出现了也不收；
 *      不收的题重新出（最多三轮），每个知识点至少 3 道；
 *   3. 课程表按大纲排（一节课就是大纲里的一课），每节课的分段计划用课堂同一套提示词生成（tutor.PLAN_*）；
 *   4. 组两套模拟卷（照大纲里的卷子结构从题库里挑），其余按章放进练习卷；
 *   5. 写成课程包 + public-course.json（分层、说明、答案和思路、评分要点、核对方式）。
 * 现场生成及审稿缓存在 .data/m3t/。早期两批题库仍可从 .data/m2m/gen/ 与 .data/m3b/gen/ 离线重建，
 * summary.json 记本轮，第二批的 usage.jsonl 另记历次真实调用。--cache-only 从缓存重建，无需联网。
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { liveConnection, livePrice, sol } from '../../eval/live.ts'
import { auditLive, work } from '../../eval/audit/live.ts'
import { diskCheck } from '../../eval/walk/meter.ts'
import { extract, llm as llmMod, math, mock, tutor } from '../../packages/core/src/index.ts'
import type { AnswerSpec, Question } from '../../packages/core/src/index.ts'
import type { ChatJsonRequest, LlmClientExt } from '../../packages/core/src/llm/client.ts'
import { type PublicCheck, type PublicCourseFile, PUBLIC_COURSE_FILE, PublicCourseFileSchema } from '../../server/src/public-courses/format.ts'
import { type CourseSpec, type PointSpec, type QType, SCORE, TYPE_NAME, allLessons, allPoints, usesNumericCheck } from './spec.ts'
import { type Draft, type RubricItem, crossSolve, draftPoint, factCheck, forbiddenIn, judgeSame, type MatrixCheck, type NumCheck } from './draft.ts'
import { checkNumeric, checkQuantity, sameExpr, sameValue, valueOf } from './numeric.ts'
import { displayDesc } from './display.ts'
import calculus from './courses/calculus-1.ts'
import linearAlgebra from './courses/linear-algebra.ts'
import probability from './courses/probability.ts'
import modernHistory from './courses/modern-history.ts'
import physics from './courses/physics-1.ts'
import calculus2 from './courses/calculus-2.ts'

const secondBatch = [calculus2, physics]
export const COURSES: CourseSpec[] = [calculus, linearAlgebra, probability, modernHistory, ...secondBatch]

const ROOT = new URL('../..', import.meta.url).pathname
export const OUT_DIR = join(ROOT, 'server', 'assets', 'public-courses')
const LICENSE = '本项目自编，随项目许可发布'
/** 包里的 createdAt 固定（重跑时字节一样） */
const BUILD_DATE = '2026-12-02T00:00:00.000Z'
const MAX_ROUNDS = 4
const MIN_PER_POINT = 3

/* ============================== 小工具 ============================== */

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const pointId = (c: CourseSpec, p: PointSpec) => `${c.prefix}-${p.key}`
export const lessonId = (c: CourseSpec, key: string) => `les_${sha(`${c.id}:lesson:${key}`).slice(0, 12)}`
export const seedFor = (...parts: string[]) => (parseInt(sha(parts.join(':')).slice(0, 8), 16) % (2 ** 31 - 2)) + 1

async function pool<T>(xs: T[], limit: number, fn: (x: T, i: number) => Promise<void>): Promise<void> {
  let i = 0
  let failed: unknown = null
  const run = async () => {
    while (i < xs.length && !failed) {
      const k = i++
      try {
        await fn(xs[k], k)
      } catch (e) {
        failed = failed ?? e
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, run))
  if (failed) throw failed
}

/** 每个知识点默认要模型起草的题型 */
export function typesFor(c: CourseSpec, p: PointSpec): QType[] {
  if (p.types) return p.types
  if (c.subject === 'history') return ['choice_single', 'choice_multi', 'short_text']
  return p.families?.length ? ['choice_single', 'blank'] : ['choice_single', 'blank', 'math_steps']
}

/** 「答案：」那一行补上；去掉多余空行 */
function solutionText(s: string, answer: string): string {
  const t = s.replace(/\n{3,}/g, '\n\n').trim()
  return /(^|\n)\s*(答案|结论)\s*[:：]/.test(t) ? t : `${t}\n答案：${answer}`
}

/** 简答、论述的「答案和思路」：先给参考答案（分点换行），再写答题思路（学生对照着自评） */
function essaySolution(d: Draft): string {
  const answer = d.answer.replace(/\s*(?<=[。；;）)])\s*(\d+)[.．、]\s*/g, '\n$1. ').replace(/^\s*(\d+)[.．、]\s*/, '$1. ').trim()
  const tip = d.solution.replace(/^答题思路[:：]\s*/, '').trim()
  return `参考答案：\n${answer}${tip ? `\n\n答题思路：${tip}` : ''}`
}

/** 两门新课的单选按题干稳定轮换选项。解说中直接引用选项字母的题保留原序。 */
function arrangeSingleChoice(d: Draft): void {
  if (d.type !== 'choice_single' || !d.options) return
  const reasoning = d.solution.replace(/\n答案[:：][^\n]*$/, '').trim()
  if (/[A-D]/.test(reasoning.replace(/\$[^$]*\$/g, ''))) return
  const correct = d.options['ABCD'.indexOf(d.answer)]
  const shift = seedFor(d.stem) % d.options.length
  d.options = [...d.options.slice(shift), ...d.options.slice(0, shift)]
  d.answer = 'ABCD'[d.options.indexOf(correct)]
  d.solution = solutionText(reasoning, d.answer)
}

const NO_PROBLEM = /^(无|没有|否|无问题|没有问题|无其他问题|没有其他问题|未发现(任何)?(问题|错误)?|无错误|没有发现(任何)?(问题|错误)?|无明显问题|正确|无误)[。.]?$/

/**
 * 史实核对员的补充意见算不算问题：它常把「答案正确且唯一，解析无误」也写进来。
 * 说了错（有误、错误、不准确、应为、而非、矛盾、不严谨、有争议……）且没说「可接受 / 无误 / 不影响」的算问题。
 */
export function factProblem(other: string): boolean {
  const t = other.replace(/\s/g, '')
  if (!t || NO_PROBLEM.test(t)) return false
  const plain = t.replace(/(无|没有|未发现|未见|不存在|并无)[^，。；,;]{0,10}(错误|问题|矛盾|不准确|争议)/g, '')
  const bad = /有误|错误|不准确|不够准确|不正确|应为|应是|而非|并非|矛盾|不符|不对|不严谨|有争议|存在争议|混淆|张冠李戴/.test(plain)
  if (!bad) return false
  return !/可接受|无大碍|不影响|无误/.test(t)
}

/* ============================== 出题和核对 ============================== */

export interface FinalQuestion {
  pointKey: string
  type: QType
  stem: string
  options?: string[]
  /** 给人看的答案（选择题是字母） */
  content: string
  spec: AnswerSpec
  source: 'code_verified' | 'ai_consensus' | 'teacher'
  solution: string
  rubric: RubricItem[] | null
  check: PublicCheck
  /** 母题题目的 familyId（课堂、练习认母题用） */
  family?: string
}

interface Rejected {
  pointKey: string
  round: number
  type: QType
  stem: string
  answer: string
  reason: string
}

const isChoice = (t: QType) => t === 'choice_single' || t === 'choice_multi'

function familyQuestion(c: CourseSpec, p: PointSpec, family: string, nth = 0): FinalQuestion {
  const f = math.variantFamily(family)
  if (!f) throw new Error(`${c.id}/${p.key}：不认识的母题 ${family}`)
  // 第一道的 seed 不带序号（和以前生成的一样），同一母题的第二道起换 seed
  const seed = nth ? seedFor(c.id, p.key, family, `#${nth}`) : seedFor(c.id, p.key, family)
  const v = f.make(seed)
  const ex = math.exampleSteps(f.family, seed)
  const solution = [...ex.steps.map((s, i) => `${i + 1}. ${s}`), `答案：${ex.answerContent}`].join('\n')
  return {
    pointKey: p.key,
    type: 'math_steps',
    stem: v.stem,
    content: v.params.answerContent,
    spec: v.answer,
    source: 'code_verified',
    solution,
    rubric: null,
    check: { by: 'family', family: f.family, seed },
    family: f.family,
  }
}

/** 选择题、填空题的答案 → AnswerSpec */
function specFor(d: Draft, programSpec?: AnswerSpec, blank?: string): AnswerSpec {
  if (isChoice(d.type)) return { type: 'choice', keys: d.answer.split('') }
  if (programSpec && d.type === 'math_steps') return programSpec
  if (d.type === 'blank') {
    if (programSpec && programSpec.type === 'scalar') return programSpec
    // 精确有理数用 scalar（0.5 和 1/2 都算对），其余按写法比
    if (!blank && d.plain && /^-?\d+(\.\d+)?(\/\d+)?$/.test(d.plain.replace(/\s/g, ''))) return { type: 'scalar', value: d.plain.replace(/\s/g, '') }
    return { type: 'text', value: blank ?? d.plain ?? d.answer.replace(/\$/g, '').trim() }
  }
  if (d.type === 'math_steps' && d.plain) {
    // 精确有理数：程序判分（scalar）；否则按要点判
    if (/^-?\d+(\/\d+)?$/.test(d.plain.replace(/\s/g, '')) && valueOf(d.plain) !== null) return { type: 'scalar', value: d.plain.replace(/\s/g, '') }
  }
  return { type: 'text', value: d.plain ?? d.answer }
}

interface ProgramResult {
  status: 'pass' | 'fail' | 'none'
  check?: PublicCheck
  spec?: AnswerSpec
  blank?: string
  reason?: string
}

/** 程序核对：线代按矩阵重算，高数、概率按数值核对 */
function programCheck(c: CourseSpec, d: Draft): ProgramResult {
  if (isChoice(d.type) || !d.check) return { status: 'none' }
  const claim = d.value ?? d.plain ?? ''
  // 答案的两种写法自相矛盾
  const pv = valueOf(d.plain)
  const vv = valueOf(d.value)
  if (pv !== null && vv !== null && sameValue(d.plain, d.value) === false) return { status: 'fail', reason: `答案的两种写法对不上（${d.plain} / ${d.value}）` }
  if (c.check === 'matrix') {
    const ck = d.check as MatrixCheck
    if (!(mock.CHECK_KINDS as readonly string[]).includes(ck.kind)) return { status: 'none' }
    const r = mock.runCheck(ck as mock.CheckSpec)
    if (!r) return { status: 'none' }
    if (!mock.stemHasMatrices(d.stem, ck as mock.CheckSpec)) return { status: 'none', reason: '题干里找不到 check 的矩阵' }
    const said = d.plain ?? d.answer
    if (!mock.claimMatches(r, said) && !mock.claimMatches(r, d.answer)) return { status: 'fail', reason: `程序算出 ${r.content}，答案写的是 ${said}` }
    return {
      status: 'pass',
      check: { by: 'matrix', kind: ck.kind, A: ck.A, ...(ck.B ? { B: ck.B } : {}), claim: said.slice(0, 400) },
      ...(r.spec ? { spec: r.spec } : {}),
      ...(r.blank ? { blank: r.blank } : {}),
    }
  }
  if (usesNumericCheck(c)) {
    const ck = d.check as NumCheck
    if (!claim) return { status: 'none' }
    const ok = c.check === 'physics' && ck.kind === 'value' ? checkQuantity(ck.f, claim) : checkNumeric(ck, claim)
    if (ok === null) return { status: 'none' }
    if (!ok) return { status: 'fail', reason: `数值核对不对（${ck.kind}：${ck.f}，答案 ${claim}）` }
    return { status: 'pass', check: { by: 'numeric', ...ck, claim: claim.slice(0, 300) } }
  }
  return { status: 'none' }
}

/** 人工改字（大纲里的 fixes） */
function applyFixes(c: CourseSpec, d: Draft): Draft {
  if (!c.fixes?.length) return d
  const applicable = c.fixes.filter((f) => !f.stem || d.stem.includes(f.stem))
  const fix = (t: string) => applicable.reduce((x, f) => x.split(f.from).join(f.to), t)
  return {
    ...d,
    stem: fix(d.stem),
    ...(d.options ? { options: d.options.map(fix) } : {}),
    answer: fix(d.answer),
    solution: fix(d.solution),
    rubric: d.rubric?.map((r) => ({ ...r, text: fix(r.text) })) ?? null,
  }
}

type CrossVerdict = 'same' | 'diff' | 'unknown'

function compareCross(c: CourseSpec, d: Draft, a: { answer: string; value: string | null }): CrossVerdict {
  if (isChoice(d.type)) {
    const norm = (s: string) => [...new Set(s.toUpperCase().replace(/[^A-E]/g, ''))].sort().join('')
    return norm(a.answer) === d.answer ? 'same' : 'diff'
  }
  const mine = d.value ?? d.plain
  const theirs = a.value ?? a.answer.replace(/\$/g, '')
  const num = sameValue(mine, theirs)
  if (num !== null) return num ? 'same' : 'diff'
  if (c.check === 'calculus' && mine && a.value) {
    const anti = (d.check as NumCheck | null)?.kind === 'antiderivative' || /\+\s*C\b/.test(d.answer) || /不定积分|\\int(?!_)/.test(d.stem)
    const e = sameExpr(mine, a.value, anti)
    if (e !== null) return e ? 'same' : 'diff'
  }
  const n = (s: string) => s.replace(/[\s$]/g, '').replace(/\\left|\\right/g, '')
  if (n(d.answer) === n(a.answer)) return 'same'
  return 'unknown'
}

interface PointResult {
  questions: FinalQuestion[]
  rejected: Rejected[]
}

export async function buildPoint(c: CourseSpec, llm: LlmClientExt, where: { chapter: CourseSpec['chapters'][number]; lesson: CourseSpec['chapters'][number]['lessons'][number] }, p: PointSpec): Promise<PointResult> {
  // 每个母题的第一道放最前面；同一母题再来一道的、人工编写的放最后（课堂分段计划取前两道题干，前面的不变，缓存照样命中）
  const famSeen = new Map<string, number>()
  const fams = (p.families ?? []).map((f) => {
    const nth = famSeen.get(f) ?? 0
    famSeen.set(f, nth + 1)
    return familyQuestion(c, p, f, nth)
  })
  const out: FinalQuestion[] = fams.filter((q) => (q.check as { seed: number }).seed === seedFor(c.id, p.key, q.family!))
  const extra: FinalQuestion[] = [...fams.filter((q) => !out.includes(q)), ...(p.manual ?? []).map((m) => manualQuestion(p, m))]
  const rejected: Rejected[] = []
  const wanted = typesFor(c, p)
  const have = new Map<QType, number>()
  // 同一道题：题干和选项都一样（「下列二次型中，正定的是」这种题干只看选项才分得开）
  const keyOf = (q: { stem: string; options?: string[] }) => `${q.stem}\u0001${(q.options ?? []).join('\u0002')}`
  const seen = new Set(out.map(keyOf))
  const stems = () => [...new Set([...seen].map((k) => k.split('\u0001')[0]))]
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const need: QType[] = []
    const left = new Map<QType, number>()
    for (const t of wanted) left.set(t, (left.get(t) ?? 0) + 1)
    for (const [t, n] of left) for (let k = have.get(t) ?? 0; k < n; k++) need.push(t)
    if (!need.length) break
    let drafts: Draft[]
    try {
      drafts = await draftPoint(llm, { course: c, chapter: where.chapter, lesson: where.lesson, point: p, types: need, existing: stems(), round })
    } catch (e) {
      if (llmMod.isBudgetMessage(e instanceof Error ? e.message : String(e))) throw e
      rejected.push({ pointKey: p.key, round, type: need[0], stem: '', answer: '', reason: `起草失败：${e instanceof Error ? e.message.slice(0, 200) : e}` })
      continue
    }
    const reject = (d: Draft, reason: string) => {
      rejected.push({ pointKey: p.key, round, type: d.type, stem: d.stem, answer: d.answer, reason })
      seen.add(keyOf(d))
    }
    const fresh = drafts.filter((d) => {
      if (seen.has(keyOf(d))) return reject(d, '和已有的题重复'), false
      return true
    })
    if (!fresh.length) continue
    const prog = fresh.map((d) => programCheck(c, d))
    const keepIdx: number[] = []
    const verdicts: { cross?: CrossVerdict; vote?: boolean; other?: string; facts?: string | null }[] = fresh.map(() => ({}))
    /**
     * 独立作答：代码比，比不了的让模型判断是不是同一个结果。对不上的再独立做一遍（换温度），
     * 和出题人的答案一致就算三份里两份一致（vote），否则不收。
     */
    const cross = async (idx: number[]) => {
      const pass = async (ids: number[], again: boolean) => {
        if (!ids.length) return
        const ans = await crossSolve(llm, c, ids.map((i) => fresh[i]), round, again)
        const v = ids.map((i, k) => compareCross(c, fresh[i], ans[k]))
        const unknown = ids.map((_, k) => k).filter((k) => v[k] === 'unknown')
        if (unknown.length) {
          const same = await judgeSame(llm, c, unknown.map((k) => ({ stem: fresh[ids[k]].stem, a: fresh[ids[k]].answer, b: ans[k].answer })))
          unknown.forEach((k, j) => (v[k] = same[j] ? 'same' : 'diff'))
        }
        ids.forEach((i, k) => {
          verdicts[i].cross = v[k]
          if (again && v[k] === 'same') verdicts[i].vote = true
          if (v[k] !== 'same') verdicts[i].other = ans[k].answer
        })
      }
      await pass(idx, false)
      await pass(idx.filter((i) => verdicts[i].cross === 'diff'), true)
    }

    try {
    if (c.subject === 'history') {
      await cross(fresh.map((d, i) => (isChoice(d.type) ? i : -1)).filter((i) => i >= 0))
      const facts = await factCheck(llm, c, fresh, round)
      facts.forEach((f, i) => {
        const wrong = f.facts.map((ok, j) => (ok ? null : fresh[i].facts[j])).filter(Boolean)
        const other = f.other && factProblem(f.other) ? f.other : ''
        verdicts[i].facts = wrong.length ? `史实存疑：${wrong.join('；')}` : other ? `核对意见：${other}` : null
      })
      fresh.forEach((d, i) => {
        if (isChoice(d.type) && verdicts[i].cross !== 'same') return reject(d, `另做两遍答案都不一样（${verdicts[i].other ?? ''}）`)
        if (verdicts[i].facts) return reject(d, verdicts[i].facts!)
        keepIdx.push(i)
      })
    } else {
      // 程序核对没过的不收；过了的和没法程序核对的，都要独立作答对得上（程序核对只证明答案和 check 一致，
      // 证明不了 check 就是题目问的量）
      const toCross = fresh.map((_, i) => i).filter((i) => prog[i].status !== 'fail')
      fresh.forEach((d, i) => prog[i].status === 'fail' && reject(d, prog[i].reason ?? '程序核对没通过'))
      await cross(toCross)
      for (const i of toCross) {
        if (verdicts[i].cross === 'same') keepIdx.push(i)
        else reject(fresh[i], `另做两遍答案都不一样（${verdicts[i].other ?? ''}）`)
      }
    }
    } catch (e) {
      // 核对没做成（只用缓存时缓存里没有、或者模型出错）：这一轮的题都不收
      if (llmMod.isBudgetMessage(e instanceof Error ? e.message : String(e))) throw e
      for (const d of fresh) if (!seen.has(keyOf(d))) reject(d, `核对没做成：${e instanceof Error ? e.message.slice(0, 80) : e}`)
      keepIdx.length = 0
    }

    for (const i of keepIdx) {
      const d = applyFixes(c, fresh[i])
      if (secondBatch.includes(c)) {
        d.solution = d.solution.replace(/\\n(?![a-zA-Z])/g, '\n').replace(/([^\n])答案[:：]/g, '$1\n答案：')
        if (d.type === 'short_text') d.solution = d.solution.replace(/\n答案[:：][\s\S]*$/, '').trim()
        arrangeSingleChoice(d)
      }
      const pr = prog[i]
      const bad = forbiddenIn([d.stem, ...(d.options ?? []), d.answer, d.solution].join('\n'))
      if (bad) {
        reject(d, bad)
        continue
      }
      const manual = c.rejects?.find((r) => d.stem.includes(r.text))
      if (manual) {
        reject(d, `人工核对：${manual.reason}`)
        continue
      }
      const vote = verdicts[i].vote ? { vote: true as const } : {}
      const check: PublicCheck = pr.status === 'pass' && pr.check
        ? { ...pr.check, ...vote }
        : c.subject === 'history'
          ? isChoice(d.type) ? { by: 'cross', also: 'facts', ...vote } : { by: 'review' }
          : { by: 'cross', also: isChoice(d.type) ? 'exact' : sameValue(d.value ?? d.plain, d.value ?? d.plain) !== null ? 'numeric' : 'judge', ...vote }
      out.push({
        pointKey: p.key,
        type: d.type,
        stem: d.stem,
        ...(d.options ? { options: d.options } : {}),
        content: d.answer,
        spec: specFor(d, pr.spec, pr.blank),
        source: pr.status === 'pass' ? 'code_verified' : 'ai_consensus',
        solution: d.type === 'short_text' || d.type === 'essay' ? essaySolution(d) : solutionText(d.solution, d.answer),
        rubric: d.rubric,
        check,
      })
      seen.add(keyOf(d))
      have.set(d.type, (have.get(d.type) ?? 0) + 1)
    }
  }
  return { questions: [...out, ...extra], rejected }
}

/** 人工编写的题 → FinalQuestion */
function manualQuestion(p: PointSpec, m: NonNullable<PointSpec['manual']>[number]): FinalQuestion {
  const choice = m.type === 'choice_single' || m.type === 'choice_multi'
  const plain = m.plain?.replace(/\s/g, '')
  const spec: AnswerSpec = choice
    ? { type: 'choice', keys: m.answer.split('') }
    : plain && /^-?\d+(\/\d+)?$/.test(plain)
      ? { type: 'scalar', value: plain }
      : { type: 'text', value: m.plain ?? m.answer.replace(/\$/g, '') }
  return {
    pointKey: p.key,
    type: m.type,
    stem: m.stem,
    ...(m.options ? { options: m.options } : {}),
    content: m.answer,
    spec,
    source: 'teacher',
    solution: m.solution,
    rubric: m.rubric ?? null,
    check: { by: 'manual' },
  }
}

/* ============================== 分段计划 ============================== */

function syllabusOf(c: CourseSpec): tutor.SyllabusChapter[] {
  let no = 0
  return c.chapters.map((ch) => ({
    title: ch.title.slice(0, 60),
    lessons: ch.lessons.map((l, i) => {
      no++
      const prev = i > 0 ? [lessonId(c, ch.lessons[i - 1].key)] : []
      const extra = (l.prereqs ?? []).map((k) => lessonId(c, k))
      const keywords = [...new Set(l.points.flatMap((p) => [p.name, ...(p.aliases ?? [])]))].filter((k) => k.length <= 30).slice(0, 12)
      return {
        id: lessonId(c, l.key),
        no,
        title: l.title,
        kind: 'exam' as const,
        pointIds: l.points.map((p) => pointId(c, p)),
        prereqs: [...new Set([...prev, ...extra])],
        goal: l.goal,
        keywords,
      }
    }),
  }))
}

async function buildPlans(c: CourseSpec, llm: LlmClientExt, chapters: tutor.SyllabusChapter[], questions: FinalQuestion[]): Promise<tutor.LessonPlan[]> {
  const lessons = chapters.flatMap((ch) => ch.lessons)
  const byId = new Map(lessons.map((l) => [l.id, l]))
  const specs = new Map(allPoints(c).map((p) => [pointId(c, p), p]))
  const stems = (pid: string) => {
    const qs = questions.filter((q) => q.pointKey === specs.get(pid)!.key)
    // 先给计算、简答这类能看出考法的题
    return [...qs.filter((q) => !isChoice(q.type)), ...qs.filter((q) => isChoice(q.type))].slice(0, 2).map((q) => q.stem)
  }
  const plans: tutor.LessonPlan[] = new Array(lessons.length)
  await pool(lessons, 4, async (lesson, i) => {
    const input: tutor.PlanInput = {
      courseName: c.name,
      base: 'zero',
      lesson,
      points: lesson.pointIds.map((id) => {
        const p = specs.get(id)!
        return { id, name: p.name, aliases: p.aliases ?? [], stems: stems(id) }
      }),
      prereqTitles: lesson.prereqs.map((id) => byId.get(id)?.title).filter((t): t is string => !!t),
      before: lessons.filter((l) => l.no < lesson.no).slice(-8).map((l) => ({ no: l.no, title: l.title, goal: l.goal })),
      after: lessons.filter((l) => l.no > lesson.no).slice(0, 5).map((l) => ({ no: l.no, title: l.title })),
    }
    const { user, pointRefs } = tutor.buildPlanUser(input)
    const r = await llm.chatJson({
      step: tutor.PLAN_STEP,
      promptVersion: tutor.PLAN_VERSION,
      system: tutor.PLAN_SYSTEM,
      user,
      // 课堂同一套校验，再加一条：不能出现学校名之类（包里的文字都要过扫描）
      validate: (raw) => {
        const segs = tutor.makePlanValidator(input, pointRefs)(raw)
        const bad = forbiddenIn(segs.map((x) => [x.title, x.goal, ...x.keywords].join(' ')).join('\n'))
        if (bad) throw new Error(`分段计划里${bad}，换一种说法，不写任何具体学校的名称`)
        return segs
      },
      temperature: 0.3,
      maxTokens: 3000,
      thinking: 'disabled',
    })
    const packText = (s: string) => secondBatch.includes(c) ? s.replace(/往年/g, '常见').replace(/真题/g, '例题') : s
    const segs = r.data.map((s) => ({ ...s, title: packText(s.title), goal: packText(s.goal), keywords: s.keywords.map(packText), family: null }))
    plans[i] = tutor.toLessonPlan(lesson.id, segs)
  })
  return plans
}

/* ============================== 组卷和打包 ============================== */

const TYPE_ORDER: QType[] = ['choice_single', 'choice_multi', 'blank', 'math_steps', 'short_text', 'essay']
const CN = '一二三四五六七八九十'
const TIER_RANK = { must: 0, key: 1, low: 2 } as const

interface PackQuestion extends Question {
  paperId: string
}

interface Placed {
  q: FinalQuestion
  paperId: string
  section: string
  no: number
  score: number
}

function scaleRubric(r: RubricItem[] | null, score: number): RubricItem[] | null {
  if (!r) return null
  const sum = r.reduce((n, x) => n + x.score, 0)
  if (Math.abs(sum - score) < 1e-9) return r
  let left = score
  return r.map((x, i) => {
    const s = i === r.length - 1 ? Math.round(left * 2) / 2 : Math.max(0.5, Math.round((x.score / sum) * score * 2) / 2)
    left -= s
    return { text: x.text, score: s }
  })
}

/** 两套模拟卷从题库里挑（照大纲的卷子结构）；剩下的按章放进练习卷 */
function placeQuestions(c: CourseSpec, all: FinalQuestion[]): { placed: Placed[]; papers: { id: string; year?: string; code?: string; title: string; minutes?: number; total?: number }[]; mockIds: string[] } {
  const points = allPoints(c)
  const pointOrder = new Map(points.map((p, i) => [p.key, i]))
  const tierOf = new Map(points.map((p) => [p.key, p.tier]))
  const chapterOf = new Map<string, number>()
  c.chapters.forEach((ch, ci) => ch.lessons.forEach((l) => l.points.forEach((p) => chapterOf.set(p.key, ci))))
  const used = new Set<FinalQuestion>()
  const placed: Placed[] = []
  const papers: { id: string; year?: string; code?: string; title: string; minutes?: number; total?: number }[] = []
  const mockIds = [1, 2].map((m) => `${c.prefix}-mock${m}`)
  const mockPoints = [new Set<string>(), new Set<string>()]
  const mockNo = [new Map<number, number>(), new Map<number, number>()]
  // 候选：必考在前，程序核对过的在前，按章交替（让一套卷覆盖更多章）
  const ranked = (type: QType) =>
    all
      .filter((q) => q.type === type && !used.has(q))
      .sort((a, b) =>
        TIER_RANK[tierOf.get(a.pointKey)!] - TIER_RANK[tierOf.get(b.pointKey)!] ||
        Number(b.source === 'code_verified') - Number(a.source === 'code_verified') ||
        pointOrder.get(a.pointKey)! - pointOrder.get(b.pointKey)!,
      )
  c.mock.sections.forEach((s, si) => {
    for (let k = 0; k < s.count; k++) {
      for (const m of [0, 1]) {
        const cands = ranked(s.response)
        // 同一套卷里一个知识点只出一次；章节尽量轮着来
        const lastChapter = [...placed].reverse().find((x) => x.paperId === mockIds[m])?.q.pointKey
        const pick = cands.find((q) => !mockPoints[m].has(q.pointKey) && chapterOf.get(q.pointKey) !== (lastChapter ? chapterOf.get(lastChapter) : -1))
          ?? cands.find((q) => !mockPoints[m].has(q.pointKey))
          ?? cands[0]
        if (!pick) throw new Error(`${c.id}：${s.title}的题不够组两套模拟卷`)
        used.add(pick)
        mockPoints[m].add(pick.pointKey)
        const no = (mockNo[m].get(si) ?? 0) + 1
        mockNo[m].set(si, no)
        placed.push({ q: pick, paperId: mockIds[m], section: s.title, no, score: s.score })
      }
    }
  })
  const total = c.mock.sections.reduce((n, s) => n + s.count * s.score, 0)
  // 「年份」写成模拟卷的名字：练习页按它排在最前，模拟冲刺照「最近一套」（按年份排最后的一套）的结构出卷。
  // 用数字编号，按码位和按拼音排都是 1 在 2 前面
  mockIds.forEach((id, m) => papers.push({ id, year: `模拟卷 ${m + 1}`, title: `模拟卷 ${m + 1}`, minutes: c.mock.minutes, total }))

  c.chapters.forEach((ch, ci) => {
    const id = `${c.prefix}-c${ci + 1}`
    const qs = all.filter((q) => !used.has(q) && chapterOf.get(q.pointKey) === ci)
    if (!qs.length) return
    papers.push({ id, code: `第${ci + 1}章`, title: `第${ci + 1}章 ${ch.title}` })
    let sec = 0
    for (const t of TYPE_ORDER) {
      const list = qs.filter((q) => q.type === t).sort((a, b) => pointOrder.get(a.pointKey)! - pointOrder.get(b.pointKey)!)
      if (!list.length) continue
      const title = `${CN[sec++]}、${TYPE_NAME[t]}`
      list.forEach((q, i) => {
        used.add(q)
        placed.push({ q, paperId: id, section: title, no: i + 1, score: SCORE[t] })
      })
    }
  })
  if (used.size !== all.length) throw new Error(`${c.id}：有 ${all.length - used.size} 道题没放进卷子`)
  return { placed, papers, mockIds }
}

const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')

export async function writePack(c: CourseSpec, all: FinalQuestion[], plans: tutor.LessonPlan[]): Promise<{ bytes: Uint8Array; file: PublicCourseFile; questions: PackQuestion[] }> {
  const chapters = syllabusOf(c)
  const { placed, papers, mockIds } = placeQuestions(c, all)
  const questions: PackQuestion[] = []
  const idOf = new Map<FinalQuestion, string>()
  const solutions: Record<string, string> = {}
  const keys: PublicCourseFile['keys'] = {}
  const checks: PublicCourseFile['checks'] = {}
  for (const x of placed) {
    const q = x.q
    const id = extract.questionIdFor(q.stem, q.options)
    if (idOf.has(q) || questions.some((y) => y.id === id)) throw new Error(`${c.id}：题目 id 重复（${q.stem.slice(0, 30)}）`)
    idOf.set(q, id)
    const rubric = scaleRubric(q.rubric, x.score)
    const program = q.source === 'code_verified' && !isChoice(q.type) && q.spec.type !== 'text'
    // 练习页优先读程序核过的题目自带答案。给人看的正文带上步骤，判分仍用原来的结构化答案。
    const reasoning = q.solution.split(/^(?:答案|结论)[:：]/m, 1)[0].trim()
    const content = secondBatch.includes(c) && q.source === 'code_verified'
      ? `${q.content}\n\n${reasoning}`
      : q.content
    questions.push({
      id,
      paperId: x.paperId,
      section: x.section,
      no: x.no,
      score: x.score,
      displayType: TYPE_NAME[q.type],
      stimulus: 'none',
      response: q.type,
      stem: q.stem,
      ...(q.options ? { options: q.options } : {}),
      answer: { content, spec: q.spec, source: q.source, confidence: q.source === 'code_verified' ? 1 : 0.9 },
      grading: rubric && !program
        ? { strategy: 'rubric_points', points: rubric.map((r) => ({ text: r.text, weight: r.score })) }
        : { strategy: isChoice(q.type) ? 'exact' : program ? 'numeric' : 'exact' },
      ...(q.family ? { familyId: q.family } : {}),
      srcBlockIds: [],
    })
    solutions[id] = q.solution
    checks[id] = q.check
    // 判分要按要点的题（简答、论述、答案是文字的计算题，含母题里答案是文字的）：参考答案和评分要点给模拟冲刺用，
    // 模拟冲刺不再花钱给它配答案（mock/assemble.ts 的 ownKey 只认程序能判的答案）
    if (q.type === 'short_text' || q.type === 'essay' || (q.type === 'math_steps' && q.spec.type === 'text')) {
      const r = rubric ?? scaleRubric([{ text: '列式和关键步骤正确', score: 6 }, { text: '最终结果正确', score: 4 }], x.score)!
      keys[id] = { answer: q.content, reference: q.solution, rubric: r }
    }
  }
  const points = allPoints(c).map((p) => ({
    id: pointId(c, p),
    name: p.name,
    aliases: p.aliases ?? [],
    tier: p.tier,
    stats: { papersHit: 0, papersTotal: 0, totalScore: 0, avgScorePerPaper: 0, responseTypes: [] },
    questionIds: placed.filter((x) => x.q.pointKey === p.key).map((x) => idOf.get(x.q)!),
    slideRefs: [],
    origin: 'pack' as const,
  }))
  for (const p of points) if (p.questionIds.length < MIN_PER_POINT) throw new Error(`${c.id}：知识点「${p.name}」只有 ${p.questionIds.length} 道题`)
  const pointsHash = tutor.pointsHash(points.map((p) => ({ id: p.id, name: p.name, tier: p.tier, questionIds: p.questionIds })))
  const paperRows = papers.map((p) => {
    const sum = placed.filter((x) => x.paperId === p.id).reduce((n, x) => n + x.score, 0)
    return {
      id: p.id,
      sourceId: p.id,
      ...(p.year ? { year: p.year } : {}),
      ...(p.code ? { code: p.code } : {}),
      kind: 'unknown',
      header: { title: p.title, ...(p.minutes ? { minutes: p.minutes } : {}), ...(p.total ? { totalScore: p.total } : {}) },
      scoreCheck: { expected: p.total ?? null, actual: sum, ok: p.total ? sum === p.total : true },
    }
  })
  const file: PublicCourseFile = PublicCourseFileSchema.parse({
    format: 1,
    id: c.id,
    version: c.version,
    name: c.name,
    intro: c.intro,
    note: c.note,
    chapters: c.chapters.map((ch) => ({ title: ch.title, pointIds: ch.lessons.flatMap((l) => l.points.map((p) => pointId(c, p))) })),
    points: Object.fromEntries(allPoints(c).map((p) => [pointId(c, p), { tier: p.tier, description: displayDesc(c.id, p.key, p.desc) }])),
    solutions,
    keys,
    checks,
    mockPaperIds: mockIds,
  } satisfies PublicCourseFile)
  const manifest = {
    formatVersion: 1,
    course: { name: c.name },
    years: [],
    contributors: ['Inklamp'],
    license: LICENSE,
    createdAt: BUILD_DATE,
    promptVersions: { ...extract.PROMPT_VERSIONS, public_draft: 'public-draft-v1', public_cross: 'public-cross-v1', public_facts: 'public-facts-v1' },
    includesOriginals: false,
  }
  const zip = new JSZip()
  const date = new Date(BUILD_DATE)
  const add = (name: string, text: string) => zip.file(name, text, { date })
  add('manifest.json', JSON.stringify(manifest, null, 2))
  add('papers.jsonl', jsonl(paperRows))
  add('questions.jsonl', jsonl(questions))
  add('points.jsonl', jsonl(points))
  add('overrides.jsonl', '')
  add('sources.jsonl', '')
  add('syllabus.json', JSON.stringify({ version: 1, pointsHash, chapters }, null, 2))
  add('lesson_plans.jsonl', jsonl(plans.map((p) => ({ version: 1, lessonId: p.lessonId, segments: p.segments }))))
  add('clips.jsonl', '')
  add(PUBLIC_COURSE_FILE, JSON.stringify(file))
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } })
  return { bytes, file, questions }
}

/* ============================== 主流程 ============================== */

function reviewMarkdown(c: CourseSpec, qs: FinalQuestion[], rejected: Rejected[]): string {
  const L = [`# ${c.name}：${qs.length} 道题，不收 ${rejected.length} 道`, '']
  for (const p of allPoints(c)) {
    L.push(`## ${p.name}（${p.tier}）`, '')
    for (const q of qs.filter((x) => x.pointKey === p.key)) {
      const ck = q.check as { by: string; kind?: string; also?: string; vote?: true }
      L.push(`- **${TYPE_NAME[q.type]}** [${ck.by}${ck.kind ? `:${ck.kind}` : ''}${ck.also ? `:${ck.also}` : ''}${ck.vote ? ':vote' : ''}] ${q.stem.replace(/\n/g, ' ')}`)
      q.options?.forEach((o, i) => L.push(`  ${'ABCDE'[i]}. ${o}`))
      L.push(`  答案：${q.content.replace(/\n/g, ' ')}`)
      L.push(`  解答：${q.solution.replace(/\n/g, ' ⏎ ')}`)
      if (q.rubric) L.push(`  要点：${q.rubric.map((r) => `${r.text}（${r.score}）`).join('；')}`)
    }
    const rj = rejected.filter((r) => r.pointKey === p.key)
    if (rj.length) {
      L.push('', '不收：')
      for (const r of rj) L.push(`- [第${r.round}轮 ${TYPE_NAME[r.type]}] ${r.reason}｜${r.stem.replace(/\n/g, ' ').slice(0, 160)}｜答案 ${r.answer.slice(0, 80)}`)
    }
    L.push('')
  }
  return L.join('\n')
}

/** --offline：只放行课堂分段计划的请求，其余（出题、核对）直接失败 */
const offlineFetch: typeof fetch = async (input, init) => {
  const body = typeof init?.body === 'string' ? init.body : ''
  if (body.includes(JSON.stringify(tutor.PLAN_SYSTEM).slice(1, 40))) return fetch(input, init)
  throw new Error('只用缓存：这次调用缓存里没有')
}

export async function buildCourse(c: CourseSpec, llm: LlmClientExt): Promise<{ bytes: Uint8Array; file: PublicCourseFile; questions: FinalQuestion[]; rejected: Rejected[]; plans: tutor.LessonPlan[] }> {
  const tasks = c.chapters.flatMap((chapter) => chapter.lessons.flatMap((lesson) => lesson.points.map((point) => ({ chapter, lesson, point }))))
  const results: PointResult[] = new Array(tasks.length)
  await pool(tasks, 4, async (t, i) => {
    results[i] = await buildPoint(c, llm, t, t.point)
    const n = results[i].questions.length
    console.log(`  ${t.point.name}：${n} 道${results[i].rejected.length ? `（不收 ${results[i].rejected.length}）` : ''}${n < MIN_PER_POINT ? '  ← 不够' : ''}`)
  })
  const questions = results.flatMap((r) => r.questions)
  const rejected = results.flatMap((r) => r.rejected)
  const short = tasks.filter((_, i) => results[i].questions.length < MIN_PER_POINT)
  if (short.length) {
    throw Object.assign(new Error(`${c.id}：这些知识点的题不够 ${MIN_PER_POINT} 道：${short.map((t) => t.point.name).join('、')}`), { questions, rejected })
  }
  const chapters = syllabusOf(c)
  console.log(`  分段计划 ${chapters.reduce((n, ch) => n + ch.lessons.length, 0)} 节`)
  const plans = await buildPlans(c, llm, chapters, questions)
  const { bytes, file } = await writePack(c, questions, plans)
  return { bytes, file, questions, rejected, plans }
}

async function main() {
  const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
  const only = arg('course')
  const budget = Number(arg('budget') ?? process.env.EVAL_BUDGET ?? '0.95')
  // 只用缓存出题（这门课的钱快用完时）：出题和核对的调用不发出去（当作没做成），只放行课堂分段计划
  const offline = process.argv.includes('--offline')
  const cacheOnly = process.argv.includes('--cache-only')
  const connection = cacheOnly ? undefined : liveConnection(sol)
  mkdirSync(work, { recursive: true })
  mkdirSync(OUT_DIR, { recursive: true })
  const reviewer = { provider: 'openai' as const, model: tutor.AUDIT_MODEL }
  const courses = COURSES.filter((c) => !only || c.id === only)
  if (!courses.length) throw new Error(`没有这门课：${only}`)
  for (const c of courses) {
    const batchTwo = secondBatch.includes(c)
    diskCheck(work)
    const current = join(work, 'build')
    // 早期题库的离线重建继续读取原缓存，任何缺项都不会发起请求。
    const legacy = cacheOnly && !existsSync(join(current, 'cache', c.id))
    const genDir = legacy ? join(ROOT, '.data', batchTwo ? 'm3b' : 'm2m', 'gen') : current
    const dir = join(current, c.id)
    mkdirSync(dir, { recursive: true })
    // 第二批按课累计记录真实调用，重试也计入本门预算。
    const ledger = join(dir, 'usage.jsonl')
    const previous = batchTwo && existsSync(ledger)
      ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean).reduce((sum, line) => sum + Number(JSON.parse(line).yuan), 0)
      : 0
    const client = llmMod.createLlmClient({
      apiKey: connection?.key ?? 'cache-only',
      baseUrl: connection?.base.href ?? llmMod.PROVIDERS.openai.baseUrl,
      provider: legacy ? 'deepseek' : 'openai',
      defaultModel: legacy ? 'deepseek-flash' : sol.model,
      prices: { [sol.model]: livePrice(sol), [reviewer.model]: livePrice(reviewer) },
      cacheDir: join(genDir, 'cache', c.id),
      budgetYuan: cacheOnly ? 0 : budget,
      initialSpentYuan: previous,
      onUsage: (r) => {
        if (batchTwo && !r.cached) appendFileSync(ledger, JSON.stringify({ step: r.step, requests: r.requests, yuan: r.costYuan }) + '\n')
      },
      thinking: 'disabled',
      ...(cacheOnly ? { fetchImpl: async () => { throw new Error('只用缓存：缺少题库录制') } } : offline ? { fetchImpl: offlineFetch } : {}),
    })
    const llm: LlmClientExt = { ...client, chatJson<T>(req: ChatJsonRequest<T>) {
      const review = /^public_(?:cross|judge|facts):/.test(req.step)
      return client.chatJson(legacy ? req : { ...req, model: review ? reviewer.model : sol.model })
    } }
    console.log(`\n${c.name}（${allPoints(c).length} 个知识点，${allLessons(c).length} 节课）${offline ? '（只用缓存出题）' : ''}`)
    const t0 = Date.now()
    let r: Awaited<ReturnType<typeof buildCourse>>
    try {
      r = await buildCourse(c, llm)
    } catch (e) {
      const x = e as { questions?: FinalQuestion[]; rejected?: Rejected[] }
      if (x.questions && x.rejected) writeFileSync(join(dir, 'review.md'), reviewMarkdown(c, x.questions, x.rejected))
      console.log(`  这次花费 ¥${(llm.spentYuan() - previous).toFixed(4)}`)
      throw e
    }
    const out = join(OUT_DIR, `${c.id}.cpack`)
    // 题库、分段计划和审稿均成功才替换随软件分发的整包。
    const { publishPack, reviewPack } = await import('./scripts.ts')
    r.bytes = await reviewPack(r.bytes, auditLive('author', cacheOnly), auditLive('reviewer', cacheOnly))
    await publishPack(c.id, r.bytes)
    const usage = llm.usage()
    const summary = {
      id: c.id,
      name: c.name,
      chapters: c.chapters.length,
      lessons: allLessons(c).length,
      points: allPoints(c).length,
      tiers: { must: allPoints(c).filter((p) => p.tier === 'must').length, key: allPoints(c).filter((p) => p.tier === 'key').length, low: allPoints(c).filter((p) => p.tier === 'low').length },
      questions: r.questions.length,
      byType: Object.fromEntries(TYPE_ORDER.map((t) => [t, r.questions.filter((q) => q.type === t).length]).filter(([, n]) => n)),
      byCheck: r.questions.reduce<Record<string, number>>((m, q) => {
        const ck = q.check as { by: string; also?: string; vote?: true }
        const k = `${ck.by}${ck.by === 'cross' ? `:${ck.also ?? ''}` : ''}${ck.vote ? ':vote' : ''}`
        m[k] = (m[k] ?? 0) + 1
        return m
      }, {}),
      rejected: r.rejected.length,
      rejectedReasons: r.rejected.reduce<Record<string, number>>((m, x) => {
        const k = x.reason.replace(/（.*$/, '').replace(/：.*$/, '').slice(0, 20)
        m[k] = (m[k] ?? 0) + 1
        return m
      }, {}),
      plans: r.plans.length,
      bytes: r.bytes.byteLength,
      spentYuan: Math.round((llm.spentYuan() - previous) * 10000) / 10000,
      calls: usage.length,
      cachedCalls: usage.filter((u) => u.cached).length,
      seconds: Math.round((Date.now() - t0) / 1000),
    }
    writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2))
    writeFileSync(join(dir, 'review.md'), reviewMarkdown(c, r.questions, r.rejected))
    console.log(`  → ${out}（${(r.bytes.byteLength / 1024).toFixed(1)} KB）题 ${summary.questions}，不收 ${summary.rejected}，这次花费 ¥${summary.spentYuan}`)
  }
  if (!only) await (await import('./report.ts')).writeScriptReport()
  if (!existsSync(OUT_DIR)) throw new Error('没写出来')
}

if (import.meta.main) await main()
