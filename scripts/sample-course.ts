/**
 * 生成示例课程包 server/assets/sample-linear-algebra.cpack。可以重跑。
 *
 *   node scripts/sample-course.ts [--fresh] [--budget=0.3] [--port=3197]
 *
 * 步骤（起一个真实后端进程，只用公开接口，和学生用的流程一样）：
 *   1. 建课「线性代数」，上传 scripts/sample-papers.ts 渲染的三套自编示例卷（Markdown，角色往年卷）；
 *   2. 「开始分析」：真实模型逐卷提取、找考点、算分层，最后一步自动排课程表；
 *   3. 上第 1 课：学生由模型按每一步的要求扮演（第一次回答故意错一处、问一个问题、检查题照程序算的答案交），
 *      上完下课，录成回放（server/src/sample/replay.ts 的 replayFromSession）；
 *   4. 其余每节课开一次课，生成分段计划；
 *   5. 导出课程包，改写许可，加上 sample-replay.json 和示例卷的答案（scripts/sample-answers.ts），写到 server/assets/。
 * 数据目录 .data/m2f-sample-gen（不进仓库）：transcript.md 是第 1 课的对话记录，人工看一遍再交付。
 * --fresh 删掉库、保留模型缓存（cache/）：分析、排课这些输入不变的步骤走缓存不花钱；课堂的例题 seed 跟着课程 id 走，会重新上一遍。
 * 花费以服务记的 llm_calls 加上扮演学生的花费为准，再用 DeepSeek 余额前后的差核对。Key 只从 .env 读，不打印。
 * 不找 B 站片段（CLIP_PREFETCH=0）：片段标题和 UP 主名里可能有学校和老师的名字。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import JSZip from 'jszip'
import { llm as llmMod, math } from '../packages/core/src/index.ts'
import { SAMPLE_REPLAY_FILE, replayFromSession } from '../server/src/sample/replay.ts'
import type { SessionPayload } from '../server/src/lessons/session.ts'
import { SAMPLE_PAPERS, paperMarkdown } from './sample-papers.ts'
import { patchSamplePack } from './sample-answers.ts'

const ROOT = new URL('..', import.meta.url).pathname
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
const DATA_DIR = join(ROOT, '.data', 'm2f-sample-gen')
const OUT = join(ROOT, 'server', 'assets', 'sample-linear-algebra.cpack')
const FRESH = process.argv.includes('--fresh') || !existsSync(join(DATA_DIR, 'app.db'))
const BUDGET = Number(arg('budget') ?? '0.3')
const PORT = Number(arg('port') ?? '3197')
const BASE = `http://127.0.0.1:${PORT}`
const COURSE_NAME = '线性代数'
const LICENSE = '本项目自编，随项目许可发布'
const STATE_FILE = join(DATA_DIR, 'sample-gen.json')
/** 第 1 课最多上几轮（学生动作），防止跑飞 */
const MAX_TURNS = 30

process.loadEnvFile?.(join(ROOT, '.env'))
const KEY = process.env.DEEPSEEK_API_KEY ?? ''
const KEY_BASE = (process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com').replace(/\/+$/, '')
if (!KEY) throw new Error('.env 里没有 DEEPSEEK_API_KEY')

/* ============================== 数据目录 ============================== */

if (FRESH && existsSync(DATA_DIR)) {
  // 只留模型缓存
  for (const name of readdirSync(DATA_DIR)) if (name !== 'cache') rmSync(join(DATA_DIR, name), { recursive: true, force: true })
}
mkdirSync(DATA_DIR, { recursive: true })

interface GenState {
  courseId?: string
  sessionId?: string
  studentYuan?: number
}
const state: GenState = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {}
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))

function dirSpent(): number {
  if (!existsSync(join(DATA_DIR, 'app.db'))) return 0
  const db = new DatabaseSync(join(DATA_DIR, 'app.db'), { readOnly: true })
  try {
    return Number((db.prepare('SELECT COALESCE(SUM(cost_yuan),0) AS c FROM llm_calls').get() as { c: number }).c)
  } catch {
    return 0
  } finally {
    db.close()
  }
}

