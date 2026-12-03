/**
 * 公共课包的出题和核对（模型部分）：
 * - draftPoint：按知识点让模型起草几道题（题干、选项、答案、解答、评分要点；理工课带程序核对用的 check，
 *   近代史带逐条史实 facts）；
 * - crossSolve：另一次调用只看题目独立作答（不给答案），代码比对；
 * - judge：两份答案写法不同、代码比不了时，让模型只判断「是不是同一个结果」；
 * - factCheck：近代史题的史实逐条核对（时间、人物、事件、会议和文件名），不确定按错处理。
 * 都走 core 的 LLM 客户端（本地缓存：同样的输入第二次不花钱）。提示词里不放任何资料原文。
 */
import type { LlmClientExt } from '../../packages/core/src/llm/client.ts'
import { mock } from '../../packages/core/src/index.ts'
import { checkNumeric } from './numeric.ts'
import type { ChapterSpec, CourseSpec, LessonSpec, PointSpec, QType } from './spec.ts'
import { SCORE, TYPE_NAME, usesNumericCheck } from './spec.ts'

export const DRAFT_VERSION = 'public-draft-v1'
export const CROSS_VERSION = 'public-cross-v1'
export const JUDGE_VERSION = 'public-judge-v1'
export const FACTS_VERSION = 'public-facts-v1'

/** 不能出现的字（学校、老师称呼、卷号、教材出版信息）；包里全部文字的扫描测试用同一份 */
export const FORBIDDEN: { re: RegExp; what: string }[] = [
  { re: /大学|学院|学校|中学|高校|学堂|书院|军校|University|College|Institute|School/i, what: '学校' },
  { re: /命题人|出卷人|任课教师|审核人|试卷编号|卷号|[AB]\s*卷/, what: '卷号' },
  { re: /出版社|ISBN|主编|编著|第\s*[一二三四五六七八九十\d]+\s*版|教材第/, what: '教材出版信息' },
  { re: /(?:期末|期中|考研|真题)[^。\n]{0,6}(?:20\d\d|19\d\d)|20\d\d\s*[-–—~至]\s*20\d\d\s*学年|学年第[一二]学期/, what: '真实卷子的年份' },
]
/** 不是学校的固定说法（洋务派的口号） */
const ALLOW = [/中学为体/g, /西学为用/g]
const SURNAMES = '张王李赵刘陈杨黄周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文'
const TEACHER = new RegExp(`[${SURNAMES}][\\u4e00-\\u9fa5]?(?:老师|教授|讲师)`)

/** 一段文字里出现了不该出现的东西：返回说明，没有返回 null */
export function forbiddenIn(text: string): string | null {
  // 只放行课程名整个字段。带院校前缀或系名的文字仍须扫描。
  if (text === '大学物理（上）') return null
  let t = text
  for (const re of ALLOW) t = t.replace(re, '')
  for (const f of FORBIDDEN) if (f.re.test(t)) return `出现了${f.what}（${f.re.exec(t)![0]}）`
  if (TEACHER.test(t)) return `出现了老师的称呼（${TEACHER.exec(t)![0]}）`
  return null
}

export interface RubricItem {
  text: string
  score: number
}

export interface MatrixCheck {
  kind: 'det' | 'rank' | 'inverse' | 'product' | 'solve' | 'nullspace' | 'nullity' | 'eigenvalues'
  A: (string | number)[][]
  B?: (string | number)[][]
}

export interface NumCheck {
  kind: 'derivative' | 'antiderivative' | 'definite' | 'limit' | 'value'
  f: string
  a?: string
  b?: string
  at?: string
  to?: string
  order?: number
}

/** 模型起草的一道题 */
export interface Draft {
  type: QType
  stem: string
  options?: string[]
  /** 选择题：字母（多选如 "AC"）；其他：最终答案（$LaTeX$）或参考答案正文 */
  answer: string
  /** 能直接敲出来的答案写法 */
  plain: string | null
  /** 答案是数时，mathjs 式子 */
  value: string | null
  check: MatrixCheck | NumCheck | null
  solution: string
  rubric: RubricItem[] | null
  facts: string[]
}

