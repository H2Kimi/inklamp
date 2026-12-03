import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { reportParts, selectedProof, type OfflinePack } from '../server/src/offline/format.ts'
import type { Browser, Tab } from './browser.ts'
import type { Student } from './host.ts'

export async function offlineTrip(student: Student, browser: Browser | undefined, tab: Tab | undefined, course: string, work: string) {
  const path = `/api/courses/${course}/offline`
  const file = join(work, '手机错题.html')
  let html: string
  if (tab) {
    await tab.button('离线练习包').click()
    const dialog = tab.page.getByRole('dialog')
    await dialog.getByLabel('课程', { exact: true }).selectOption(course)
    await dialog.getByLabel('练习范围').selectOption('mistakes')
    const [download] = await Promise.all([
      tab.page.waitForEvent('download'), tab.button('导出手机练习包').click(),
    ])
    await download.saveAs(file)
    await dialog.getByText(/已下载练习包/).waitFor()
    html = await readFile(file, 'utf8')
  } else {
    const res = await student.request(path + '/export', 'POST', { scope: 'mistakes' })
    assert.match(res.headers.get('content-disposition') ?? '', /attachment/)
    html = await res.text()
  }
  const serialized = /<script type="application\/json" id="pack">(.*?)<\/script>/s.exec(html)
  assert.ok(serialized, '导出的练习文件没有题目')
  const pack: OfflinePack = JSON.parse(serialized[1])
  const items = pack.items.filter(item => item.proofs)
  assert.ok(items.length && items.some(i => i.kind === '往年题'), '刚做错的往年题没有进入离线包')
  let codes: string[]
  if (browser && tab) {
    const phone = await browser.tab(true)
    try {
      await phone.page.goto(pathToFileURL(file).href)
      await phone.visible(pack.courseName)
      for (const item of items) {
        if (item.spec) {
          await phone.button('不会，看看答案').click()
          await phone.button('记下这题').click()
        } else {
          await phone.button('看答案和思路').click()
          await phone.button('我做对了').click()
        }
        const next = phone.page.getByRole('button', { name: /^(下一题|查看成绩)$/ })
        await next.click()
      }
      if (await phone.page.locator('#practice').isVisible()) await phone.button('导出成绩').click()
      await phone.visible('练习成绩')
      assert.match(await phone.page.locator('#summary').innerText(), new RegExp(`已答 ${items.length} / ${items.length} 题`))
      codes = [await phone.page.getByLabel(/成绩文字/).inputValue()]
      await phone.settle()
    } finally { await phone.close() }
    await tab.button('导入手机成绩').click()
    await tab.page.getByLabel('成绩文字').waitFor()
  } else {
    // 没有浏览器时也走同一份已签发的文件和手机的成绩编码，电脑照常独立复判。
    codes = reportParts(pack, items.map(i => ({
      questionId: i.questionId, pointId: i.pointId, at: Date.now(), seconds: 15, input: '', confidence: 'maybe',
      correct: !i.spec, seal: selectedProof(i, !i.spec, 'maybe'),
    })))
  }
  let added = 0
  for (const code of codes) {
    let first
    if (tab) {
      await tab.page.getByLabel('成绩文字').fill(code)
      first = await tab.submit(path + '/import', () => tab.button('确认导入').click())
      await tab.page.getByRole('dialog').getByText(`新记入 ${first.added} 道，已记过 0 道。`).waitFor()
    } else first = await student.json(path + '/import', 'POST', { code })
    assert.equal(first.duplicates, 0)
    added += first.added
    const again = await student.json(path + '/import', 'POST', { code })
    assert.deepEqual(again, { added: 0, duplicates: first.added }, '同一段手机成绩导了两次')
  }
  assert.equal(added, items.length, '手机做完的题数与电脑新记下的题数不同')
  return added
}