async function balance(): Promise<number | null> {
  try {
    const r = await fetch(`${KEY_BASE}/user/balance`, { headers: { authorization: `Bearer ${KEY}` } })
    if (!r.ok) return null
    const j = (await r.json()) as { balance_infos?: { currency: string; total_balance: string }[] }
    const cny = j.balance_infos?.find((b) => b.currency === 'CNY')
    return cny ? Number(cny.total_balance) : null
  } catch {
    return null
  }
}

/* ============================== 后端进程 ============================== */

let server: ChildProcess | null = null
let cookie = ''

async function startServer(): Promise<void> {
  server = spawn(process.execPath, [join(ROOT, 'server/src/main.ts')], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR, PORT: String(PORT), LLM_BUDGET_YUAN: String(BUDGET), PUBLIC_URL: '', CLIP_PREFETCH: '0', AUTO_SYLLABUS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr!.on('data', (d) => process.stderr.write(`[server] ${String(d)}`))
  let out = ''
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
}

function stopServer() {
  server?.kill('SIGTERM')
  server = null
}

// 出错也把后端关掉，不留孤儿进程
process.on('exit', stopServer)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { cookie, ...(method !== 'GET' ? { origin: BASE, 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}：${text.slice(0, 300)}`)
  return (text ? JSON.parse(text) : null) as T
}

async function upload(courseId: string): Promise<void> {
  const form = new FormData()
  for (const p of SAMPLE_PAPERS) form.append('file', new Blob([paperMarkdown(p)], { type: 'text/markdown' }), p.fileName)
  form.append('role', 'past_paper')
  const r = await fetch(`${BASE}/api/courses/${courseId}/sources`, { method: 'POST', headers: { cookie, origin: BASE }, body: form })
  if (!r.ok) throw new Error(`上传失败：${r.status} ${(await r.text()).slice(0, 300)}`)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

async function sse(path: string, body: unknown): Promise<{ event: string; data: Json }[]> {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { cookie, origin: BASE, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`POST ${path} → ${r.status}：${(await r.text()).slice(0, 300)}`)
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  const events: { event: string; data: Json }[] = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += value
    let cut: number
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, cut)
      buf = buf.slice(cut + 2)
      const ev = /^event: (.*)$/m.exec(raw)?.[1] ?? 'message'
      const data = raw.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n')
      if (data) events.push({ event: ev, data: JSON.parse(data) })
    }
  }
  return events
}

/* ============================== 扮演学生 ============================== */

const student = llmMod.createLlmClient({
  apiKey: KEY,
  baseUrl: KEY_BASE,
  defaultModel: 'deepseek-flash',
  cacheDir: join(DATA_DIR, 'cache', 'student'),
  budgetYuan: 0.03,
  thinking: 'disabled',
})

const STUDENT_SYSTEM = `你在扮演一个正在用复习软件上「线性代数」第一节课的大二学生，基础一般，期末快到了。
说话像在手机聊天框里打字：简短、口语化，一到三句。不说客套话，不用 emoji，不用感叹号。
不要写 LaTeX，不要用 $ 符号：矩阵、行列式用文字说（例如「第二行变成 0 和 -2」「对角线 2 乘 1」），分数写成 5/2。
只输出一个 JSON 对象：{"text":"你要说的话"}`

const INTENT = {
  wrong: '回答老师最后提的问题，但这次答错：给出一个错误的结果，错法要像初学者（比如符号弄反、行和列搞混、把条件记反）。不要自己发现错误，也不要说出正确答案。',
  right: '回答老师最后提的问题，答对，说出关键的结果。',
  ask: '就老师刚讲的内容问一个具体的小问题，比如某一步为什么可以这样做。不要问下一段的内容。',
  gate: '这是这一段的检查题。题目可能有好几问，每一问都要回答，并且答对，最后的数值也要算出来。',
} as const

async function studentSays(intent: keyof typeof INTENT, tutorText: string, segTitle: string): Promise<string> {
  const user = `老师刚才说：\n<老师>\n${tutorText.slice(-1800)}\n</老师>\n\n现在这一段讲的是「${segTitle}」。\n\n你要做的：${INTENT[intent]}`
  const r = await student.chatJson({
    step: 'sample_student',
    promptVersion: 'sample-student-v3',
    system: STUDENT_SYSTEM,
    user,
    temperature: 0.7,
    maxTokens: 300,
    validate: (raw) => {
      const t = (raw as { text?: unknown })?.text
      if (typeof t !== 'string' || !t.trim() || t.length > 300) throw new Error('text 必须是 300 字以内的非空字符串')
      if (/\$|\\[a-zA-Z]+/.test(t)) throw new Error('学生在聊天框里打字，不写 LaTeX，也不用 $ 符号')
      return t.trim()
    },
  })
  return r.data
}

/** 检查题卡片的正确答案（写法同练习页的换数题） */
function cardAnswer(family: string, seed: number): string {
  const v = math.variantFamily(family)!.make(seed)
  const a = v.answer as Json
  if (a.type === 'matrix') return a.rows.map((r: string[]) => r.join(',')).join(';')
  if (a.type === 'scalar') return String(a.value)
  return String(a.value ?? '')
}

const asksQuestion = (text: string, meta: Json) => (meta?.options?.length ?? 0) > 0 || /[？?]\s*[)）*]*\s*$/.test(text.trim().slice(-60)) || /[？?]/.test(text.trim().slice(-40))

/* ============================== 主流程 ============================== */

async function buildCourse(): Promise<string> {
  if (state.courseId) {
    try {
      await api('GET', `/api/courses/${state.courseId}`)
      return state.courseId
    } catch {
      /* 库换过了：重建 */
    }
  }
  const { course } = await api('POST', '/api/courses', { name: COURSE_NAME, base: 'zero' })
  state.courseId = course.id
  state.sessionId = undefined
  save()
  await upload(course.id)
  console.log(`建课并上传 ${SAMPLE_PAPERS.length} 套示例卷`)
  return course.id
}

async function analyze(courseId: string): Promise<void> {
  const { course } = await api('GET', `/api/courses/${courseId}`)
  if (course.counts.points > 0) return
  const { job } = await api('POST', `/api/courses/${courseId}/analyze`, {})
  console.log('开始分析…')
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000))
    const j = (await api('GET', `/api/jobs/${job.id}`)).job
    if (['done', 'failed', 'canceled'].includes(j.status)) {
      for (const s of j.steps) console.log(`  ${s.label}：${s.status}${s.error ? `（${s.error}）` : ''}`)
      if (j.status !== 'done') throw new Error(`分析没成功：${j.status}`)
      return
    }
  }
}

async function syllabus(courseId: string): Promise<Json> {
  let v = await api('GET', `/api/courses/${courseId}/syllabus`)
  if (!v.syllabus) v = await api('POST', `/api/courses/${courseId}/syllabus`, {})
  return v
}

interface Line {
  who: 'student' | 'tutor'
  action?: string
  text: string
}

async function recordLesson(lesson: Json): Promise<SessionPayload> {
  if (state.sessionId) {
    const p = await api<SessionPayload>('GET', `/api/lessons/sessions/${state.sessionId}`).catch(() => null)
    if (p?.session.status === 'finished') return p
  }
  let p = await api<SessionPayload>('POST', `/api/courses/${state.courseId}/lessons/${lesson.id}/sessions`, { restart: true })
  state.sessionId = p.session.id
  save()
  const sid = p.session.id
  const segs = p.plan.segments
  console.log(`第 ${lesson.no} 课「${lesson.title}」：${segs.length} 段（${segs.map((s) => s.title).join(' / ')}）`)

  let session: Json = p.session
  let lastTutor: Json = null
  let wrongDone = false
  let asked = false
  const answersInSeg = new Map<number, number>()
  const turn = async (body: Json) => {
    const ev = await sse(`/api/lessons/sessions/${sid}/turns`, body)
    const err = ev.find((e) => e.event === 'error')?.data
    if (err) throw new Error(`这一轮出错：${err.error}`)
    const done = ev.find((e) => e.event === 'done')!.data
    session = { ...session, ...done.session }
    lastTutor = done.turn
    const s = done.student
    console.log(`  学生[${body.action}] ${String(s.text).slice(0, 60).replace(/\n/g, ' ')}${s.check ? `（${s.check.correct ? '对' : '错'}）` : ''}`)
    console.log(`  老师 ${String(done.turn.text).slice(0, 80).replace(/\n/g, ' ')}…  段 ${session.segment} gate=${session.gate?.status ?? '-'} end=${session.end}`)
  }

  await turn({ action: 'start' })
  for (let i = 0; i < MAX_TURNS && !session.end; i++) {
    const seg = session.segment as number
    const segTitle = segs[Math.min(seg, segs.length - 1)]?.title ?? ''
    const gate = session.gate
    if (gate?.status === 'open') {
      const card = lastTutor?.checkCard
      if (gate.kind === 'card' && card && !card.answered) await turn({ action: 'check', checkId: card.checkId, answer: cardAnswer(card.family, card.seed), confidence: 'maybe', seconds: 150 })
      else await turn({ action: 'answer', text: await studentSays('gate', lastTutor.text, segTitle) })
      continue
    }
    if (gate?.status === 'answered' || gate?.status === 'skipped') {
      await turn({ action: 'next' })
      continue
    }
    const n = answersInSeg.get(seg) ?? 0
    if (asksQuestion(lastTutor.text, lastTutor.meta) && n < (wrongDone ? 1 : 2)) {
      answersInSeg.set(seg, n + 1)
      const intent = wrongDone ? 'right' : 'wrong'
      wrongDone = true
      await turn({ action: 'answer', text: await studentSays(intent, lastTutor.text, segTitle) })
      continue
    }
    if (!asked && seg >= 1) {
      asked = true
      await turn({ action: 'ask', text: await studentSays('ask', lastTutor.text, segTitle) })
      continue
    }
    await turn({ action: 'next' })
  }
  state.studentYuan = student.spentYuan()
  save()
  const fin = await api('POST', `/api/lessons/sessions/${sid}/finish`, {})
  console.log(`  下课：要点 ${fin.written.log?.summary.length ?? 0} 条，记下 ${fin.written.facts.length} 条`)
  p = await api<SessionPayload>('GET', `/api/lessons/sessions/${sid}`)
  return p
}

function transcript(p: SessionPayload): string {
  const lines: Line[] = p.turns.map((t) => ({ who: t.role, action: t.action ?? undefined, text: t.check ? `${t.text}（程序核对：${t.check.correct ? '对' : '错'}）` : t.text }))
  const out = [`# ${p.lesson.no}. ${p.lesson.title}`, '', `目标：${p.recap.goal}`, '', ...p.plan.segments.map((s) => `- ${s.key} ${s.title}（${s.kind}${s.family ? ` · ${s.family}` : ''}）`), '']
  for (const l of lines) out.push(`**${l.who === 'student' ? `学生·${l.action}` : '老师'}**：${l.text}`, '')
  for (const t of p.turns) if (t.checkCard) out.push(`检查题卡片：${t.checkCard.stem}`, '')
  if (p.finish) out.push('## 下课', '', ...(p.finish.log?.summary ?? []).map((s) => `- ${s}`), '', `表现：${p.finish.log?.performance ?? ''}`, '', ...p.finish.facts.map((f) => `- ${f.kind}：${f.text}`), ...p.finish.questions.map((q) => `- 问题：${q.text}`))
  return out.join('\n')
}

async function plans(courseId: string): Promise<void> {
  const v = await syllabus(courseId)
  const lessons = v.syllabus.chapters.flatMap((c: Json) => c.lessons)
  for (const l of lessons) {
    if (l.hasPlan) continue
    await api('POST', `/api/courses/${courseId}/lessons/${l.id}/sessions`, {})
    console.log(`  第 ${l.no} 课分段计划`)
  }
}

async function exportPack(courseId: string, replay: ReturnType<typeof replayFromSession>): Promise<{ bytes: number; files: Record<string, number> }> {
  const r = await fetch(`${BASE}/api/courses/${courseId}/pack`, { headers: { cookie } })
  if (!r.ok) throw new Error(`导出课程包失败：${r.status}`)
  const src = await JSZip.loadAsync(new Uint8Array(await r.arrayBuffer()))
  const zip = new JSZip()
  const files: Record<string, number> = {}
  for (const name of Object.keys(src.files).sort()) {
    let text = await src.file(name)!.async('string')
    if (name === 'manifest.json') {
      const m = JSON.parse(text)
      m.license = LICENSE
      m.contributors = ['Inklamp']
      m.course = { name: COURSE_NAME }
      text = JSON.stringify(m, null, 2)
    }
    zip.file(name, text)
    files[name] = text.length
  }
  const rtext = JSON.stringify(replay)
  zip.file(SAMPLE_REPLAY_FILE, rtext)
  files[SAMPLE_REPLAY_FILE] = rtext.length
  // 题目带上示例卷的答案（没接 AI 也能看答案、做模拟卷），manifest 写上分析依据（scripts/sample-answers.ts）
  const patched = await patchSamplePack(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } }))
  if (patched.answered !== patched.total) throw new Error(`有 ${patched.total - patched.answered} 道题对不回示例卷`)
  const bytes = patched.bytes
  mkdirSync(join(ROOT, 'server', 'assets'), { recursive: true })
  writeFileSync(OUT, bytes)
  return { bytes: bytes.byteLength, files }
}

