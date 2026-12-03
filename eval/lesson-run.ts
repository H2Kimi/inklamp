/**
 * M1-B 课堂真实评测：起真实后端进程（只监听 127.0.0.1、真实模型 Key），通过 HTTP 接口按脚本扮演学生：
 *   排课程表 → 完整上 3 节（一节基础课、一节带换数题的考点课、一节接在前两节后面能用上记忆的课）
 *   → 错题本助教聊一道题。学生动作含答错、提问、换讲法、提示、check 答对和答错。
 *
 * 运行：node eval/lesson-run.ts [--fresh] [--budget=0.4] [--label=run2]
 *   数据目录 .data/m1b-lesson（从 .data/m1b-base 拷来，评测结束后保留给页面代理用：课程表、至少 3 节课的分段计划）。
 *   --fresh：重新从 m1b-base 拷一份（保留模型缓存目录，没改过的提示词不再花钱）。
 *   --data=<名字>：换数据目录（.data/<名字>），对着假模型试跑脚本时用。
 *   花费上限按几次运行累计算（记在 .data/m1b-lesson-eval/spent.json），每次运行把剩下的额度设成 LLM_BUDGET_YUAN。
 * 输出（都在 .data/m1b-lesson-eval/，不进仓库，含模型原文）：<label>.json（全部轮次、指标）、<label>.md（可读的对话记录）。
 * Key 只从 .env 读，不打印。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { math } from '../packages/core/src/index.ts'

const ROOT = new URL('..', import.meta.url).pathname
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
// --data=<名字>：换一个数据目录（例如对着假模型试跑脚本时，别把假回复写进正式目录的缓存）
const DATA_NAME = arg('data') ?? 'm1b-lesson'
const BASE_DIR = join(ROOT, '.data', 'm1b-base')
const DATA_DIR = join(ROOT, '.data', DATA_NAME)
const OUT_DIR = join(ROOT, '.data', `${DATA_NAME}-eval`)
const FRESH = process.argv.includes('--fresh') || !existsSync(join(DATA_DIR, 'app.db'))
const TOTAL_BUDGET = Number(arg('budget') ?? '0.4')
const LABEL = arg('label') ?? `run-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`
const PORT = Number(arg('port') ?? '3191')
// --lessons=A,B,C：只上其中几节（默认三节都上）；--no-tutor：不跑错题本助教。用来花小钱复核某一处改动
const ONLY = new Set((arg('lessons') ?? 'A,B,C').split(','))
const NO_TUTOR = process.argv.includes('--no-tutor')
const BASE = `http://127.0.0.1:${PORT}`

mkdirSync(OUT_DIR, { recursive: true })

/* ============================== 数据目录与花费 ============================== */

const spentFile = join(OUT_DIR, 'spent.json')
const spentLog: { label: string; costYuan: number; at: string }[] = existsSync(spentFile) ? JSON.parse(readFileSync(spentFile, 'utf8')) : []
const spentBefore = spentLog.reduce((n, r) => n + r.costYuan, 0)
const remaining = Math.max(0, TOTAL_BUDGET - spentBefore)
if (remaining < 0.02) throw new Error(`评测额度快用完了：已花 ¥${spentBefore.toFixed(4)}，上限 ¥${TOTAL_BUDGET}`)

function dirSpent(): number {
  if (!existsSync(join(DATA_DIR, 'app.db'))) return 0
  const db = new DatabaseSync(join(DATA_DIR, 'app.db'), { readOnly: true })
  try {
    const has = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='llm_calls'").get()
    return has ? Number((db.prepare('SELECT COALESCE(SUM(cost_yuan),0) AS c FROM llm_calls').get() as { c: number }).c) : 0
  } finally {
    db.close()
  }
}

