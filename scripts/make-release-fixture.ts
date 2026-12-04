// 用指定发行源码里的服务、假模型和导出接口生成一位学生的数据。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  statSync, statfsSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import JSZip from 'jszip'
import type { Student } from '../e2e/host.ts'
import type { Question } from '@exam/core'

const root = resolve(import.meta.dirname, '..')
const releases = join(root, 'server/test-fixtures/releases')
const temporary = join(root, '.data/m4a')
const preferences = { 'ecw.plan.budgetMin': '75', 'ecw.plan.startTime': '09:00', 'ecw.plan.bedtime': '22:30' }

function checkSpace() {
  const { bavail, bsize } = statfsSync(temporary)
  if (bavail * bsize < 150 * 1024 ** 2) throw new Error('剩余空间不到 150 MiB，已停止生成样本。')
}

// 源码目录可以是维护者的工作区。只取发行所需文件，在自己的副本里接好依赖。
function stageRelease(source: string, app: string) {
  const parts = ['package.json', 'LICENSE', 'packages/core/package.json', 'packages/core/src', 'server/package.json',
    'server/assets', 'server/src', 'packaging/product.ts', 'web/package.json', 'web/offline', 'web/src', 'e2e', 'eval/datasets/probability-card.jpg',
    'tsconfig.base.json', 'packages/core/tsconfig.json', 'server/tsconfig.json', 'web/tsconfig.json', 'web/tsconfig.app.json', 'web/tsconfig.node.json']
  let commit: string | undefined
  if (existsSync(join(source, '.git'))) {
    // 用不可变的提交复现安装包，忽略工作区里的临时改动和依赖。
    commit = execFileSync('git', ['-C', source, 'rev-parse', '--verify', 'HEAD^{commit}'], { encoding: 'utf8' }).trim()
    const archive = execFileSync('git', ['-C', source, 'archive', commit, '--', ...parts], { maxBuffer: 32 * 1024 ** 2 })
    mkdirSync(app)
    execFileSync('tar', ['-x', '-C', app], { input: archive })
  } else {
    for (const part of parts) cpSync(join(source, part), join(app, part), { recursive: true })
  }
  // 示例课和公共课都自带课程表，分析新原件时沿用学生已有的课表。
  writeFileSync(join(app, '.env'), 'AUTO_SYLLABUS=0\n')
  const modules = join(app, 'node_modules')
  mkdirSync(join(modules, '@exam'), { recursive: true })
  for (const name of readdirSync(join(root, 'node_modules'))) {
    if (!name.startsWith('.') && name !== '@exam') {
      symlinkSync(realpathSync(join(root, 'node_modules', name)), join(modules, name), 'junction')
    }
  }
  for (const [name, path] of [['core', 'packages/core'], ['server', 'server']]) {
    symlinkSync(join(app, path), join(modules, '@exam', name), 'junction')
  }
  symlinkSync(realpathSync(join(root, 'web/node_modules')), join(app, 'web/node_modules'), 'junction')
  return commit
}

type CourseQuestion = Question & { pointId: string; pointName: string }

async function studySample(student: Student) {
  const { course } = await student.json('/api/sample', 'POST', {})
  const path = '/api/courses/' + course.id
  const { questions } = await student.json<{ questions: CourseQuestion[] }>(path + '/questions')
  const original = questions.find(q => q.response === 'math_steps' && q.stem.includes('代数余子式'))
  assert.ok(original, '示例课缺少代数余子式题')
  // 一道随包自编题足以走完文件上传、解析、模型提取与归并。原件随数据库一起过升级。
  const form = new FormData()
  form.set('role', 'past_paper')
  form.set('file', new Blob(['示例课复习卷\n一、计算题（每小题10分，共10分）\n1. 请计算下列行列式问题。' + original.stem]), '示例卷节选.txt')
  assert.deepEqual((await student.json(path + '/sources', 'POST', form)).errors, [])
  const { job } = await student.json(path + '/analyze', 'POST', {})
  for (let i = 0; ; i++) {
    const { job: result } = await student.json('/api/jobs/' + job.id)
    if (result.status === 'done') break
    assert.ok(i < 200 && ['queued', 'running', 'pending'].includes(result.status), '发布版的考点分析未完成：' + (result.error ?? result.status))
    await delay(50)
  }
  await student.json(path + '/overrides', 'POST', { op: 'set_tier', pointId: original.pointId, tier: 'must' })
  const { points } = await student.json(path + '/points')
  assert.ok(points.some((p: { id: string; tier: string }) => p.id === original.pointId && p.tier === 'must'))

  const attempts = path + '/attempts'
  await student.json(attempts, 'POST', { questionId: original.id, correct: false, input: '忘了检查符号',
    cause: 'method_wrong', grader: 'self', confidence: 'maybe', seconds: 65 })
  const variant = await student.json('/api/math/variants/cofactor_combination?seed=52')
  const questionId = 'variant:cofactor_combination:52'
  for (const input of ['999999', String(variant.answer.value)]) {
    const { ok } = await student.json('/api/math/verify', 'POST', { spec: variant.answer, input })
    await student.json(attempts, 'POST', { pointId: original.pointId, questionId, input, correct: ok,
      confidence: 'sure', seconds: 40, grader: 'cas' })
  }
  const { items } = await student.json('/api/mistakes?courseId=' + course.id)
  assert.ok(items.some((i: { questionId: string; status: string }) => i.questionId === questionId && i.status === 'fixed'))
  const { thread } = await student.json('/api/tutor/threads', 'POST', { courseId: course.id, questionId: original.id })
  await student.stream('/api/tutor/threads/' + thread.id + '/messages', { mode: 'guide', text: '符号怎样确定？' })
  await student.json(path + '/memory', 'POST', { kind: 'note', text: '复测前先回忆符号规则。' })
  return { courseId: course.id as string, pointId: original.pointId, questionId: original.id }
}