const LETTERS = 'ABCDE'

const clean = (s: unknown): string => (typeof s === 'string' ? s.trim() : '')

/** 选项去掉开头的「A.」「A、」「(A)」 */
const stripLabel = (s: string) => s.replace(/^\s*[（(]?[A-Ea-e][)）]?\s*[.、．:：)]\s*/, '').trim()

/* ============================== 起草 ============================== */

function systemFor(c: CourseSpec): string {
  const common = `全部自己编写：不要照搬任何教材、课件、辅导书、习题集或真题的原题原文，情境和数字自己定。
不出现任何学校、老师、教材、出版社的名字，不写真实试卷的年份和卷号。
题目像期末考试卷：题意清楚，条件完整，答案唯一；难度中等。
只考给定的知识点，不超出范围。不用 emoji，不用感叹号。`
  if (c.subject === 'history') {
    return `你是《${c.name}》的任课老师，在给学生编期末复习用的练习题。
${common}
史实（时间、人物、事件、会议、文件名称、数字）必须准确，拿不准的不要写进题目。
评价和意义只用常见的中性说法，不自己发挥，不引申到今天的事。
选择题的干扰项要明显错误但看起来合理，单选题只有一个正确选项，多选题有两个或两个以上正确选项。
${c.guide}

输出 JSON：{"questions":[每道题一个对象]}，按要求的顺序，每道题：
- type：题型，和要求的一致
- stem：题干。选择题不要把选项写进题干
- options：单选题 4 个选项，多选题 4 或 5 个选项（不带 A. 这样的前缀）；简答、论述写 null
- answer：选择题写正确选项的字母（多选写成 "ACD"）；简答、论述写参考答案（分点写，每点一句话）
- solution：解析。选择题说明正确选项为什么对、错误选项错在哪（2–4 句）；简答、论述写答题思路（1–2 句）
- rubric：简答、论述写 3–5 条评分要点 [{"text":"要点","score":分值}]，分值加起来等于题目分值；选择题写 null
- facts：这道题和答案用到的史实，逐条写成短句（时间 + 人物 / 事件 / 会议 / 文件，每条不超过 40 个字），2–6 条`
  }
  return `你是《${c.name}》的任课老师，在给学生编期末复习用的练习题。
${common}
题干、选项、答案用中文和 $LaTeX$ 公式（行内用 $…$）。
${c.guide}

输出 JSON：{"questions":[每道题一个对象]}，按要求的顺序，每道题：
- type：题型，和要求的一致
- stem：题干。选择题不要把选项写进题干；填空题只留一个空，用 ____ 表示
- options：单选题 4 个选项（不带 A. 这样的前缀）；其他题写 null
- answer：选择题写正确选项的字母；填空题和计算题写最终答案（$LaTeX$）
- plain：填空题、计算题最终答案的纯文本写法，学生能直接用键盘敲出来，例如 1/2、-3、e^2-1、2x+1；答案不止一个值或写不成一行时写 null；选择题写 null
- value：答案是一个数时，用 mathjs 能算的式子写出它的值，例如 "1/2"、"sqrt(2)/2"、"pi/4"、"e-1"、"log(2)"（log 是自然对数）；答案不是一个数时写 null
- check：能用程序核对时按上面的说明写，否则写 null
- solution：解答，2–6 步，一步一行，写清每步做什么、得到什么，最后一行写「答案：……」
- rubric：计算题写 2–4 条评分要点 [{"text":"要点","score":分值}]，分值加起来等于题目分值；选择题、填空题写 null
- facts：写 []`
}

export interface DraftRequest {
  course: CourseSpec
  chapter: ChapterSpec
  lesson: LessonSpec
  point: PointSpec
  types: QType[]
  /** 已经有的题（不要重复） */
  existing: string[]
  /** 第几轮（重出时换缓存键） */
  round: number
}