if (FRESH) {
  // 保留模型缓存：没改过的提示词（排课、分段计划、没变的轮次）直接命中
  const cacheKeep = join(ROOT, '.data', `${DATA_NAME}-cache-keep`)
  const cacheDir = join(DATA_DIR, 'cache', 'llm')
  if (existsSync(cacheDir)) {
    rmSync(cacheKeep, { recursive: true, force: true })
    renameSync(cacheDir, cacheKeep)
  }
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  cpSync(BASE_DIR, DATA_DIR, { recursive: true })
  if (existsSync(cacheKeep)) {
    rmSync(cacheDir, { recursive: true, force: true })
    mkdirSync(join(DATA_DIR, 'cache'), { recursive: true })
    renameSync(cacheKeep, cacheDir)
  }
}
const spentInDirBefore = dirSpent()

/* ============================== 起服务、登录 ============================== */

let server: ChildProcess | null = null
let cookie = ''

async function startServer(): Promise<void> {
  const budget = (spentInDirBefore + remaining).toFixed(4)
  server = spawn(process.execPath, [join(ROOT, 'server/src/main.ts')], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR, PORT: String(PORT), LLM_BUDGET_YUAN: budget, PUBLIC_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  server.stderr!.on('data', (d) => process.stderr.write(`[server] ${String(d)}`))
  const link = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('服务 20 秒没起来')), 20_000)
    server!.stdout!.on('data', (d) => {
      out += String(d)
      const m = /(http:\/\/127\.0\.0\.1:\d+\/login\?code=[\w-]+)/.exec(out)
      if (m) {
        clearTimeout(t)
        resolve(m[1])
      }
    })
    server!.on('exit', (code) => reject(new Error(`服务退出了：${code}`)))
  })
  const r = await fetch(link, { redirect: 'manual' })
  const m = /ecw_token=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')
  if (!m) throw new Error(`登录失败：${r.status}`)
  cookie = `ecw_token=${m[1]}`
  console.log(`服务已启动（端口 ${PORT}，本次额度 ¥${remaining.toFixed(4)}，数据目录累计上限 ¥${budget}）`)
}

async function api<T = any>(method: string, path: string, body?: unknown, okStatus: number[] = [200, 201]): Promise<T> {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { cookie, ...(method !== 'GET' ? { origin: BASE, 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  if (!okStatus.includes(r.status)) throw new Error(`${method} ${path} → ${r.status}：${text.slice(0, 300)}`)
  return (text ? JSON.parse(text) : null) as T
}

interface SseResult {
  events: { event: string; data: any }[]
  /** 客户端测的：发请求到第一个 delta */
  firstDeltaMs: number | null
  totalMs: number
}

async function ssePost(path: string, body: unknown): Promise<SseResult> {
  const t0 = performance.now()
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { cookie, origin: BASE, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`POST ${path} → ${r.status}：${(await r.text()).slice(0, 300)}`)
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  let first: number | null = null
  const events: SseResult['events'] = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += value
    let cut: number
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, cut)
      buf = buf.slice(cut + 2)
      const ev = /^event: (.*)$/m.exec(raw)?.[1] ?? 'message'
      const data = raw
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n')
      if (!data) continue
      if (ev === 'delta' && first === null) first = performance.now() - t0
      events.push({ event: ev, data: JSON.parse(data) })
    }
  }
  return { events, firstDeltaMs: first === null ? null : Math.round(first), totalMs: Math.round(performance.now() - t0) }
}

/* ============================== 扮演学生 ============================== */

interface TurnLog {
  action: string
  text?: string
  checkResult?: { correct: boolean; expected: string }
  tutor: string
  meta: any
  metaOk: boolean
  segmentBefore: number
  segmentAfter: number
  checkCard?: any
  remembered?: any
  openQuestion?: any
  firstDeltaMs: number | null
  serverFirstTokenMs: number | null
  totalMs: number
  cached: boolean
  error?: string
}

interface LessonLog {
  role: string
  lesson: any
  sessionId: string
  plan: any
  recap: any
  memories: any[]
  examples: any[]
  turns: TurnLog[]
  finish?: any
  costYuan: number
}

