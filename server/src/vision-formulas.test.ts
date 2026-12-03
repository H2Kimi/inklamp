import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LlmJsonRequest } from '@exam/core'
import { inlineFormulaPdf } from '@exam/core/ingest/testing/pdf.ts'
import { getPages } from './repo.ts'
import { FakeLlm, setup } from './test-helpers.ts'

class FormulaVision extends FakeLlm {
  pageCalls = 0
  override async chatJson<T>(req: LlmJsonRequest<T>) {
    assert.ok(req.step.startsWith('vision_page'))
    assert.ok(Array.isArray(req.user) && req.user.some(p => p.type === 'image'))
    this.pageCalls++
    return { data: req.validate({ text: '示例中间的公式是 $g=u+v$，其中两项都为正。', header: {} }),
      usage: { promptTokens: 10, completionTokens: 20, model: 'fake' }, cached: false, costYuan: 0 }
  }
}

test('混排 PDF 只给公式小图所在页报价和看图，缺模型时导向设置，旧资料重传可补标', async t => {
  const s = await setup({ llm: null })
  t.after(s.cleanup)
  const c = s.client
  const { db } = s.handle.ctx
  const course = (await c.createCourse()).id
  const upload = async () => {
    const res = await c.upload(course, [{ name: '公式小图.pdf', data: inlineFormulaPdf() }], 'past_paper')
    assert.equal(res.status, 201)
    return (await res.json()).sources[0]
  }
  const source = await upload()
  assert.equal(source.pageCount, 2)
  assert.equal(source.visionPages, 1)
  assert.match(source.warnings.join(' '), /第 2 页的文字里夹着小图/)
  const path = `/api/courses/${course}/sources/${source.id}/vision`
  const pages = () => getPages(db, course, source.id)
  const clean = pages()[0]
  const clearWarning = () => db.prepare("UPDATE sources SET warnings_json = '[]' WHERE id = ?").run(source.id)
  // 模拟旧版本已经去重入库，重传在原资料上补标。
  clearWarning()
  db.prepare('UPDATE pages SET needs_vision = 0, math_heavy = 0 WHERE source_id = ?').run(source.id)
  const again = await upload()
  assert.equal(again.duplicate, true)
  assert.equal(again.visionPages, 1)
  assert.deepEqual(pages().map(p => p.needsVision), [false, true])
  const image = () => {
    const f = new FormData()
    f.append('image', new Blob([Uint8Array.from([255,216,255,192,0,11,8,0,128,0,96,1,1,17,0,255,217])]), '页面.jpg')
    return f
  }
  await c.json('POST', path + '/images/1', 400, { form: image() })
  await c.json('GET', path + '/quote', 409)
  await c.json('POST', path + '/images/2', 201, { form: image() })
  const quote = () => c.json('GET', path + '/quote', 200)
  const options = async () => {
    const q = await quote()
    assert.deepEqual(q.pages, [2])
    return { json: { quote: q.quote, double: false, again: false } }
  }
  const noModel = await c.json('POST', path + '/start', 400, await options())
  assert.equal(noModel.needKey, true)
  const fake = new FormulaVision()
  s.handle.ctx.setLlm(fake)
  s.handle.ctx.llmInfo.budgetYuan = 1
  const { job } = await c.json('POST', path + '/start', 202, await options())
  assert.equal((await c.waitJob(job.id)).status, 'done')
  assert.equal(fake.pageCalls, 1)
  const [first, second] = pages()
  assert.deepEqual(first, clean)
  assert.match(second.text, /\$g=u\+v\$/)
  assert.ok(second.blocks.length && second.blocks.every(b => b.from === 'vision'))
  assert.equal(second.needsVision, false)
  assert.equal(second.vision?.recognized, true)
  await c.json('PATCH', path + '/review/2', 200, { json: { revision: second.vision!.revision, text: '学生已核对 $u+v$', confirmed: true } })
  clearWarning()
  assert.equal((await upload()).visionPages, 0)
  assert.equal(pages()[1].text, '学生已核对 $u+v$')
  await c.json('GET', path + '/quote', 400)
})
