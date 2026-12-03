import assert from 'node:assert/strict'
import type { Tab } from './browser.ts'
import type { Student } from './host.ts'
import { notesName, paperName, pastPaper, pastStem, wordNotes } from './materials.ts'

export async function enroll(student: Student, tab: Tab | undefined, name: string, examAt: string) {
  const paper = pastPaper()
  const notes = await wordNotes()
  if (tab) {
    await tab.visit('#/new', '把这门课的资料拖进来')
    await tab.page.getByLabel('课程名', { exact: true }).fill(name)
    const [picker] = await Promise.all([
      tab.page.waitForEvent('filechooser'), tab.page.getByRole('button', { name: /把这门课的资料拖进来/ }).click(),
    ])
    await picker.setFiles([
      { name: paperName, mimeType: 'text/plain', buffer: Buffer.from(await paper.arrayBuffer()) },
      { name: notesName, mimeType: notes.type, buffer: Buffer.from(await notes.arrayBuffer()) },
    ])
    await tab.button(paperName).waitFor()
    await tab.button(notesName).waitFor()
  } else {
    const { course } = await student.json('/api/courses', 'POST', { name, base: 'zero' })
    const form = new FormData()
    form.append('file', paper, paperName)
    form.append('file', notes, notesName)
    const upload = await student.json('/api/courses/' + course.id + '/sources', 'POST', form)
    assert.deepEqual(upload.errors, [], '上传资料时报告了文件错误')
  }
  const { courses } = await student.json('/api/courses')
  assert.equal(courses.length, 1, '一次上传应只建一门课')
  const [course] = courses
  assert.equal(course.name, name, '建课后没有保留学生填的课程名')
  const path = '/api/courses/' + course.id
  assert.equal((await student.json(path, 'PATCH', { examAt })).course.examAt, examAt)
  const { sources } = await student.json(path + '/sources')
  assert.equal(sources.length, 2, '资料页应有两份文件')
  const pages = async (file: string, role: string) => {
    const source = sources.find((s: { fileName: string }) => s.fileName === file)
    assert.ok(source?.pageCount > 0 && source.charCount > 0, `「${file}」没有读出正文`)
    assert.equal(source.role, role, `「${file}」的资料类型不对`)
    return (await student.json(path + '/sources/' + source.id)).pages
  }
  assert.ok((await pages(paperName, 'past_paper'))[0].text.includes(pastStem), '往年卷的题面不完整')
  assert.match((await pages(notesName, 'notes'))[0].text, /\\frac\{7\}\{13\}/, 'Word 的分子和分母在预览里丢失')
  if (tab) {
    await tab.visit(`#/c/${course.id}/sources`, paperName)
    await tab.button(notesName).click()
    await tab.visible('分式的分子和分母')
    const fraction = tab.page.locator('main .katex').filter({ has: tab.page.locator('mfrac') })
    await fraction.first().waitFor()
    assert.equal(await fraction.first().locator('mfrac').textContent(), '713', '资料页上的分式应显示分子 7、分母 13')
  }
  return course
}