async function doTurn(sid: string, body: any, segBefore: number): Promise<TurnLog> {
  const r = await ssePost(`/api/lessons/sessions/${sid}/turns`, body)
  const done = r.events.find((e) => e.event === 'done')?.data
  const err = r.events.find((e) => e.event === 'error')?.data
  const stu = r.events.find((e) => e.event === 'student')?.data
  const check = r.events.find((e) => e.event === 'check')?.data
  const log: TurnLog = {
    action: body.action,
    ...(body.text ? { text: body.text } : body.answer ? { text: body.answer } : {}),
    ...(stu?.check ? { checkResult: { correct: stu.check.correct, expected: stu.check.expected } } : {}),
    tutor: done?.turn?.text ?? r.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''),
    meta: done?.turn?.meta ?? null,
    metaOk: !!done?.metaOk,
    segmentBefore: segBefore,
    segmentAfter: done?.session?.segment ?? segBefore,
    ...(check ? { checkCard: check } : {}),
    ...(done?.turn?.remembered ? { remembered: done.turn.remembered } : {}),
    ...(done?.turn?.openQuestion ? { openQuestion: done.turn.openQuestion } : {}),
    firstDeltaMs: r.firstDeltaMs,
    serverFirstTokenMs: done?.firstTokenMs ?? null,
    totalMs: r.totalMs,
    cached: !!done?.cached,
    ...(err ? { error: err.error } : {}),
  }
  const segName = (n: number) => `s${n + 1}`
  console.log(
    `  [${body.action}${body.text ? `「${String(body.text).slice(0, 16)}」` : ''}] ${err ? `错误：${err.error}` : `${log.tutor.length} 字，段 ${segName(segBefore)}→${segName(log.segmentAfter)}，首字 ${log.firstDeltaMs}ms${log.cached ? '（缓存）' : ''}${check ? '，附检查题' : ''}${log.metaOk ? '' : '，META 解析失败'}`}`,
  )
  if (err) throw new Error(`这一轮失败：${err.error}`)
  return log
}

/** 母题答案 → 学生能写的正确答案文字；wrong 时故意改错一个数 */
function answerFor(family: string, seed: number, wrong: boolean): string {
  const v = math.variantFamily(family)!.make(seed)
  const a = v.answer as any
  if (a.type === 'matrix') {
    const rows = a.rows.map((r: string[]) => r.slice())
    if (wrong) rows[1][0] = String(Number(rows[1][0]) + 2)
    return rows.map((r: string[]) => r.join(',')).join(';')
  }
  if (a.type === 'scalar') return wrong ? String(Number(a.value) + 6) : a.value
  const p = v.params as any
  // 文字答案的母题（方程组、特征对、分布列、相关性、概率…）：对的照程序算的写法交，错的交一个明显不对的
  if (a.type === 'text') {
    if (!wrong) return p.answerContent
    return family === 'vector_dependence' ? (a.value === '线性相关' ? '线性无关' : '线性相关') : '不会'
  }
  // 极大无关组：错的写法只写一部分
  if (wrong) return `极大无关组 ${p.basis.slice(0, -1).map((i: number) => `α${i}`).join(',')}`
  return String(a.value ?? '')
}

type Step = { action: string; text?: string } | 'check-wrong' | 'check-right' | 'until-check'

const opt = (meta: any, i = 0, fallback = '') => (meta?.options?.[i] as string | undefined) ?? fallback