function draftUser(r: DraftRequest): string {
  const p = r.point
  const L = [
    `课程：${r.course.name}`,
    `章：${r.chapter.title}`,
    `课：${r.lesson.title}`,
    `知识点：${p.name}${p.aliases?.length ? `（又称${p.aliases.join('、')}）` : ''}`,
    `知识点说明：${p.desc}`,
    `重要程度：${p.tier === 'must' ? '必考' : p.tier === 'key' ? '重点' : '了解'}`,
  ]
  if (p.hint) L.push(`出题提示：${p.hint}`)
  L.push('', '要出的题（按顺序）：')
  r.types.forEach((t, i) => L.push(`${i + 1}. ${TYPE_NAME[t]}（type=${t}，${SCORE[t]} 分）`))
  if (r.existing.length) {
    L.push('', '已经有这些题了，新题的情境和数字都要不一样：')
    for (const s of r.existing.slice(0, 8)) L.push(`- ${s.replace(/\s+/g, ' ').slice(0, 120)}`)
  }
  return L.join('\n')
}

function rubricOf(raw: unknown, score: number): RubricItem[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 6) return null
  const items: RubricItem[] = []
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>
    const text = clean(o.text)
    const s = Number(o.score)
    if (!text || text.length > 200 || !Number.isFinite(s) || s <= 0) return null
    items.push({ text, score: s })
  }
  // 分值按题目分值缩放（模型偶尔加不对）
  const sum = items.reduce((n, x) => n + x.score, 0)
  if (Math.abs(sum - score) > 1e-9) {
    let left = score
    items.forEach((x, i) => {
      x.score = i === items.length - 1 ? Math.round(left * 2) / 2 : Math.max(0.5, Math.round((x.score / sum) * score * 2) / 2)
      left -= x.score
    })
    if (items.some((x) => x.score <= 0)) return null
  }
  return items
}

function checkOf(raw: unknown, c: CourseSpec): MatrixCheck | NumCheck | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (c.check === 'matrix' && typeof o.kind === 'string' && Array.isArray(o.A)) return { kind: o.kind as MatrixCheck['kind'], A: o.A as MatrixCheck['A'], ...(Array.isArray(o.B) ? { B: o.B as MatrixCheck['A'] } : {}) }
  if (usesNumericCheck(c) && typeof o.kind === 'string' && typeof o.f === 'string') {
    if (!['derivative', 'antiderivative', 'definite', 'limit', 'value'].includes(o.kind)) return null
    const s = (k: string) => (o[k] === undefined || o[k] === null || o[k] === '' ? undefined : String(o[k]))
    return {
      kind: o.kind as NumCheck['kind'],
      f: o.f,
      ...(s('a') !== undefined ? { a: s('a') } : {}),
      ...(s('b') !== undefined ? { b: s('b') } : {}),
      ...(s('at') !== undefined ? { at: s('at') } : {}),
      ...(s('to') !== undefined ? { to: s('to') } : {}),
      ...(Number.isInteger(o.order) ? { order: o.order as number } : {}),
    }
  }
  return null
}

/** 程序核对的结果对不上时给模型的说明；对得上、或者程序算不了返回 null */
function checkFeedback(c: CourseSpec, stem: string, check: MatrixCheck | NumCheck, claim: string, said: string): string | null {
  if (c.check === 'matrix') {
    const ck = check as MatrixCheck
    if (!(mock.CHECK_KINDS as readonly string[]).includes(ck.kind)) return null
    const r = mock.runCheck(ck as mock.CheckSpec)
    if (!r || !mock.stemHasMatrices(stem, ck as mock.CheckSpec)) return null
    if (mock.claimMatches(r, said) || mock.claimMatches(r, claim)) return null
    return `按 check 里的矩阵用程序算（${ck.kind}），结果是 ${r.content}，和你的答案 ${said} 不一样。先确认 check 算的量就是题目问的量（不是的话 check 写 null），再重算答案和解答`
  }
  if (usesNumericCheck(c)) {
    if (checkNumeric(check as NumCheck, claim) !== false) return null
    return `按 check（${check.kind}）用程序数值核对，和 value 对不上。先确认 check 写的就是题目要算的（几阶导数要写 order，积分上下限、趋向的点要对），再重算答案和解答；拿不准就把 check 写成 null`
  }
  return null
}

