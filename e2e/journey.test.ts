import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { math } from '@exam/core'
import { openBrowser, type Tab } from './browser.ts'
import { attend, type Step } from './classroom.ts'
import { enroll } from './enrollment.ts'
import { examEve } from './exam-eve.ts'
import { startModel, tutorText } from './fake-model.ts'
import { connectModel, publicLesson, safeMessage, startBackend, Student } from './host.ts'
import { pastStem } from './materials.ts'
import { offlineTrip } from './offline.ts'
import { scratch, stageSource } from './workspace.ts'

const courseName = '线性代数练习课'
const day = (offset: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(Date.now() + offset * 86400000)

async function snapshot(student: Student, path: string, sessionPath: string) {
  const [catalog, memory, mistakes, syllabus, attempts, session, mastery] = await Promise.all([
    student.json('/api/courses'), student.json(path + '/memory'), student.json('/api/mistakes'),
    student.json(path + '/syllabus'), student.json(path + '/attempts'), student.json(sessionPath), student.json(path + '/mastery'),
  ])
  return {
    courses: catalog.courses.map(({ id, name, examAt, passOnly, counts }: any) => ({ id, name, examAt, passOnly, counts })),
    memory, mistakes, attempts, mastery, lessons: syllabus.syllabus.chapters, progress: session.session.progress,
    status: session.session.status, turns: session.turns.map(({ seq, role, text, check }: any) => ({ seq, role, text, check })),
  }
}

test('学生从第一次登录一路复习，换电脑后继续', { timeout: 180_000 }, async t => {
  const work = scratch('e2e-')
  const lifetime = new AsyncDisposableStack()
  t.after(() => lifetime.disposeAsync())
  lifetime.defer(() => rmSync(work, { recursive: true, force: true }))
  const app = stageSource(work)
  const model = await startModel()
  lifetime.defer(model.close)
  let ui: Tab | undefined
  const available = await openBrowser(work)
  const browser = 'tab' in available ? available : undefined
  if (browser) lifetime.defer(browser.close)
  await t.test('真实浏览器页面检查', { skip: 'reason' in available ? available.reason : false }, () => {
    t.diagnostic('浏览器版本 ' + browser!.version)
  })
  const step: Step = async (name, run) => {
    let passed = false
    let result
    await t.test(name, async () => {
      try {
        result = await run()
        browser?.check()
        assert.deepEqual(model.errors, [], '本地模型收到无法识别的请求')
        passed = true
      } catch (e) {
        const seen = ui ? await ui.describe() : ''
        let detail = safeMessage((e as Error).message)
        try { browser?.check() } catch (err) { detail += '\n' + safeMessage((err as Error).message) }
        if (model.errors.length) detail += '\n假模型收到：' + safeMessage(model.errors.join('、'))
        throw new Error(`${name}失败。\n${detail}${seen ? '\n页面显示「' + seen + '」' : ''}`)
      }
    })
    if (!passed) throw new Error('走查停在「' + name + '」')
    return result!
  }
  const host = async (name: string) => {
    const server = await startBackend(app, join(work, name), model.origin)
    lifetime.defer(server.close)
    return server
  }
  const server = await host('原电脑')
  let student = new Student(server.origin)
  await step('打开一次性链接，首次登录看到建课引导', async () => {
    await student.login(server.link)
    assert.deepEqual((await student.json('/api/courses')).courses, [])
    await student.home()
    if (browser) {
      ui = await browser.tab()
      await ui.login(server.newLink())
      await ui.visible('第一次用，三步开始')
    }
  })
  await step('选择中转站，从目录选型号，接上后读回', async () => {
    assert.equal((await student.json('/api/llm/model')).source, 'none')
    if (ui) {
      await ui.visit('#/settings', '设置')
      await ui.button('使用中转站').click()
      await ui.page.getByLabel('连接地址').fill(model.origin)
      await ui.page.getByLabel('Key', { exact: true }).fill('inklamp-local-example')
      await ui.button('获取模型列表').click()
      const field = ui.page.getByRole('combobox', { name: '文字模型', exact: true })
      await field.fill('CLASS')
      await ui.page.getByRole('option', { name: 'inklamp-vision' }).waitFor({ state: 'hidden' })
      await ui.page.getByRole('option', { name: 'inklamp-classroom' }).waitFor()
      assert.equal(await ui.page.getByRole('option').count(), 1)
      await field.press('ArrowDown')
      await field.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true })
      assert.equal(await field.inputValue(), 'CLASS', '输入法组字时应保留正在筛选的文字')
      await field.press('Enter')
      await ui.page.getByRole('listbox').waitFor({ state: 'hidden' })
      await ui.page.getByRole('combobox', { name: '看图模型', exact: true }).click()
      await ui.page.getByRole('option', { name: 'inklamp-vision' }).click()
      await ui.button('接上').click()
      await ui.visible(/已接上.*中转站/)
    } else {
      const result = await student.json('/api/llm/models', 'POST', { provider: 'custom', protocol: 'openai', baseUrl: model.origin, key: 'inklamp-local-example' })
      assert.ok(result.models.includes('inklamp-classroom'))
      await connectModel(student, model.origin)
    }
    const saved = await student.json('/api/llm/model')
    assert.equal(saved.source, 'saved')
    assert.equal(saved.baseUrl, model.origin + '/v1')
    assert.equal(saved.model, 'inklamp-classroom')
    if (ui) assert.equal(saved.visionModel, 'inklamp-vision')
    assert.deepEqual(model.calls, ['获取模型列表', '连接测试'], '两个型号应共用一次目录，点接上才测试')
    if (ui) {
      await ui.button('更换模型或 Key').click()
      assert.equal(await ui.page.getByLabel('Key', { exact: true }).inputValue(), '')
      await ui.button('获取模型列表').click()
      const field = ui.page.getByRole('combobox', { name: '文字模型', exact: true })
      await ui.page.getByRole('option', { name: 'inklamp-classroom' }).waitFor()
      await field.press('Escape')
      await ui.page.getByRole('listbox').waitFor({ state: 'hidden' })
      assert.equal(await field.inputValue(), saved.model)
      await ui.page.getByRole('main').getByRole('button', { name: '取消', exact: true }).click()
    }
  })
  const course = await step('新建课程，上传自编往年卷和带分式的 Word 笔记', () =>
    enroll(student, ui, courseName, day(7)))
  const path = '/api/courses/' + course.id
  const route = '#/c/' + course.id
  const point = await step('分析资料，确认考点及原题归属', async () => {
    const quote = await student.json(path + '/analyze/quote')
    assert.equal(quote.papers, 1)
    const tab = ui
    const { job } = tab ? await tab.submit(path + '/analyze', () => tab.button('开始分析').click())
      : await student.json(path + '/analyze', 'POST', {})
    const deadline = Date.now() + 15_000
    let state
    do {
      state = (await student.json('/api/jobs/' + job.id)).job
      if (!['queued', 'running', 'pending'].includes(state.status)) break
      await delay(100)
    } while (Date.now() < deadline)
    assert.equal(state.status, 'done', '资料分析未完成。' + safeMessage(JSON.stringify(state.steps)))
    const points = await student.json(path + '/points')
    assert.equal(points.unassignedQuestions, 0)
    assert.equal(points.questionsTotal, 1)
    const p = points.points[0]
    assert.equal(p.questions[0]?.stem, pastStem)
    const confirmed = await student.json(path + '/overrides', 'POST', { op: 'rename', pointId: p.id, name: '代数余子式的计算' })
    assert.equal(confirmed.points[0]?.name, '代数余子式的计算')
    await ui?.visit(route + '/points', '开始复习')
    await ui?.visible('代数余子式的计算')
    return p.id as string
  })
  const lesson = await step('生成复习路线，计划里有这门课和可上的课', async () => {
    if (ui) {
      await ui.button('开始复习').click()
      await ui.visible('复习路线')
    }
    const syllabus = await student.json(path + '/syllabus')
    const lesson = syllabus.current
    assert.ok(lesson?.id && lesson.title === '代数余子式', '没有生成能进入的第一课')
    const schedule = await student.json(path + '/route?startTime=09:00&budgetMin=120')
    assert.ok(schedule.route.days.some((d: any) => d.items.some((i: any) => i.lessonId === lesson.id)), '临近考试的课程没有排进复习路线')
    await ui?.visit('#/plan', '今天的任务')
    await ui?.visit(route + '/lesson', '复习路线')
    await ui?.visible('开始上课')
    return lesson.id as string
  })
  const classroom = await attend(step, student, ui, course.id, lesson)
  const past = await step('做一道换数同类题，再做往年原题，记下错因', async () => {
    const practice = await student.json(path + '/points/' + point + '/practice')
    const family = practice.variants.find((f: any) => f.family === 'cofactor_combination')?.family
    assert.ok(family, '做题页没有相应的换数题')
    await ui?.visit(route + '/learn?point=' + point + '&mode=practice&family=' + family, /换数字的同类题/)
    const v = await student.json('/api/math/variants/' + family + '?seed=641')
    const answer = math.stemSteps(v.stem)?.answer
    assert.ok(answer?.type === 'scalar', '换数题的题面缺少核算条件')
    const input = String(answer.value)
    const verified = await student.json('/api/math/verify', 'POST', { spec: v.answer, input })
    assert.equal(verified.ok, true)
    const good = await student.json(path + '/attempts', 'POST', { questionId: `variant:${family}:641`, pointId: point, input, correct: verified.ok, confidence: 'sure', grader: 'cas', seconds: 40 })
    assert.equal(good.attempt.correct, true)
    await ui?.visit(route + '/learn?point=' + point + '&mode=practice', '看答案和思路')
    const q = practice.questions[0]
    assert.equal(q.stem, pastStem)
    const solution = await student.json(path + '/questions/' + q.id + '/solution')
    assert.equal(solution.solution?.by, 'program', '往年原题没有可对照的解答')
    const tab = ui
    let bad
    if (tab) {
      await tab.page.getByLabel(/我的答案/).fill('777')
      await tab.button('看答案和思路').click()
      await tab.button('做错了').click()
      bad = await tab.submit(path + '/attempts', () => tab.button('方法不对').click())
    } else bad = await student.json(path + '/attempts', 'POST', { questionId: q.id, input: '777', correct: false, cause: 'method_wrong', confidence: 'maybe', grader: 'self', seconds: 30 })
    assert.equal(bad.attempt.correct, false)
    assert.equal(bad.attempt.questionId, q.id)
    return q.id as string
  })
  const mistakesPage = '#/mistakes?' + new URLSearchParams({ course: course.id, qc: course.id, q: past })
  const tutor = await step('错题本找到刚做错的题，向助教追问', async () => {
    const { items } = await student.json('/api/mistakes?courseId=' + course.id)
    const item = items.find((m: any) => m.questionId === past)
    assert.equal(item?.stem, pastStem)
    assert.equal(item.attempts[0].input, '777')
    assert.equal(item.lastCause, 'method_wrong')
    const { thread } = await student.json('/api/tutor/threads', 'POST', { courseId: course.id, questionId: past })
    const messages = `/api/tutor/threads/${thread.id}/messages`
    const tab = ui
    let reply
    if (tab) {
      await tab.visit(mistakesPage, '方法不对')
      await tab.page.getByLabel('问助教').fill('下标应该怎么看？')
      await tab.stream(messages, () => tab.button('发送').click())
      await tab.visible(tutorText)
      const history = await student.json('/api/tutor/thread?' + new URLSearchParams({ courseId: course.id, questionId: past }))
      reply = { message: history.messages.at(-1) }
    } else reply = await student.stream(messages, { mode: 'guide', text: '下标应该怎么看？' })
    assert.equal(reply.message.text, tutorText)
    await ui?.visit(mistakesPage, tutorText)
    return { id: thread.id as string, seq: reply.message.seq as number }
  })
  await step('限时模拟，保存作答、交卷、看到分数与逐题复盘', async () => {
    await ui?.visit(route + '/mock', /出一套|出卷/)
    const draft = await student.json(path + '/mocks', 'POST', { length: 'quick' })
    assert.equal(draft.mock.status, 'draft')
    const url = '/api/mocks/' + draft.mock.id
    const page = route + '/mock?m=' + draft.mock.id
    assert.ok(draft.draft.ready, '这套自编计算卷应当已备好')
    await ui?.visit(page, '开始')
    const tab = ui
    const started = tab ? await tab.submit(url + '/start', () => tab.button('开始').click()) : await student.json(url + '/start', 'POST', {})
    assert.ok(started.clock.running && started.clock.remainingSec > 0, '考场倒计时没有开始')
    assert.ok(started.items.length > 0, '考场里没有题目')
    await ui?.visit(page + '&exam=1', '交卷')
    const answers: Record<string, { text: string }> = {}
    for (const item of started.items) {
      assert.ok(!item.key && !item.grade, '交卷前卷面不应带参考答案')
      const solved = math.stemSteps(item.stem)?.answer
      if (solved?.type === 'scalar') answers[item.ord] = { text: String(solved.value) }
      else {
        assert.match(item.stem, /计算.*阶行列式/, '卷面应是代数余子式或行列式计算题')
        const [matrix] = math.extractLatexMatrices(item.stem)
        assert.ok(matrix?.rows.length, '卷面没有给出计算行列式所需的矩阵')
        answers[item.ord] = { text: math.qs(math.det(matrix.rows)) }
      }
    }
    if (tab) {
      const lastOrd = started.items.at(-1).ord
      await Promise.all([
        tab.page.waitForResponse((r: any) => r.url().endsWith(url + '/answers') && r.request().method() === 'PUT'
          && r.request().postDataJSON().answers?.[lastOrd]?.text === answers[lastOrd].text && r.ok()),
        (async () => {
          for (const item of started.items) await tab.page.locator('#q-' + item.ord).getByRole('textbox').fill(answers[item.ord].text)
        })(),
      ])
    } else await student.json(url + '/answers', 'PUT', { answers })
    const saved = await student.json(url)
    assert.equal(saved.mock.status, 'doing')
    for (const item of saved.items) assert.equal(item.answer?.text, answers[item.ord].text, `第 ${item.no} 题的作答没有保存`)
    let result
    if (tab) {
      await tab.button('交卷').click()
      result = await tab.submit(url + '/submit', () => tab.page.getByRole('alertdialog').getByRole('button', { name: '交卷' }).click())
    } else result = await student.json(url + '/submit', 'POST', {})
    assert.equal(result.mock.status, 'submitted')
    assert.ok(result.report.total > 0)
    assert.equal(result.report.score, result.report.total, '每道题均从卷面算对，成绩单应给满分')
    assert.equal(result.items.length, started.items.length, '成绩单缺题')
    assert.ok(result.items.every((i: any) => i.grade.correct && i.grade.status === 'final'))
    await ui?.visit(page, '逐题复盘')
  })
  await step('生成自测单，翻答案并标记会不会', async () => {
    const sheet = await student.json(path + '/sheet', 'POST', {})
    assert.equal(sheet.status, 'ready')
    const group = sheet.sheet.groups[0]
    assert.equal(group.pointId, point)
    assert.match(group.a, /偶数/)
    await ui?.visit(route + '/sheet', group.q)
    if (ui) { await ui.button('看答案').click(); await ui.visible(/行列下标之和为偶数/) }
    const feedback = await student.json(path + '/sheet/marks', 'POST', { pointId: point, mark: 'know', seconds: 15 })
    assert.equal(feedback.counts.markedToday, 1)
    assert.equal(feedback.mark.mark, 'know')
  })
  await step('设为明天考试，从首页直接复测、自测和看必考题第一步', () =>
    examEve(student, ui, course.id, point, day(1)))
  await step('记下考后回忆和估分，转为补考复习', async () => {
    const result = await student.json(path + '/afterexam/recall', 'PUT', { marks: { [point]: 'hit' }, notes: '考了按行展开', score: 4, status: 'done' })
    assert.equal(result.recall.score, 4)
    assert.equal(result.recall.marks[point], 'hit')
    await ui?.visit(route + '/afterexam', '期末考后回忆')
    const examAt = day(28)
    const changed = await student.json(path + '/afterexam/makeup', 'POST', { examAt })
    assert.equal(changed.makeup.examAt, examAt)
    const reread = await student.json(path)
    assert.ok(reread.course.passOnly && reread.course.examAt === examAt)
    await ui?.visit(route + '/afterexam', /补考日期|补考复习中|补考复习/)
  })
  const publicCourses: string[] = []
  for (const [id, label, topic] of [['probability', '概率论与数理统计', '样本空间'], ['modern-history', '中国近现代史纲要', '鸦片战争']]) {
    await step('随包导入' + label + '，按审定稿开课', async () => {
      const catalog = (await student.json('/api/public-courses')).courses
      assert.equal(new Set(catalog.map((c: any) => c.id)).size, 6, '公共课清单应有六门不同的课')
      await ui?.visit('#/new?from=public', label)
      const { course, lesson } = await publicLesson(student, id, topic)
      publicCourses.push(course.id)
      assert.equal(course.name, label)
      await ui?.visit(`#/c/${course.id}/lesson?l=${lesson.id}`, lesson.title)
      await ui?.visible(new RegExp(topic))
      await ui?.visible(/这里讲得不对|我会了/)
    })
  }
  await step('三门课争一小时，先考的概率论仍排得进计划', async () => {
    const [near, far] = publicCourses
    await student.json('/api/courses/' + near, 'PATCH', { examAt: day(2) })
    await student.json('/api/courses/' + far, 'PATCH', { examAt: day(24) })
    const { plan } = await student.json('/api/plan?' + new URLSearchParams({ date: day(1), startTime: '09:00', budgetMin: '60' }))
    assert.ok(plan.items.some((item: any) => item.courseId === near && item.minutes > 0),
      '明天只能学一小时，计划把后天考试的概率论整门挤掉了')
    await ui?.visit('#/plan', '今天的任务')
    await ui?.visible(/概率论与数理统计/)
    await ui?.visible(/概率论与数理统计 2 天后考，先排；.*今天不排。/)
  })
  await step('导出离线练习包，手机断网做完，成绩导回电脑', async () => {
    const added = await offlineTrip(student, browser, ui, course.id, work)
    t.diagnostic(`离线回导 ${added} 题`)
  })
  await step('在全新的电脑恢复备份，重新登录核对课程、记忆、错题与进度', async () => {
    await ui?.visit('#/settings', '备份到一个文件')
    const before = await snapshot(student, path, classroom.path)
    assert.ok(before.courses.length === 3 && before.memory.lessonLogs.length && before.mistakes.items.length && before.progress.answered === 2)
    const file = join(work, '换电脑.inklamp-backup')
    if (ui) {
      const [download] = await Promise.all([ui.page.waitForEvent('download'), ui.button('备份到一个文件').click()])
      assert.match(download.suggestedFilename(), /\.inklamp-backup$/)
      await download.saveAs(file)
      await ui.visible('备份已开始下载。')
    }
    const clean = await host('新电脑')
    const destination = new Student(clean.origin)
    await destination.login(clean.link)
    assert.deepEqual((await destination.json('/api/courses')).courses, [])
    let archive: Blob
    if (ui && browser) {
      await ui.close()
      ui = await browser.tab()
      await ui.login(clean.newLink())
      await ui.visit('#/settings', '从备份恢复')
      const [chooser] = await Promise.all([ui.page.waitForEvent('filechooser'), ui.button('从备份恢复').click()])
      await chooser.setFiles(file)
      const confirm = ui.page.getByRole('alertdialog')
      await confirm.getByText('3 门课', { exact: true }).waitFor()
      await confirm.getByRole('button', { name: '确认替换并恢复' }).waitFor()
      const [discarded] = await Promise.all([
        ui.page.waitForResponse((r: any) => r.request().method() === 'DELETE' && new URL(r.url()).pathname.startsWith('/api/backup/preview/')),
        confirm.getByRole('button', { name: '取消' }).click(),
      ])
      assert.ok(discarded.ok(), '取消后未释放这份预览')
      archive = new Blob([await readFile(file)], { type: 'application/octet-stream' })
    } else {
      const backup = await student.request('/api/backup/export', 'POST', {})
      assert.match(backup.headers.get('content-disposition') ?? '', /\.inklamp-backup/)
      archive = await backup.blob()
    }
    student = destination
    const preview = await student.json('/api/backup/inspect', 'POST', archive)
    assert.equal(preview.courseCount, 3)
    const restored = await student.json('/api/backup/restore', 'POST', { id: preview.id, confirm: true })
    assert.ok(restored.ok && restored.revision, '没有完成恢复')
    await assert.rejects(student.request('/api/courses'), /返回 401/, '恢复后应要求重新登录')
    await student.login(clean.newLink())
    const after = await snapshot(student, path, classroom.path)
    for (const key of Object.keys(before) as (keyof typeof before)[]) assert.deepEqual(after[key], before[key], `换电脑后「${key}」不一致`)
    assert.equal((await student.json('/api/llm/model')).source, 'none')
    if (ui && browser) {
      await ui.close()
      ui = await browser.tab()
      await ui.login(clean.newLink())
      await ui.visit('#/', courseName)
      await ui.visit(mistakesPage, tutorText)
    }
  })
  await step('标记「这里讲得不对」，导出原文及学生备注', async () => {
    const note = '请把划去哪一列讲得更清楚。'
    if (ui) {
      await ui.button('这里讲得不对').first().click()
      await ui.page.getByLabel('哪里不对（可不填）').fill(note)
      await ui.button('记下').click()
      await ui.button('修改讲解问题').waitFor()
    } else {
      const saved = await student.json(`${path}/explanation-flags/tutor/${tutor.id}/${tutor.seq}`, 'PUT', { note })
      assert.equal(saved.note, note)
    }
    await ui?.visit('#/settings', '导出讲解问题')
    const { items } = await student.json('/api/explanation-flags/export?format=json')
    assert.equal(items.length, 1)
    const flag = items[0]
    assert.equal(flag.note, note)
    assert.equal(flag.reply, tutorText)
    assert.equal(flag.courseName, courseName)
    assert.equal(flag.questionId, past)
    assert.equal(flag.origin, 'model')
    assert.equal(flag.promptVersion, 'tutor-turn-v5')
    let content: string
    if (ui) {
      await ui.button('导出讲解问题').click()
      const [download] = await Promise.all([ui.page.waitForEvent('download'), ui.page.getByRole('menuitem', { name: '给人阅读' }).click()])
      assert.match(download.suggestedFilename(), /\.md$/)
      const file = join(work, '讲解问题.md')
      await download.saveAs(file)
      content = await readFile(file, 'utf8')
    } else {
      const md = await student.request('/api/explanation-flags/export?format=md')
      assert.match(md.headers.get('content-disposition') ?? '', /attachment/)
      content = await md.text()
    }
    assert.ok(content.includes(tutorText) && content.includes(note))
    await ui?.settle()
    for (const required of ['连接测试', 'extract_paper', 'merge_points', 'syllabus', 'lesson_plan', 'lesson_turn', 'lesson_finish', 'tutor_turn', 'self_test']) {
      assert.ok(model.calls.includes(required), `没有经过假模型的「${required}」步骤`)
    }
    t.diagnostic(`本地假模型收到 ${model.calls.length} 次请求`)
  })
})