async function savePhotoDraft(student: Student, path: string, questions: CourseQuestion[], app: string) {
  // 发行版把这道公共课条件概率题的已知人数排成了题卡。作为学生的草稿原图保存。
  const original = questions.find(q => q.stem.includes('参加甲活动') && q.stem.includes('参加乙活动'))
  assert.ok(original, '概率论公共课缺少题卡对应的条件概率题')
  const form = new FormData()
  form.set('questionId', original.id)
  const card = readFileSync(join(app, 'eval/datasets/probability-card.jpg'))
  form.set('image', new Blob([card], { type: 'image/jpeg' }), '条件概率笔记.jpg')
  const { grade } = await student.json(path + '/photo-grades', 'POST', form)
  assert.equal(grade.status, 'draft')
}

async function takeMock(student: Student, path: string, questions: CourseQuestion[]) {
  const { mock, draft } = await student.json(path + '/mocks', 'POST', { length: 'quick' })
  assert.ok(draft.ready, '公共课的模拟卷应当可以直接开考')
  const url = '/api/mocks/' + mock.id
  const { items } = await student.json(url + '/start', 'POST', {})
  const answers: Record<number, { choice?: string[]; text?: string }> = {}
  for (const item of items) {
    const answer = questions.find(q => q.stem === item.stem)?.answer
    if (answer?.spec?.type === 'choice') answers[item.ord] = { choice: answer.spec.keys }
    else if (answer) answers[item.ord] = { text: answer.content }
  }
  await student.json(url + '/answers', 'PUT', { answers })
  const result = await student.json(url + '/submit', 'POST', { selfGrade: true })
  assert.ok(result.mock.status === 'submitted' && result.report.score > 0, '交卷后应当有实际得分')
  return result.report
}

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(f =>
    f.isDirectory() ? filesIn(join(dir, f.name)) : [join(dir, f.name)])
}

// 不把命中的凭证或正文写入报错。备份是服务刚导出的原始字节，课程包还要检查解压后的内容。
export function checkPublicBytes(bytes: Buffer, secrets: string[]) {
  const privateText = /(?:\/(?:root|home|Users|tmp)\/|[a-z]:[\\/]Users[\\/]|fixtures[\\/]private|(?:ecw_token|inklamp_restore_session)=|sk-[\w-]{12,})/i
  if (privateText.test(bytes.toString('utf8')) || secrets.some(s => s && bytes.includes(Buffer.from(s)))) {
    throw new Error('样本中含设备路径或凭证，已停止生成。')
  }
}

function assertSignedOut(db: DatabaseSync) {
  assert.equal(db.prepare('SELECT count(*) AS n FROM login_codes').get()!.n, 0, '样本仍有一次性登录码')
  assert.equal(db.prepare("SELECT count(*) AS n FROM meta WHERE key IN ('session_token', 'login_base_url', 'bili_login_sessdata', 'backup_login_epoch')").get()!.n,
    0, '样本仍有设备登录设置')
}