export function makeDraftValidator(r: DraftRequest) {
  return (raw: unknown): Draft[] => {
    const list = (raw as { questions?: unknown } | null)?.questions
    if (!Array.isArray(list)) throw new Error('缺少 questions 数组')
    if (list.length !== r.types.length) throw new Error(`要出 ${r.types.length} 道题，现在是 ${list.length} 道`)
    const out: Draft[] = []
    const errs: string[] = []
    list.forEach((x, i) => {
      const o = (x ?? {}) as Record<string, unknown>
      const type = r.types[i]
      const n = i + 1
      if (o.type !== type) errs.push(`第 ${n} 道题的 type 应该是 ${type}`)
      const stem = clean(o.stem)
      if (stem.length < 6 || stem.length > 1500) errs.push(`第 ${n} 道题的题干太短或太长`)
      const choice = type === 'choice_single' || type === 'choice_multi'
      let options: string[] | undefined
      if (choice) {
        options = Array.isArray(o.options) ? o.options.map((s) => stripLabel(clean(s))).filter(Boolean) : []
        const want = type === 'choice_single' ? [4] : [4, 5]
        if (!want.includes(options.length)) errs.push(`第 ${n} 道题要 ${want.join(' 或 ')} 个选项`)
        if (new Set(options).size !== options.length) errs.push(`第 ${n} 道题有重复的选项`)
      }
      let answer = clean(o.answer)
      if (choice) {
        answer = answer.toUpperCase().replace(/[^A-E]/g, '')
        const letters = [...new Set(answer)].sort().join('')
        const max = LETTERS.slice(0, options?.length ?? 4)
        if (!letters || [...letters].some((l) => !max.includes(l))) errs.push(`第 ${n} 道题的答案要写选项字母`)
        if (type === 'choice_single' && letters.length !== 1) errs.push(`第 ${n} 道题是单选，答案只能一个字母`)
        if (type === 'choice_multi' && letters.length < 2) errs.push(`第 ${n} 道题是多选，答案至少两个字母`)
        answer = letters
      } else if (!answer || answer.length > 3000) errs.push(`第 ${n} 道题没有答案`)
      if (type === 'blank' && !/_{3,}/.test(stem)) errs.push(`第 ${n} 道填空题的题干要用 ____ 表示空`)
      const solution = clean(o.solution)
      if (solution.length < 4 || solution.length > 3000) errs.push(`第 ${n} 道题没有解答或太长`)
      const needRubric = type === 'math_steps' || type === 'short_text' || type === 'essay'
      const rubric = needRubric ? rubricOf(o.rubric, SCORE[type]) : null
      if (needRubric && !rubric) errs.push(`第 ${n} 道题要 2–5 条评分要点，分值是正数`)
      const facts = Array.isArray(o.facts) ? o.facts.map(clean).filter((s) => s && s.length <= 80) : []
      if (r.course.subject === 'history' && (facts.length < 2 || facts.length > 8)) errs.push(`第 ${n} 道题要写 2–6 条 facts`)
      const text = [stem, ...(options ?? []), answer, solution, ...(rubric ?? []).map((x) => x.text)].join('\n')
      const bad = forbiddenIn(text)
      if (bad) errs.push(`第 ${n} 道题${bad}，换一种写法`)
      // 程序核对对不上：让模型自己查（check 写错了就改 check，答案算错了就改答案和解答）。
      // 改过之后照样要另一次独立作答对得上才收，模型为了凑 check 改错的题过不了那一关
      const check = choice ? null : checkOf(o.check, r.course)
      const claim = choice ? '' : String(o.value ?? '').trim() || clean(o.plain)
      if (check && claim) {
        const msg = checkFeedback(r.course, stem, check, claim, clean(o.plain) || answer)
        if (msg) errs.push(`第 ${n} 道题：${msg}`)
      }
      if (r.point.requireCheck && type === 'math_steps' && !check) errs.push(`第 ${n} 道题要写 check，题干里写出系数矩阵和常数项`)
      out.push({
        type,
        stem,
        ...(options ? { options } : {}),
        answer,
        plain: choice ? null : clean(o.plain) || null,
        value: choice ? null : o.value === null || o.value === undefined ? null : String(o.value).trim() || null,
        check,
        solution,
        rubric,
        facts,
      })
    })
    if (errs.length) throw new Error(errs.join('；'))
    return out
  }
}