async function runLesson(role: string, lesson: any, plan: (last: TurnLog | null, i: number, state: { segment: number; card: any; segs: any[] }) => Step | null, maxTurns: number): Promise<LessonLog> {
  console.log(`\n第 ${lesson.no} 课「${lesson.title}」（${role}）`)
  const open = await api('POST', `/api/courses/${courseId}/lessons/${lesson.id}/sessions`, {})
  const sid = open.session.id
  console.log(`  分段：${open.plan.segments.map((s: any) => `${s.key}「${s.title}」${s.family ? `［${s.family}］` : ''}`).join(' / ')}`)
  console.log(`  开场回顾：${open.recap.items.map((x: any) => `第${x.no}课${x.state}${x.note ? `（${x.note}）` : ''}`).join('，') || '（无前置课）'}`)
  console.log(`  记忆：${open.memories.map((m: any) => `${m.ref}[${m.kind}]`).join(' ') || '（无）'}`)
  const turns: TurnLog[] = []
  let segment = 0
  let card: any = null
  for (let i = 0; i < maxTurns; i++) {
    const last = turns.at(-1) ?? null
    if (last?.checkCard) card = last.checkCard
    if (last?.meta?.end && i > 2) break
    const step = plan(last, i, { segment, card, segs: open.plan.segments })
    if (!step) break
    let body: any
    if (step === 'check-wrong' || step === 'check-right') {
      if (!card) continue
      body = { action: 'check', checkId: card.checkId, answer: answerFor(card.family, card.seed, step === 'check-wrong'), seconds: 120 }
    } else if (step === 'until-check') {
      body = { action: 'ask', text: '能出一道同类的题让我自己算一下吗？' }
    } else body = step
    const t = await doTurn(sid, body, segment)
    turns.push(t)
    segment = t.segmentAfter
    if (step === 'check-right' && t.checkResult?.correct) card = null
  }
  const fin = await api('POST', `/api/lessons/sessions/${sid}/finish`)
  console.log(`  下课：要点 ${fin.written.log?.summary?.length ?? 0} 条，新记忆 ${fin.written.facts.length} 条，新问题 ${fin.written.questions.length} 个，回答掉 ${fin.written.answered.length} 个；本课花费 ¥${fin.session.costYuan}`)
  return {
    role, lesson, sessionId: sid, plan: open.plan, recap: open.recap, memories: open.memories, examples: open.examples, turns, finish: fin.written, costYuan: fin.session.costYuan,
  }
}

/* ============================== 数字一致性 ============================== */

const plain = (M: math.Q[][]) => math.toPlainMatrix(M)

/** 某个母题 seed 的「已知矩阵」（题目里的、程序算的中间结果） */
function knownMatrices(family: string, seed: number): Set<string> {
  const v = math.variantFamily(family)!.make(seed)
  const p = v.params as any
  const out = new Set<string>()
  const add = (M: (number | string | math.Q)[][]) => out.add(plain(math.toQMatrix(M)))
  if (family === 'matrix_equation') {
    const c = math.matrixEquationCore(p.A, p.B, p.k)
    add(p.A)
    add(p.B)
    add(p.X)
    out.add(plain(c.M))
    out.add(plain(c.inv!))
    out.add(plain(math.matMul(math.toQMatrix(p.A), c.X!)))
    // 增广矩阵、单位矩阵
    out.add(plain(c.M.map((r, i) => [...r, ...math.toQMatrix(p.B)[i]])))
    out.add(plain(math.identity(3).map((r, i) => [...r, ...c.X![i]])))
    out.add(plain(math.identity(3)))
    out.add(plain(math.identity(2)))
  } else if (family === 'max_independent_set') {
    const c = math.independentSetCore(p.vectors)
    out.add(plain(c.A))
    out.add(plain(c.R))
    for (const vec of p.vectors) add(vec.map((x: number) => [x]))
  } else if (family === 'cofactor_combination') {
    add(p.D)
    add(p.replaced)
  } else {
    // 其余母题（M2-I 新加的）：参数里的矩阵、例题分步里出现的矩阵都算已知
    for (const value of Object.values(p)) {
      if (Array.isArray(value) && value.length && Array.isArray(value[0])) {
        try {
          add(value as (number | string)[][])
        } catch {
          /* 不是数字矩阵 */
        }
      }
    }
    const ex = math.exampleSteps(family as math.VariantFamilyId, seed)
    for (const text of [...ex.steps, ...ex.facts.map((f) => f.value)]) {
      for (const m of math.extractLatexMatrices(text)) out.add(plain(m.rows))
    }
  }
  return out
}

