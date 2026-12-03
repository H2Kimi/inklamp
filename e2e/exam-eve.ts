import assert from 'node:assert/strict'
import { math } from '@exam/core'
import type { Tab } from './browser.ts'
import type { Student } from './host.ts'

/** 用刚刚的课程、错题和已经写好的自测单走一遍，不触发出题。 */
export async function examEve(student: Student, tab: Tab | undefined, courseId: string, pointId: string, tomorrow: string) {
  const path = '/api/courses/' + courseId
  if (tab) {
    await tab.button('改考试日期').click()
    await tab.page.getByRole('button', { name: /^选择考试日期/ }).click()
    const calendar = tab.page.getByRole('dialog', { name: '选择考试日期' })
    await calendar.getByRole('grid').waitFor()
    const [year, month, date] = tomorrow.split('-').map(Number)
    const day = calendar.getByRole('button', { name: new RegExp(year + '年\\s*' + month + '月\\s*' + date + '日') })
    // 建课时填了七天后，月底可能要往前翻一个月。
    if (!await day.isVisible()) await calendar.locator('button[slot="previous"]').click()
    await day.click()
    await tab.button('保存').click()
    await tab.page.getByRole('dialog', { name: '改课程信息' }).waitFor({ state: 'hidden' })
  } else await student.json(path, 'PATCH', { examAt: tomorrow })
  const { course } = await student.json(path)
  assert.equal(course.examAt, tomorrow)
  const questionId = 'variant:cofactor_combination:52'
  for (let i = 0; i < 2; i++) await student.json(path + '/attempts', 'POST', { pointId, questionId, correct: false, confidence: 'sure', grader: 'cas', seconds: 35 })
  const summary = await student.json(path + '/exam-eve')
  assert.ok(summary.retest.stuck >= 1 && summary.retest.count >= summary.retest.stuck)
  assert.equal(summary.sheet.kind, 'sheet')
  const first = await student.json(path + '/first-steps')
  assert.equal(first.points.length, summary.firstSteps.count)
  assert.equal(first.points.find((p: { id: string }) => p.id === pointId)?.example?.source, 'program')
  const { plan } = await student.json('/api/plan?date=' + tomorrow + '&budgetMin=90&startTime=08:00')
  const mine = plan.items.filter((i: { courseId: string }) => i.courseId === courseId)
  assert.ok(mine.some((i: { action: string }) => i.action === 'first_steps'))
  assert.ok(mine.every((i: { action: string }) => ['first_steps', 'review', 'practice'].includes(i.action)))
  const today = await student.json('/api/plan?budgetMin=90')
  assert.ok(today.plan.items.every((i: { courseId: string; action: string }) =>
    i.courseId !== courseId || ['first_steps', 'review', 'practice'].includes(i.action)))
  if (!tab) return
  const home = async () => {
    await tab.visit('#/', '明天考')
    return tab.page.getByRole('region', { name: course.name + '考前复习' })
  }
  let card = await home()
  await card.getByRole('button', { name: '开始复测' }).click()
  await tab.visible('复测')
  await tab.visible('第 1 / ' + summary.retest.count + ' 道')
  await tab.page.getByRole('heading', { name: '复测', exact: true }).waitFor()
  await tab.button('核对').waitFor()
  const expected = math.exampleSteps('cofactor_combination', 52).answer
  assert.equal(expected.type, 'scalar')
  await tab.page.getByLabel('答案', { exact: true }).fill(String(expected.value))
  await tab.submit(path + '/attempts', () => tab.button('核对').click())
  assert.ok((await student.json(path + '/attempts')).attempts.some((a: { questionId: string; correct: boolean }) => a.questionId === questionId && a.correct))
  card = await home()
  await card.getByRole('button', { name: '打开自测单' }).click()
  await tab.visible('在屏幕上自测')
  card = await home()
  await card.getByRole('button', { name: '看第一步' }).click()
  await tab.visible('第一步')
  await tab.button('完整步骤').first().click()
  await tab.visible('答案 · 程序核算')
  await tab.visit('#/c/' + courseId + '/mock', '必考题「第一步」快看')
  await tab.page.getByRole('link', { name: '必考题「第一步」快看' }).click()
  await tab.visible('第一步')
  await student.json(path + '/onepage/form', 'PUT', { form: 'open' })
  card = await home()
  await card.getByRole('button', { name: '打开一页纸' }).click()
  await tab.button('打印').waitFor()
  await tab.page.locator('.sheet-page').getByText(/先划去元素所在的行和列/).waitFor()
  const pdf = await tab.page.pdf({ format: 'A4', preferCSSPageSize: true })
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, 1, '这一页纸应能印在一张 A4 上')
  // 让这门课在首页打开期间开考，学生不用刷新就能进考后记录。
  await student.json(path, 'PATCH', { examAt: new Date(Date.now() + 6000).toISOString() })
  await tab.visit('#/', /还有 1 分钟|明天考/)
  await tab.page.getByRole('region', { name: course.name + '考前复习' }).waitFor()
  await tab.button('记一下').waitFor({ timeout: 12_000 })
  assert.equal(await tab.page.getByRole('region', { name: course.name + '考前复习' }).count(), 0)
  await tab.button('记一下').click()
  await tab.visible('期末考后回忆')
}