async function main() {
  const balBefore = await balance()
  const spentBefore = dirSpent()
  await startServer()
  try {
    const courseId = await buildCourse()
    await analyze(courseId)
    const v = await syllabus(courseId)
    const lessons = v.syllabus.chapters.flatMap((c: Json) => c.lessons)
    console.log(`课程表 ${lessons.length} 节`)
    const p = await recordLesson(lessons[0])
    writeFileSync(join(DATA_DIR, 'transcript.md'), transcript(p))
    await plans(courseId)
    const replay = replayFromSession(p)
    const out = await exportPack(courseId, replay)
    const points = (await api('GET', `/api/courses/${courseId}/points`)).points
    const papers = await api('GET', `/api/courses/${courseId}/papers`).catch(() => null)
    console.log(`\n示例包：${OUT}（${(out.bytes / 1024).toFixed(1)} KB）`)
    for (const [k, n] of Object.entries(out.files)) console.log(`  ${k}：${n} 字`)
    console.log(`考点 ${points.length} 个；卷 ${Array.isArray(papers?.papers) ? papers.papers.length : '?'} 套；课程表 ${lessons.length} 节；回放 ${replay.turns.length} 轮`)
  } finally {
    stopServer()
  }
  const spent = dirSpent() - spentBefore + student.spentYuan()
  await new Promise((r) => setTimeout(r, 1500))
  const balAfter = await balance()
  console.log(`这次花费（记账）：¥${spent.toFixed(4)}；数据目录累计 ¥${dirSpent().toFixed(4)}`)
  if (balBefore !== null && balAfter !== null) console.log(`DeepSeek 余额差：¥${(balBefore - balAfter).toFixed(4)}`)
  console.log(`示例包大小 ${statSync(OUT).size} 字节`)
}

await main()
