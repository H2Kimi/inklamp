import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MetaSplitter, parseMeta, splitMeta } from './meta.ts'

const META = '@@META {"refs":["m1","m9"],"cites":["S1"],"judge":"wrong","advance":true,"end":false,"check":true,"options":["先交换两行","按第一列展开","这一个太长了超过了二十个字的选项会被截断掉"],"openQuestion":"为什么行列式可以按任意一行展开","remember":{"kind":"misconception","text":"按行展开时把符号弄反"}}'

/** 把整段文字按给定的切点切成块，喂给切分器 */
function feed(full: string, cuts: number[]) {
  const out: string[] = []
  const sp = new MetaSplitter((t) => out.push(t))
  let prev = 0
  for (const c of [...cuts, full.length]) {
    sp.push(full.slice(prev, c))
    prev = c
  }
  const res = sp.end()
  return { streamed: out.join(''), res }
}

test('META 切分：标记在任意位置被切开，前端都收不到 META', () => {
  const body = '把第 3 行换成 $(4,-1,2,0)$。\n\n现在算一下：结果是多少？'
  const full = `${body}\n${META}`
  // 每个切点都试一遍（包括切在 @@META 中间）
  for (let c = 0; c <= full.length; c++) {
    const { streamed, res } = feed(full, [c])
    assert.ok(!streamed.includes('@@'), `切点 ${c}：转发了标记 ${JSON.stringify(streamed.slice(-10))}`)
    assert.equal(res.text, body, `切点 ${c}`)
    assert.equal(res.metaRaw, META)
  }
  // 两个切点：@@ | ME | TA
  const i = full.indexOf('@@META')
  const { streamed, res } = feed(full, [i + 1, i + 3, i + 5])
  assert.equal(streamed.trimEnd(), body)
  assert.equal(res.metaRaw, META)
})

test('META 切分：只认行首；正文里提到 @@ 的不算；没有 META 时整段都是正文', () => {
  const t1 = '邮箱写成 a@@b，或者 x @@META 这种行中的不算。\n第二行'
  const r1 = feed(t1, [5, 12])
  assert.equal(r1.streamed, t1)
  assert.equal(r1.res.text, t1.trimEnd())
  assert.equal(r1.res.metaRaw, null)
  // 文本开头就是 META
  const r2 = feed(`${META}`, [3])
  assert.equal(r2.streamed, '')
  assert.equal(r2.res.text, '')
  assert.equal(r2.res.metaRaw, META)
  // 行尾的「@」等下一块再决定，最后照样交出
  const r3 = feed('结果\n@', [])
  assert.equal(r3.streamed, '结果\n@')
})

test('splitMeta 容错：META 包在代码块里、忘了换行', () => {
  const a = splitMeta(`讲解正文\n\`\`\`\n${META}\n\`\`\``)
  assert.equal(a.text, '讲解正文')
  assert.ok(a.metaRaw!.startsWith('@@META'))
  const b = splitMeta(`讲解正文。${META}`)
  assert.equal(b.text, '讲解正文。')
  assert.ok(b.metaRaw!.startsWith('@@META'))
  // 成对的代码块不动
  const c = splitMeta('```\ncode\n```\n@@META {}')
  assert.equal(c.text, '```\ncode\n```')
})

test('parseMeta：字段规整，refs/cites 只留真实编号，选项截断', () => {
  const r = parseMeta(META, { refs: ['m1', 'm2'], cites: ['S1'] })
  assert.equal(r.ok, true)
  assert.deepEqual(r.meta.refs, ['m1'], 'm9 不存在')
  assert.deepEqual(r.meta.cites, ['S1'])
  assert.equal(r.meta.judge, 'wrong')
  assert.equal(r.meta.advance, true)
  assert.equal(r.meta.check, true)
  assert.equal(r.meta.end, false)
  assert.equal(r.meta.options.length, 3)
  assert.ok(r.meta.options[2].length <= 20)
  assert.equal(r.meta.openQuestion, '为什么行列式可以按任意一行展开')
  assert.deepEqual(r.meta.remember, { kind: 'misconception', text: '按行展开时把符号弄反' })
})

test('parseMeta 容错：缺失、坏 JSON、类型不对都当空，不抛错', () => {
  for (const raw of [null, '', '@@META', '@@META {坏的', '@@META [1,2]', '@@META "x"']) {
    const r = parseMeta(raw)
    assert.equal(r.ok, false, String(raw))
    assert.deepEqual(r.meta.refs, [])
    assert.equal(r.meta.judge, null)
    assert.equal(r.meta.remember, null)
  }
  const r = parseMeta('@@META: {"refs":"M2","judge":"maybe","advance":"true","options":"x","remember":{"kind":"weird","text":"  记一下  "},"openQuestion":""} 多余的字', {
    refs: ['m2'],
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.meta.refs, ['m2'], '单个字符串、大写都认')
  assert.equal(r.meta.judge, null)
  assert.equal(r.meta.advance, true)
  assert.deepEqual(r.meta.options, [])
  assert.deepEqual(r.meta.remember, { kind: 'note', text: '记一下' })
  assert.equal(r.meta.openQuestion, null)
  // 多行 JSON 也行
  assert.equal(parseMeta('@@META {\n"end": true\n}').meta.end, true)
})
