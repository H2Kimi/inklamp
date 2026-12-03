/**
 * M1-B B 站片段实测：对一份手写的线代课程表的全部分段真实搜一遍。
 * 运行：node eval/m1b-video-eval.ts [--force] [--interval=1200] [--lessons=L01,L02]
 *   数据目录 .data/m1b-video（第一次运行时从 .data/m1b-base 复制，不改基础目录）；
 *   课程表和分段计划由本脚本写进 syllabus / lesson_plans（考点名从库里读，按名字找 id）。
 *   模型只在「两个以上候选有字幕」时用来排序，花费上限 ¥0.05（这个数据目录累计）。Key 只从 .env 读，不打印。
 * 输出：.data/m1b-video/eval-result.json（统计和每段的前三个片段：视频标题、UP 主、分 P、精度、时间），控制台打印摘要。
 */
import { cpSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../server/src/app.ts'
import { loadDotEnv, resolveConfig } from '../server/src/config.ts'
import { all, run } from '../server/src/db.ts'
import { llmFromEnv } from '../server/src/llm.ts'
import { totalLlmCost } from '../server/src/repo.ts'
import { BiliClient, Limiter, lessonClipsView, queueClipSearch, setBiliClient } from '../server/src/bili/index.ts'

const ROOT = new URL('..', import.meta.url).pathname
const DATA_DIR = join(ROOT, '.data', 'm1b-video')
const BASE_DIR = join(ROOT, '.data', 'm1b-base')
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
const FORCE = process.argv.includes('--force')
const INTERVAL = Math.max(1000, Number(arg('interval') ?? 1200))
const ONLY = arg('lessons')?.split(',')
const MODEL_LIMIT_YUAN = 0.05

/* ============================== 手写课程表 ============================== */

type Seg = [title: string, keywords: string[]]
interface L {
  id: string
  title: string
  kind: 'basic' | 'exam'
  points: string[]
  segs: Seg[]
}

const CHAPTERS: { title: string; lessons: L[] }[] = [
  {
    title: '行列式',
    lessons: [
      { id: 'L01', title: '二阶、三阶行列式与逆序数', kind: 'basic', points: [], segs: [['二阶行列式的定义', ['二阶行列式', '对角线法则']], ['三阶行列式的对角线法则', ['三阶行列式', '对角线法则']], ['排列与逆序数', ['逆序数', '排列', '对换']]] },
      { id: 'L02', title: '行列式的性质', kind: 'exam', points: ['行列式的性质与计算', '矩阵运算与行列式的性质'], segs: [['转置与交换两行', ['行列式的性质', '转置', '互换两行']], ['倍加不变与化上三角', ['倍加', '上三角行列式', '化三角形']], ['用性质计算四阶行列式', ['行列式的计算', '四阶行列式']]] },
      { id: 'L03', title: '按行展开与代数余子式', kind: 'exam', points: ['行列式的性质与计算'], segs: [['余子式和代数余子式', ['余子式', '代数余子式']], ['行列式按一行展开', ['按行展开', '展开定理']], ['代数余子式的线性组合', ['代数余子式之和', '替换一行']]] },
      { id: 'L04', title: 'n 阶行列式的计算', kind: 'exam', points: ['n阶行列式的计算'], segs: [['n 阶行列式的定义', ['n阶行列式', '逆序数']], ['爪形行列式', ['爪形行列式', '箭形行列式']], ['范德蒙德行列式', ['范德蒙德行列式']], ['递推法', ['递推法', '三对角行列式']]] },
    ],
  },
  {
    title: '矩阵',
    lessons: [
      { id: 'L05', title: '矩阵的运算', kind: 'basic', points: ['矩阵运算与行列式的性质'], segs: [['矩阵乘法', ['矩阵乘法', '矩阵的乘法']], ['转置与方阵的行列式', ['矩阵的转置', '方阵的行列式']], ['伴随矩阵', ['伴随矩阵']]] },
      { id: 'L06', title: '逆矩阵', kind: 'exam', points: ['矩阵运算与行列式的性质'], segs: [['逆矩阵的定义与判定', ['逆矩阵', '可逆矩阵']], ['用伴随矩阵求逆', ['伴随矩阵', '逆矩阵公式']], ['逆矩阵的性质', ['逆矩阵的性质']]] },
      { id: 'L07', title: '初等变换与初等矩阵', kind: 'basic', points: [], segs: [['三种初等行变换', ['初等变换', '行阶梯形']], ['初等矩阵', ['初等矩阵']], ['用初等行变换求逆矩阵', ['初等行变换', '求逆矩阵']]] },
      { id: 'L08', title: '解矩阵方程', kind: 'exam', points: ['矩阵方程求解'], segs: [['矩阵方程 AX=B', ['矩阵方程']], ['先移项再求逆', ['矩阵方程', '移项', '逆矩阵']], ['用初等行变换解矩阵方程', ['初等行变换', '矩阵方程']]] },
      { id: 'L09', title: '矩阵的秩', kind: 'exam', points: ['矩阵的秩'], segs: [['秩的定义与 k 阶子式', ['矩阵的秩', 'k阶子式']], ['用初等变换求秩', ['行阶梯形', '求秩']], ['秩的性质', ['秩的性质']]] },
    ],
  },
  {
    title: '向量组',
    lessons: [
      { id: 'L10', title: '线性相关与线性无关', kind: 'exam', points: ['向量组线性相关性的证明'], segs: [['线性组合与线性表示', ['线性组合', '线性表示']], ['线性相关的定义', ['线性相关', '线性无关']], ['线性相关性的证明', ['线性相关性', '证明线性无关']]] },
      { id: 'L11', title: '极大无关组与向量组的秩', kind: 'exam', points: ['向量组的极大无关组与线性表示', '向量组秩的性质'], segs: [['极大线性无关组', ['极大无关组', '极大线性无关组']], ['向量组的秩', ['向量组的秩']], ['求极大无关组并表示其余向量', ['行最简形', '线性表示', '极大无关组']]] },
    ],
  },
  {
    title: '线性方程组',
    lessons: [
      { id: 'L12', title: '齐次方程组的基础解系', kind: 'exam', points: ['齐次线性方程组基础解系与解的结构'], segs: [['齐次方程组有非零解的条件', ['齐次线性方程组', '非零解']], ['基础解系', ['基础解系']], ['通解的写法', ['通解', '解的结构']]] },
      { id: 'L13', title: '含参数方程组的讨论', kind: 'exam', points: ['含参数线性方程组解的讨论'], segs: [['非齐次方程组解的判定', ['解的判定', '增广矩阵']], ['非齐次方程组的通解', ['特解', '非齐次通解']], ['含参数的讨论', ['含参数', '无解', '无穷多解']]] },
    ],
  },
  {
    title: '特征值与二次型',
    lessons: [
      { id: 'L14', title: '特征值与特征向量', kind: 'exam', points: ['特征值与行列式的计算'], segs: [['特征值的定义', ['特征值', '特征向量']], ['用特征多项式求特征值', ['特征多项式', '特征方程']], ['特征值的性质', ['特征值之和', '迹', '特征值之积']]] },
      { id: 'L15', title: '相似矩阵与对角化', kind: 'exam', points: ['特征值与相似对角化', '矩阵等价、相似与合同'], segs: [['相似矩阵', ['相似矩阵']], ['矩阵可对角化的条件', ['相似对角化', '可对角化']], ['实对称矩阵的对角化', ['实对称矩阵', '正交矩阵']]] },
      { id: 'L16', title: '二次型与标准形', kind: 'exam', points: ['用正交变换化二次型为标准形', '二次型的秩与惯性指数'], segs: [['二次型的矩阵表示', ['二次型', '二次型的矩阵']], ['正交变换化标准形', ['正交变换', '标准形']], ['二次型的秩与惯性指数', ['惯性指数', '规范形']]] },
      { id: 'L17', title: '正定二次型', kind: 'exam', points: ['二次型的正定性', '矩阵等价、相似与合同'], segs: [['正定的定义', ['正定二次型', '正定矩阵']], ['顺序主子式判定', ['顺序主子式']], ['合同矩阵', ['合同矩阵', '合同']]] },
    ],
  },
]

/* ============================== 准备数据目录 ============================== */

if (!existsSync(join(DATA_DIR, 'app.db'))) {
  if (!existsSync(join(BASE_DIR, 'app.db'))) throw new Error('找不到 .data/m1b-base')
  cpSync(BASE_DIR, DATA_DIR, { recursive: true, preserveTimestamps: true })
  console.log('[eval] 已从 m1b-base 复制数据目录')
}

loadDotEnv(ROOT)
process.env.LLM_BUDGET_YUAN = String(MODEL_LIMIT_YUAN)
const config = resolveConfig(process.env, { dataDir: DATA_DIR, webDist: null })
const { info } = llmFromEnv(process.env, DATA_DIR)
const handle = createApp({ config, llm: null, llmInfo: info })
const { db } = handle.ctx
const spentBefore = totalLlmCost(db)
if (spentBefore >= MODEL_LIMIT_YUAN) console.log(`[eval] 这个数据目录已记 ¥${spentBefore.toFixed(4)}，不再调用模型`)
else handle.ctx.setLlm(llmFromEnv(process.env, DATA_DIR, spentBefore).client)

const course = all<{ id: string; name: string }>(db, 'SELECT id, name FROM courses')[0]
if (!course) throw new Error('库里没有课程')
const pointIdByName = new Map(all<{ id: string; name: string }>(db, 'SELECT id, name FROM points').map((p) => [p.name, p.id]))
const pid = (name: string) => {
  const id = pointIdByName.get(name)
  if (!id) throw new Error(`库里没有考点「${name}」`)
  return id
}

const now = new Date().toISOString()
const syllabus = {
  version: 1,
  chapters: CHAPTERS.map((ch) => ({
    title: ch.title,
    lessons: ch.lessons.map((l) => ({
      id: l.id,
      no: Number(l.id.slice(1)),
      title: l.title,
      kind: l.kind,
      pointIds: l.points.map(pid),
      prereqs: [],
      goal: '',
      keywords: [...new Set(l.segs.flatMap((s) => s[1]))].slice(0, 6),
    })),
  })),
}
run(
  db,
  `INSERT INTO syllabus (course_id, json, points_hash, origin, created_at, updated_at) VALUES (?, ?, 'eval', 'model', ?, ?)
   ON CONFLICT(course_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
  course.id,
  JSON.stringify(syllabus),
  now,
  now,
)
for (const ch of CHAPTERS)
  for (const l of ch.lessons) {
    const plan = {
      version: 1,
      lessonId: l.id,
      segments: l.segs.map(([title, keywords], i) => ({ key: `s${i + 1}`, title, goal: '', kind: 'concept', keywords, pointIds: l.points.map(pid), family: null })),
    }
    run(
      db,
      `INSERT INTO lesson_plans (course_id, lesson_id, json, origin, created_at) VALUES (?, ?, ?, 'model', ?)
       ON CONFLICT(course_id, lesson_id) DO UPDATE SET json = excluded.json`,
      course.id,
      l.id,
      JSON.stringify(plan),
      now,
    )
  }

/* ============================== 真实搜索 ============================== */

const client = new BiliClient({ db, limiter: new Limiter(INTERVAL), now: handle.ctx.now, timeoutMs: 15_000 })
setBiliClient(handle.ctx, client)

interface LessonResult {
  id: string
  title: string
  ms: number
  status: string
  error: string | null
  stats: Record<string, unknown>
}
const lessons = CHAPTERS.flatMap((c) => c.lessons).filter((l) => !ONLY || ONLY.includes(l.id))
const results: LessonResult[] = []
const t0 = Date.now()
for (const l of lessons) {
  const t = Date.now()
  const q = queueClipSearch(handle.ctx, { courseId: course.id, lessonId: l.id, force: FORCE })
  await q.promise
  const row = all<{ status: string; error: string | null; stats_json: string }>(
    db,
    'SELECT status, error, stats_json FROM clip_searches WHERE course_id = ? AND lesson_id = ?',
    course.id,
    l.id,
  )[0]
  results.push({ id: l.id, title: l.title, ms: Date.now() - t, status: row?.status ?? 'none', error: row?.error ?? null, stats: JSON.parse(row?.stats_json ?? '{}') })
  const st = results.at(-1)!.stats as { requests?: number; cacheHits?: number; segmentsWithClips?: number; segments?: number }
  console.log(
    `[eval] ${l.id} ${l.title}：${row?.status}，${st.segmentsWithClips ?? 0}/${st.segments ?? l.segs.length} 段有片段，请求 ${st.requests ?? 0}，缓存 ${st.cacheHits ?? 0}，${((Date.now() - t) / 1000).toFixed(1)} 秒${row?.error ? `，${row.error}` : ''}`,
  )
}
const totalMs = Date.now() - t0

/* ============================== 统计 ============================== */

const segRows: {
  lesson: string
  key: string
  title: string
  clips: { rank: number; title: string; up: string; part: string | null; pages: number; precision: string; start: number | null; end: number | null; reason: string; reasonBy: string; hits: string[] }[]
}[] = []
for (const l of lessons) {
  const view = lessonClipsView(handle.ctx, course.id, l.id)!
  l.segs.forEach(([title], i) => {
    const key = `s${i + 1}`
    segRows.push({
      lesson: l.id,
      key,
      title,
      clips: (view.segments[key] ?? []).map((c) => ({
        rank: c.rank,
        title: c.title,
        up: c.upName,
        part: c.pageCount > 1 ? c.partTitle : null,
        pages: c.pageCount,
        precision: c.precision,
        start: c.startSec,
        end: c.endSec,
        reason: c.reason,
        reasonBy: c.reasonBy,
        hits: c.hits,
      })),
    })
  })
}
const nSeg = segRows.length
const withClip = segRows.filter((s) => s.clips.length > 0)
const topPrec = { subtitle: 0, chapter: 0, page: 0 } as Record<string, number>
for (const s of withClip) topPrec[s.clips[0].precision]++
const anyTime = segRows.filter((s) => s.clips.some((c) => c.precision !== 'page')).length
const allClips = segRows.flatMap((s) => s.clips)
const sum = (k: string) => results.reduce((n, r) => n + Number((r.stats as Record<string, unknown>)[k] ?? 0), 0)
const summary = {
  at: new Date().toISOString(),
  intervalMs: INTERVAL,
  lessons: lessons.length,
  segments: nSeg,
  segmentsWithClips: withClip.length,
  topClipPrecision: topPrec,
  segmentsWithTimeLocated: anyTime,
  clips: allClips.length,
  clipPrecision: { subtitle: allClips.filter((c) => c.precision === 'subtitle').length, chapter: allClips.filter((c) => c.precision === 'chapter').length, page: allClips.filter((c) => c.precision === 'page').length },
  avgClipsPerSegment: Math.round((allClips.length / nSeg) * 100) / 100,
  avgCandidatesPerSegment: Math.round((sum('candidates') / nSeg) * 100) / 100,
  seriesTop: withClip.filter((s) => s.clips[0].pages > 1).length,
  requests: sum('requests'),
  cacheHits: sum('cacheHits'),
  blocked: sum('blocked'),
  searches: sum('searches'),
  details: sum('details'),
  players: sum('players'),
  subtitles: sum('subtitles'),
  modelCostYuan: Math.round((totalLlmCost(db) - spentBefore) * 10000) / 10000,
  totalSec: Math.round(totalMs / 100) / 10,
  avgSecPerLesson: Math.round(totalMs / lessons.length / 100) / 10,
  failedLessons: results.filter((r) => r.status !== 'done').map((r) => ({ id: r.id, error: r.error })),
}
writeFileSync(join(DATA_DIR, 'eval-result.json'), JSON.stringify({ summary, lessons: results, segments: segRows }, null, 1))
console.log(JSON.stringify(summary, null, 1))
handle.close()