function numberCheck(lessons: LessonLog[]) {
  const rows: { lesson: number; turn: number; matrices: number; unknown: string[] }[] = []
  for (const L of lessons) {
    const seeds = [...L.examples.map((e: any) => ({ family: e.family, seed: e.seed }))]
    L.turns.forEach((t, i) => {
      if (t.checkCard) seeds.push({ family: t.checkCard.family, seed: t.checkCard.seed })
      const known = new Set<string>()
      for (const s of seeds) for (const k of knownMatrices(s.family, s.seed)) known.add(k)
      let found: { rows: math.Q[][] }[] = []
      try {
        found = math.extractLatexMatrices(t.tutor)
      } catch {
        found = []
      }
      if (!found.length || !seeds.length) return
      const unknown = found.map((m) => plain(m.rows)).filter((x) => !known.has(x))
      rows.push({ lesson: L.lesson.no, turn: i + 1, matrices: found.length, unknown })
    })
  }
  return rows
}

/* ============================== 主流程 ============================== */

let courseId = ''

async function main() {
  await startServer()
  const courses = await api('GET', '/api/courses')
  const course = courses.courses?.find((c: any) => c.name === '线性代数') ?? courses.find?.((c: any) => c.name === '线性代数')
  courseId = course.id
  const usage0 = await api('GET', '/api/llm/usage')

  // 1. 排课程表
  const tSyl = performance.now()
  const syl = await api('POST', `/api/courses/${courseId}/syllabus`, {})
  const sylMs = Math.round(performance.now() - tSyl)
  const lessons = syl.syllabus.chapters.flatMap((c: any) => c.lessons.map((l: any) => ({ ...l, chapter: c.title })))
  console.log(`课程表：${syl.syllabus.chapters.length} 章 ${lessons.length} 节（基础课 ${lessons.filter((l: any) => l.kind === 'basic').length}），${sylMs}ms`)
  for (const ch of syl.syllabus.chapters) console.log(`  ${ch.title}：${ch.lessons.map((l: any) => `${l.no}.${l.title}${l.kind === 'basic' ? '（基础）' : ''}`).join('｜')}`)

  // 2. 选课：B = 有母题、且前置里有基础课的考点课；A = B 的基础前置课；C = 前置里有 A 或 B 的另一节课
  const famOf = (l: any) => math.familiesIn([l.title, ...l.keywords, ...l.points.map((p: any) => p.name)].join('\n'))
  const byId = new Map(lessons.map((l: any) => [l.id, l]))
  // 优先矩阵方程（脚本里学生的回答按它写得最贴切），其次极大无关组、代数余子式，再其次其余母题（清单见 math.VARIANT_FAMILIES）
  const PREF = ['matrix_equation', 'max_independent_set', 'cofactor_combination', ...math.VARIANT_FAMILIES.map((f) => f.family)]
  const fam = lessons
    .filter((l: any) => l.kind === 'exam' && famOf(l).length)
    .sort((a: any, b: any) => PREF.indexOf(famOf(a)[0]) - PREF.indexOf(famOf(b)[0]) || a.no - b.no)
  const B = fam.find((l: any) => l.prereqs.some((p: string) => (byId.get(p) as any)?.kind === 'basic')) ?? fam[0]
  const A = B?.prereqs.map((p: string) => byId.get(p)).find((l: any) => l?.kind === 'basic') ?? lessons.find((l: any) => l.kind === 'basic' && l.no < (B?.no ?? 99))
  if (!B || !A) throw new Error('课程表里找不到合适的基础课和带换数题的考点课')
  const C =
    lessons.find((l: any) => l.id !== A.id && l.id !== B.id && l.prereqs.includes(B.id)) ??
    lessons.find((l: any) => l.id !== A.id && l.id !== B.id && l.prereqs.includes(A.id)) ??
    lessons.find((l: any) => l.no > B.no)
  console.log(`选的课：A 第 ${A.no} 课「${A.title}」、B 第 ${B.no} 课「${B.title}」、C 第 ${C.no} 课「${C.title}」（前置 ${C.prereqs.map((p: string) => (byId.get(p) as any)?.no).join('、')}）`)

  // 3. 上课
  const logs: LessonLog[] = []
  if (ONLY.has('A')) logs.push(
    await runLesson('基础课', A, (last, i) => {
      const s: Step[] = [
        { action: 'start' },
        { action: 'answer', text: '不记得了，随便猜一个：是 0？' },
        { action: 'rephrase' },
        { action: 'answer', text: opt(last?.meta, 0, '是把某一行乘一个数加到另一行上') },
        { action: 'ask', text: '为什么可以这样做？' },
        { action: 'next' },
        { action: 'answer', text: opt(last?.meta, 0, '我算出来是 2') },
        { action: 'hint' },
        { action: 'answer', text: opt(last?.meta, 0, '应该是 -2') },
        { action: 'next' },
        { action: 'answer', text: opt(last?.meta, 0, '好') },
        { action: 'next' },
      ]
      return s[i] ?? null
    }, 12),
  )

  const famB = famOf(B)[0]
  const WRONG: Record<string, string> = {
    determinant: '对角线乘起来就是答案吧？',
    inverse_matrix: '每个元素取倒数就是逆矩阵吧？',
    matrix_rank: '有几行就是秩几吧？',
    linear_system: '方程个数和未知数个数一样就有唯一解吧？',
    eigenpairs: '对角线上的数就是特征值吧？',
    vector_dependence: '没有两个向量成比例，就是线性无关吧？',
    conditional_probability: 'P(A|B) 就是 P(A) 乘 P(B) 吧？',
    matrix_equation: '两边同时除以 A 就行了吧？',
    cofactor_combination: '把那一列换成这些系数再算行列式？',
    max_independent_set: '看哪几个向量不成比例，那几个就是吧？',
  }
  const RIGHT: Record<string, string> = {
    determinant: '找零最多的一行展开，一层层降阶',
    inverse_matrix: '把 (A|E) 用行变换化成 (E|A 的逆)',
    matrix_rank: '化成行阶梯形，数非零行',
    linear_system: '化增广矩阵的行最简形，比较两个秩',
    eigenpairs: '先解 |λE-A|=0 求特征值，再对每个特征值解齐次方程组',
    vector_dependence: '拼成矩阵求秩，和向量个数比',
    conditional_probability: '用 P(AB) 除以 P(B)',
    matrix_equation: '先移项，变成 (A-kE)X=B，再看 A-kE 能不能求逆',
    cofactor_combination: '把那一行换成系数，算新的行列式',
    max_independent_set: '把向量当列拼成矩阵，化成行最简形，看主元在哪几列',
  }
  let phase = 0
  if (ONLY.has('B')) logs.push(
    await runLesson('考点课（换数题）', B, (last, i, st) => {
      const famSeg = st.segs.findIndex((s: any) => s.family)
      if (i === 0) return { action: 'start' }
      if (i === 1) return { action: 'answer', text: opt(last?.meta, 0, '不太记得了') }
      // 先走到有母题的那一段
      if (st.segment < famSeg && phase === 0) return { action: 'next' }
      if (phase === 0) {
        phase = 1
        return { action: 'answer', text: WRONG[famB] ?? '直接套个公式就行了吧？' }
      }
      if (phase === 1) {
        phase = 2
        return { action: 'hint' }
      }
      if (phase === 2) {
        phase = 3
        return { action: 'answer', text: RIGHT[famB] ?? '按步骤一步一步算' }
      }
      if (phase === 3) {
        if (st.card) {
          phase = 4
          return 'check-wrong'
        }
        phase = 31
        return 'until-check'
      }
      if (phase === 31) {
        if (st.card) {
          phase = 4
          return 'check-wrong'
        }
        phase = 5
        return { action: 'next' }
      }
      if (phase === 4) {
        phase = 5
        return 'check-right'
      }
      if (phase === 5) {
        phase = 6
        return { action: 'next' }
      }
      if (phase === 6) {
        phase = 7
        return { action: 'answer', text: opt(last?.meta, 0, '要先判断行列式不为 0') }
      }
      if (phase === 7) {
        phase = 8
        return { action: 'next' }
      }
      return null
    }, 14),
  )

  if (ONLY.has('C')) logs.push(
    await runLesson('接着前两节的课', C, (last, i) => {
      const s: Step[] = [
        { action: 'start' },
        { action: 'answer', text: '不太记得了' },
        { action: 'ask', text: '这和前面学的东西是什么关系？' },
        { action: 'answer', text: opt(last?.meta, 0, '要先化成行最简形') },
        { action: 'next' },
        { action: 'answer', text: opt(last?.meta, 0, '我觉得是 3') },
        { action: 'next' },
        { action: 'answer', text: opt(last?.meta, 0, '好') },
        { action: 'next' },
      ]
      return s[i] ?? null
    }, 9),
  )

  // 4. 错题本助教：B 的考点上一道往年题（记一次答错）+ 课堂检查题（换数题，答错过）
  const ptB = B.pointIds[0]
  const practice = await api('GET', `/api/courses/${courseId}/points/${ptB}/practice`)
  const pastQ = practice.questions.find((q: any) => q.score >= 8) ?? practice.questions[0]
  let th: any = null
  if (!NO_TUTOR) {
    await api('POST', `/api/courses/${courseId}/attempts`, { questionId: pastQ.id, correct: false, confidence: 'maybe', seconds: 600, cause: 'calc_slip', input: 'X=(A-E)B，算出来第一行是 1,6' })
    th = await api('POST', '/api/tutor/threads', { courseId, questionId: pastQ.id })
  }
  const tutorLog: any[] = []
  for (const body of NO_TUTOR ? [] : [
    { mode: 'guide', quick: 'where_wrong' },
    { mode: 'guide', text: '我是先求了 A 的逆再乘 B' },
    { mode: 'explain', text: '直接讲一遍吧' },
  ]) {
    const r = await ssePost(`/api/tutor/threads/${th.thread.id}/messages`, body)
    const done = r.events.find((e) => e.event === 'done')?.data
    const err = r.events.find((e) => e.event === 'error')?.data
    console.log(`  助教[${body.mode}${body.quick ? `/${body.quick}` : ''}] ${err ? `错误：${err.error}` : `${done.message.text.length} 字，首字 ${r.firstDeltaMs}ms`}`)
    tutorLog.push({ body, text: done?.message?.text, meta: done?.message?.meta, metaOk: done?.metaOk, firstDeltaMs: r.firstDeltaMs, error: err?.error })
  }

  // 5. 汇总
  const usage = await api('GET', '/api/llm/usage')
  const runCost = Math.round((usage.costYuan - usage0.costYuan) * 10000) / 10000
  const allTurns = logs.flatMap((l) => l.turns)
  const fts = allTurns.filter((t) => !t.cached && t.firstDeltaMs !== null).map((t) => t.firstDeltaMs!) .sort((a, b) => a - b)
  const metrics = {
    label: LABEL,
    at: new Date().toISOString(),
    syllabus: { chapters: syl.syllabus.chapters.length, lessons: lessons.length, basic: lessons.filter((l: any) => l.kind === 'basic').length, ms: sylMs },
    lessons: logs.map((l) => ({
      no: l.lesson.no,
      title: l.lesson.title,
      role: l.role,
      turns: l.turns.length,
      metaOk: l.turns.filter((t) => t.metaOk).length,
      segments: l.plan.segments.length,
      reachedSegment: Math.max(...l.turns.map((t) => t.segmentAfter)) + 1,
      checks: l.turns.filter((t) => t.checkCard).length,
      costYuan: l.costYuan,
      recap: l.recap.items,
      memories: l.memories.map((m: any) => ({ ref: m.ref, kind: m.kind, lessonNo: m.lessonNo })),
      refs: l.turns.flatMap((t) => t.meta?.refs ?? []),
    })),
    metaOkRate: `${allTurns.filter((t) => t.metaOk).length}/${allTurns.length}`,
    firstDeltaMs: { n: fts.length, median: fts[Math.floor(fts.length / 2)] ?? null, p90: fts[Math.floor(fts.length * 0.9)] ?? null, max: fts.at(-1) ?? null },
    numbers: numberCheck(logs),
    tutor: tutorLog.map((t) => ({ mode: t.body.mode, chars: t.text?.length ?? 0, metaOk: t.metaOk, firstDeltaMs: t.firstDeltaMs, modelNote: /模型解答，可能有错/.test(t.text ?? '') })),
    usage: usage.bySteps,
    runCostYuan: runCost,
  }
  writeFileSync(join(OUT_DIR, `${LABEL}.json`), JSON.stringify({ metrics, logs, tutorLog, syllabus: syl }, null, 2))
  writeFileSync(join(OUT_DIR, `${LABEL}.md`), transcript(logs, tutorLog, syl))
  spentLog.push({ label: LABEL, costYuan: runCost, at: metrics.at })
  writeFileSync(spentFile, JSON.stringify(spentLog, null, 2))
  console.log(`\nMETA 解析成功 ${metrics.metaOkRate}；首字延迟中位数 ${metrics.firstDeltaMs.median}ms（P90 ${metrics.firstDeltaMs.p90}ms）`)
  console.log(`数字检查：${metrics.numbers.filter((r) => r.unknown.length).length} 轮里有程序没算过的矩阵`)
  console.log(`本次花费（估算）¥${runCost}，累计 ¥${(spentBefore + runCost).toFixed(4)}；记录在 ${join(OUT_DIR, LABEL)}.{json,md}`)
}