export async function draftPoint(llm: LlmClientExt, r: DraftRequest): Promise<Draft[]> {
  const res = await llm.chatJson({
    step: `public_draft:${r.course.id}`,
    promptVersion: `${DRAFT_VERSION}${r.round > 1 ? `#r${r.round}` : ''}`,
    system: systemFor(r.course),
    user: draftUser(r),
    validate: makeDraftValidator(r),
    temperature: 0.6,
    maxTokens: r.point.think ? 12000 : 6000,
    thinking: r.point.think ? 'low' : 'disabled',
  })
  return res.data
}

/* ============================== 独立作答 ============================== */

export interface CrossAnswer {
  i: number
  answer: string
  value: string | null
}

const CROSS_SYSTEM = `你是另一位任课老师，独立做下面几道题，核对别人出的题。只看题目自己算，不要猜出题人的答案。
每道题给出：
- i：题号
- work：关键步骤，最多 4 行（选择题写判断依据）
- answer：选择题写正确选项的字母（多选写成 "AC"）；其他题写最终答案（$LaTeX$）
- value：答案是一个数时，用 mathjs 能算的式子写出它的值（例如 "3/8"、"sqrt(3)/2"、"e^2-1"、"log(2)"，log 是自然对数）；答案是含 x 的式子时写成 mathjs 式子（不带 +C）；都不是时写 null
输出 JSON：{"answers":[...]}，每道题一个，顺序和题号一致。`

export async function crossSolve(llm: LlmClientExt, course: CourseSpec, qs: Pick<Draft, 'type' | 'stem' | 'options'>[], round: number, again = false): Promise<CrossAnswer[]> {
  const L = [`课程：${course.name}`, '']
  qs.forEach((q, i) => {
    L.push(`第 ${i + 1} 题（${TYPE_NAME[q.type]}）`)
    L.push(q.stem)
    q.options?.forEach((o, j) => L.push(`${LETTERS[j]}. ${o}`))
    L.push('')
  })
  const res = await llm.chatJson({
    step: `public_cross:${course.id}`,
    promptVersion: `${CROSS_VERSION}${round > 1 ? `#r${round}` : ''}${again ? '#b' : ''}`,
    system: CROSS_SYSTEM,
    user: L.join('\n'),
    // 第二次独立作答（前两份答案对不上时投票用）：换个温度，免得照搬第一次的错
    temperature: again ? 0.5 : 0.1,
    maxTokens: 3000,
    thinking: 'disabled',
    validate: (raw) => {
      const list = (raw as { answers?: unknown } | null)?.answers
      if (!Array.isArray(list) || list.length !== qs.length) throw new Error(`要回答 ${qs.length} 道题`)
      return list.map((x, i) => {
        const o = (x ?? {}) as Record<string, unknown>
        const answer = clean(o.answer)
        if (!answer) throw new Error(`第 ${i + 1} 题没有答案`)
        return { i: i + 1, answer, value: o.value === null || o.value === undefined ? null : String(o.value).trim() || null }
      })
    },
  })
  return res.data
}

/* ============================== 判断两份答案是否一致 ============================== */

const JUDGE_SYSTEM = `判断每道题的两份答案是不是同一个结果。数学上等价就算一致（写法、顺序、约分、常数写法不同都不算不同；不定积分只差常数也算一致）。
只要有一处结果不同就算不一致。不要重新做题，只比较两份答案。
输出 JSON：{"results":[{"i":题号,"same":true 或 false}]}`