async function generate(version: string, source: string, work: string) {
  const app = join(work, 'release')
  const commit = stageRelease(source, app)
  const moduleUrl = (name: string) => pathToFileURL(join(app, name)).href
  const { PACKAGE_VERSION } = await import(moduleUrl('packaging/product.ts'))
  assert.equal(PACKAGE_VERSION, version, '发行源码的版本与指定版本不一致')
  const { startModel } = await import(moduleUrl('e2e/fake-model.ts')) as typeof import('../e2e/fake-model.ts')
  const host = await import(moduleUrl('e2e/host.ts')) as typeof import('../e2e/host.ts')
  const { offlineTrip } = await import(moduleUrl('e2e/offline.ts')) as typeof import('../e2e/offline.ts')
  const { unpackArchive } = await import(moduleUrl('server/src/backup/archive.ts')) as typeof import('../server/src/backup/archive.ts')
  const data = join(work, 'student')
  const output = join(work, 'fixture')
  const raw = join(output, 'data')
  mkdirSync(raw, { recursive: true })
  const secrets = [source, app, work]
  const model = await startModel()
  let offlineCount: number
  let report: { score: number; total: number }
  try {
    const backend = await host.startBackend(app, data, model.origin)
    try {
      const student = new host.Student(backend.origin)
      await student.login(backend.link)
      const draft = { provider: 'custom', protocol: 'openai', baseUrl: model.origin + '/v1',
        key: 'inklamp-fixture-example', model: 'inklamp-classroom', visionModel: 'inklamp-classroom' }
      const checked = await student.json('/api/llm/model/test', 'POST', draft)
      assert.ok(checked.available && checked.verification)
      await student.json('/api/llm/model', 'POST', { ...draft, verification: checked.verification })
      const fakeKey = JSON.parse(readFileSync(join(data, 'secrets.json'), 'utf8')).model.key
      assert.ok(typeof fakeKey === 'string' && fakeKey.length > 0, '假模型应当已经保存了一份测试凭证')
      secrets.push(fakeKey)
      await student.json('/api/llm/budget', 'PUT', { budgetYuan: 7 })
      const sample = await studySample(student)
      const { course, lesson, opened } = await host.publicLesson(student, 'probability', '样本空间')
      const path = '/api/courses/' + course.id
      const session = '/api/lessons/sessions/' + opened.session.id
      const first = await student.json(session)
      const turn = first.turns.at(-1)
      await student.json(path + '/explanation-flags/lesson/' + opened.session.id + '/' + turn.seq, 'PUT', { note: '请再解释样本空间的计数。' })
      const answered = await student.stream(session + '/turns', { action: 'answer', checkId: first.session.gate.checkId, text: '8' })
      assert.equal(answered.student.check.correct, true, '第一段检查题答错了')
      await student.json(session + '/finish', 'POST', {})
      await student.json(path + '/route/' + lesson.id, 'PATCH', { wanted: true })
      const { questions } = await student.json<{ questions: CourseQuestion[] }>(path + '/questions')
      await savePhotoDraft(student, path, questions, app)
      report = await takeMock(student, path, questions)
      const day = (days: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(Date.now() + days * 86400000)
      const samplePath = '/api/courses/' + sample.courseId
      await student.json(samplePath, 'PATCH', { examAt: day(-1), passOnly: true })
      await student.json(samplePath + '/afterexam/recall', 'PUT', {
        marks: { [sample.pointId]: 'hit' }, notes: '考到了代数余子式的符号。', score: 78, status: 'done',
      })
      await student.json(path, 'PATCH', { examAt: day(-2) })
      const publicPoint = lesson.pointIds[0]
      await student.json(path + '/afterexam/recall', 'PUT', { marks: { [publicPoint]: 'hit' }, notes: '记住样本空间的计数。', score: 56, status: 'done' })
      await student.json(path + '/afterexam/makeup', 'POST', { examAt: day(14) })
      await student.json('/api/plan?budgetMin=75&startTime=09:00&bedtime=22:30')
      // 公开样本只用人人已知的离线练习签发值。签发、验分与作答入库仍由发行版完成。
      const signer = new DatabaseSync(join(data, 'app.db'))
      try { signer.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('offline:signing:v1', '00'.repeat(32)) }
      finally { signer.close() }
      offlineCount = await offlineTrip(student, undefined, undefined, sample.courseId, work)
      assert.ok(offlineCount > 0)
      await student.json(samplePath + '/attempts', 'POST', { questionId: sample.questionId, correct: false,
        input: '复测时又漏了负号', cause: 'calc_slip', grader: 'self', confidence: 'maybe', seconds: 35 })
      assert.deepEqual(model.errors, [], '假模型应能处理本次学习用到的所有请求')
      const login = new URL(backend.newLink()).searchParams.get('code')!
      assert.ok(login)
      secrets.push(login, createHash('sha256').update(login).digest('hex'), backend.origin, model.origin)
      const db = new DatabaseSync(join(data, 'app.db'), { readOnly: true })
      try { secrets.push(String(db.prepare("SELECT value FROM meta WHERE key='session_token'").get()!.value)) }
      finally { db.close() }
      const pack = Buffer.from(await (await student.request(path + '/pack')).arrayBuffer())
      checkPublicBytes(pack, secrets)
      for (const file of Object.values((await JSZip.loadAsync(pack, { checkCRC32: true })).files)) {
        if (!file.dir) checkPublicBytes(await file.async('nodebuffer'), secrets)
      }
      writeFileSync(join(output, 'course.cpack'), pack)
      checkSpace()
      const backup = Buffer.from(await (await student.request('/api/backup/export', 'POST', { preferences })).arrayBuffer())
      checkPublicBytes(backup, secrets)
      const inspect = join(work, 'inspect')
      mkdirSync(inspect)
      const header = await unpackArchive(new Response(backup).body!, inspect)
      assert.equal(header.appVersion, version)
      const snapshot = new DatabaseSync(join(inspect, 'app.db'), { readOnly: true })
      try { assertSignedOut(snapshot) } finally { snapshot.close() }
      for (const file of filesIn(inspect)) checkPublicBytes(readFileSync(file), secrets)
      writeFileSync(join(output, 'full.inklamp-backup'), backup)
    } finally { await backend.close() }
  } finally { await model.close() }

  // 保留真实数据目录中的学习状态，单独清理设备登录信息。服务退出后才能复制已提交的 WAL。
  const db = new DatabaseSync(join(data, 'app.db'))
  try {
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM login_codes; DELETE FROM meta WHERE key IN ('session_token','login_base_url')")
    assertSignedOut(db)
    db.prepare('VACUUM INTO ?').run(join(raw, 'app.db'))
  } finally { db.close() }
  cpSync(join(data, 'files'), join(raw, 'files'), { recursive: true })
  for (const file of filesIn(raw)) checkPublicBytes(readFileSync(file), secrets)

  const readme = `# Inklamp ${version} 升级样本

${commit ? '发行源码提交为 `' + commit + '`。' : '源码取自该版本的发行归档。'}

在开发仓库运行 \`node scripts/make-release-fixture.ts ${version} <该版本的源码目录>\`。脚本使用指定版本的后端、核心包、内置课和端到端假模型，模型和服务只监听本机随机端口。

- \`data/app.db\` 和 \`data/files/\` 来自服务退出后的学生目录。压实前清除本机登录设置与登录码。测试离线成绩使用固定的全零签发值。
- \`full.inklamp-backup\` 是该版本设置页导出的原始完整备份，导出时仍有登录会话、未消费的登录码和本地假模型设置。生成脚本检查备份中的数据库和原始字节。
- \`course.cpack\` 从学过的概率论公共课导出，含考点分层、课程表、分段计划和可分享的考后回忆。

学生导入线性代数示例课和概率论公共课，用一份示例题节选上传分析，听完一段课，把一道错题复测答对，向助教追问并标记课堂讲解。拍照草稿取自发行版用这道条件概率题排的公开题卡。保留考试日期、补考、学习时间设置和考后估分。模拟考得 ${report.score} / ${report.total} 分，离线练习包导回 ${offlineCount} 道作答。仅保存手机网页的回导记录。全部模型请求来自本地假服务，真实费用为 0 元。
`
  writeFileSync(join(output, 'README.md'), readme)
  const size = filesIn(output).reduce((n, path) => n + statSync(path).size, 0)
  assert.ok(size < 3_000_000, `样本共 ${size} 字节，超出 3 MB`)
  return { output, size, calls: model.calls.length }
}

export async function makeReleaseFixture(version: string, source: string) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || !source) throw new Error('请提供版本号和对应的源码目录。')
  const destination = join(releases, version)
  if (existsSync(destination)) throw new Error('这个版本已有固定样本，请保留原件。')
  mkdirSync(temporary, { recursive: true })
  checkSpace()
  const work = mkdtempSync(join(temporary, 'generate-'))
  try {
    const { output, size, calls } = await generate(version, realpathSync(source), work)
    mkdirSync(dirname(destination), { recursive: true })
    renameSync(output, destination)
    console.log(`已生成 ${version} 发布样本，共 ${size} 字节。本地假模型请求 ${calls} 次，真实花费 0 元。`)
  } finally { rmSync(work, { recursive: true, force: true }) }
}

if (import.meta.main) await makeReleaseFixture(process.argv[2] ?? '', process.argv[3] ?? '')