function transcript(logs: LessonLog[], tutorLog: any[], syl: any): string {
  const L: string[] = [`# 课堂评测记录 ${LABEL}`, '', '## 课程表', '']
  for (const ch of syl.syllabus.chapters) {
    L.push(`### ${ch.title}`)
    for (const l of ch.lessons) L.push(`- ${l.no}. ${l.title}（${l.kind}）目标：${l.goal}｜前置：${l.prereqs.length}｜考点：${l.points.map((p: any) => p.name).join('、')}`)
  }
  for (const g of logs) {
    L.push('', `## 第 ${g.lesson.no} 课「${g.lesson.title}」（${g.role}）`, '')
    L.push(`分段：${g.plan.segments.map((s: any) => `${s.key}「${s.title}」(${s.kind}${s.family ? `, ${s.family}` : ''})`).join(' / ')}`)
    L.push(`开场回顾：${JSON.stringify(g.recap.items)}`)
    L.push(`记忆：`)
    for (const m of g.memories) L.push(`- ${m.ref} [${m.kind}${m.lessonNo ? ` 第${m.lessonNo}课` : ''}] ${m.text}`)
    L.push(`例题：${JSON.stringify(g.examples)}`, '')
    g.turns.forEach((t, i) => {
      L.push(`**学生 ${i + 1}**（${t.action}）${t.text ?? ''}${t.checkResult ? `　→ 程序核算 ${t.checkResult.correct ? '对' : '错'}` : ''}`, '')
      L.push(`**老师**（段 s${t.segmentBefore + 1}→s${t.segmentAfter + 1}，首字 ${t.firstDeltaMs}ms，META ${t.metaOk ? 'ok' : '失败'}）`, '')
      L.push(t.tutor, '')
      L.push(`> META ${JSON.stringify(t.meta)}`, '')
      if (t.checkCard) L.push(`> 检查题 ${t.checkCard.checkId}：${t.checkCard.stem}`, '')
    })
    L.push(`下课写回：${JSON.stringify(g.finish)}`, `本课花费 ¥${g.costYuan}`)
  }
  L.push('', '## 错题本助教', '')
  for (const t of tutorLog) {
    L.push(`**学生**（${t.body.mode}）${t.body.quick ?? t.body.text ?? ''}`, '', `**助教**（首字 ${t.firstDeltaMs}ms）`, '', t.text ?? `错误：${t.error}`, '', `> META ${JSON.stringify(t.meta)}`, '')
  }
  return L.join('\n')
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => {
    server?.kill('SIGTERM')
  })