export async function judgeSame(llm: LlmClientExt, course: CourseSpec, items: { stem: string; a: string; b: string }[]): Promise<boolean[]> {
  if (!items.length) return []
  const L: string[] = []
  items.forEach((x, i) => {
    L.push(`第 ${i + 1} 题：${x.stem.replace(/\s+/g, ' ').slice(0, 400)}`)
    L.push(`答案一：${x.a}`)
    L.push(`答案二：${x.b}`)
    L.push('')
  })
  const res = await llm.chatJson({
    step: `public_judge:${course.id}`,
    promptVersion: JUDGE_VERSION,
    system: JUDGE_SYSTEM,
    user: L.join('\n'),
    temperature: 0,
    maxTokens: 800,
    thinking: 'disabled',
    validate: (raw) => {
      const list = (raw as { results?: unknown } | null)?.results
      if (!Array.isArray(list) || list.length !== items.length) throw new Error(`要判断 ${items.length} 道题`)
      return list.map((x, i) => {
        const v = (x as { same?: unknown })?.same
        if (typeof v !== 'boolean') throw new Error(`第 ${i + 1} 题的 same 要写 true 或 false`)
        return v
      })
    },
  })
  return res.data
}

/* ============================== 史实核对 ============================== */

export interface FactVerdict {
  /** 每条史实对不对 */
  facts: boolean[]
  /** 题干、选项、答案里另外发现的史实错误；没有为空字符串 */
  other: string
}

const FACTS_SYSTEM = `你是严格的史实核对员，核对中国近现代史练习题。
对每道题：
1. 逐条判断「史实」里的每一条是否准确（时间精确到题目写的程度，人物、事件、会议、文件名称、数字都要对）。拿不准的按不准确处理。
2. 再通读题干、选项和参考答案，看有没有别的史实错误、选择题的正确答案是否确实正确且唯一（多选题是否恰好是这几项）、评价是否用了常见的中性说法。
输出 JSON：{"results":[{"i":题号,"facts":[true/false,…（和史实条数一样多）],"other":"发现的问题，没有写空字符串"}]}`

export async function factCheck(llm: LlmClientExt, course: CourseSpec, qs: Draft[], round: number): Promise<FactVerdict[]> {
  const L: string[] = []
  qs.forEach((q, i) => {
    L.push(`第 ${i + 1} 题（${TYPE_NAME[q.type]}）`)
    L.push(`题干：${q.stem}`)
    q.options?.forEach((o, j) => L.push(`${LETTERS[j]}. ${o}`))
    L.push(`参考答案：${q.answer}`)
    if (q.type === 'choice_single' || q.type === 'choice_multi') L.push(`解析：${q.solution}`)
    L.push('史实：')
    q.facts.forEach((f, j) => L.push(`  ${j + 1}) ${f}`))
    L.push('')
  })
  const res = await llm.chatJson({
    step: `public_facts:${course.id}`,
    promptVersion: `${FACTS_VERSION}${round > 1 ? `#r${round}` : ''}`,
    system: FACTS_SYSTEM,
    user: L.join('\n'),
    temperature: 0,
    maxTokens: 3000,
    thinking: 'disabled',
    validate: (raw) => {
      const list = (raw as { results?: unknown } | null)?.results
      if (!Array.isArray(list) || list.length !== qs.length) throw new Error(`要核对 ${qs.length} 道题`)
      return list.map((x, i) => {
        const o = (x ?? {}) as Record<string, unknown>
        const facts = Array.isArray(o.facts) ? o.facts : []
        if (facts.length !== qs[i].facts.length || facts.some((f) => typeof f !== 'boolean')) throw new Error(`第 ${i + 1} 题的 facts 要逐条写 true 或 false，共 ${qs[i].facts.length} 条`)
        return { facts: facts as boolean[], other: clean(o.other) }
      })
    },
  })
  return res.data
}
