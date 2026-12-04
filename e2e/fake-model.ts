// Chat Completions 在线上只传消息。以正式系统提示词认出步骤，再按本版样例应答。
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { tutor } from '@exam/core'
import { EXTRACT_SYSTEM, MERGE_SYSTEM, PROMPT_VERSIONS } from '../packages/core/src/extract/prompts.ts'
import { SELF_TEST_SYSTEM } from '../packages/core/src/sheets/selftest.ts'
import { ONE_PAGE_SYSTEM } from '../packages/core/src/sheets/onepage.ts'
import { fakeExtract, fakeMerge } from '../server/src/test-helpers.ts'

type Message = { role: string; content: string }
type Step = keyof typeof PROMPT_VERSIONS

const lessonText = '先看下标确定位置，再划去对应的行和列。留下的行列式还要乘上这个位置的符号。'
export const tutorText = '先看下标。它让你划去哪一行、哪一列？'
export const summary = '求代数余子式时，先去掉对应的行和列，再按位置确定符号。'
const sheetQuestion = '求代数余子式时，怎样确定符号？'

function lessonReply(messages: Message[]) {
  const direction = messages.at(-1)!.content
  const reviewed = messages.map(m => m.content).join('\n').match(/## s1 的审定稿\n<资料>\n结论与定义：([^\n]+)/)?.[1]
  if (reviewed) {
    const quiz = reviewed.includes('样本空间')
      ? { stem: '各掷一枚硬币三次，依次记下正反面。不同的记录共有多少种？只填一个数。', answers: ['8'], calculation: '2*2*2' }
      : { stem: '虎门销烟发生在今天的哪个省？只填省名。', answers: ['广东', '广东省'] }
    return reviewed + '\n@@META ' + JSON.stringify(direction.includes('在 META 的 quiz 中只出一道') ? { quiz } : {})
  }
  const history = messages.slice(1, -1).map(m => m.content).join('\n')
  if (!direction.includes('在 META 的 quiz 中只出一道')) return lessonText + '\n@@META {}'
  // 每次补练换一组条件。用实际课堂历史选题，同一请求重发仍取原题。
  const value = [23, 31, 43, 53, 67].find(n => !history.includes(`17&41\\\\${n}&37`))
  assert.ok(value, '独立检查题已用完，课堂仍未过关')
  const stem = `设 $D=\\begin{vmatrix}17&41\\\\${value}&37\\end{vmatrix}$，求元素 $a_{12}$ 的代数余子式 $A_{12}$。只填一个数。`
  return lessonText + '\n@@META ' + JSON.stringify({ quiz: { stem, answers: [String(-value)], calculation: `0-${value}` } })
}

const replies: { step: Step; version: string; system: string; answer: (messages: Message[]) => unknown }[] = [
  { step: 'extract_paper', version: 'extract-paper-v2', system: EXTRACT_SYSTEM, answer: m => fakeExtract(m[1].content) },
  { step: 'merge_points', version: 'merge-points-v4', system: MERGE_SYSTEM, answer: m => fakeMerge(m[1].content) },
  { step: 'syllabus', version: 'syllabus-v3', system: tutor.SYLLABUS_SYSTEM, answer: () => ({ chapters: [{ title: '行列式', lessons: [
    { ref: 'L1', title: '代数余子式', kind: 'exam', points: ['P1'], prereqs: [], goal: '能计算代数余子式', keywords: ['代数余子式'] },
  ] }] }) },
  { step: 'lesson_plan', version: 'lesson-plan-v2', system: tutor.PLAN_SYSTEM, answer: () => ({ segments: [
    { title: '定位行和列', goal: '会按下标划去行和列', kind: 'concept', keywords: ['下标'], points: ['P1'] },
    { title: '按行展开', goal: '会计算代数余子式的组合', kind: 'steps', keywords: ['代数余子式'], points: ['P1'] },
    { title: '检查符号', goal: '记住奇偶位置的符号', kind: 'memorize', keywords: ['符号'], points: ['P1'] },
  ] }) },
  { step: 'lesson_turn', version: 'lesson-turn-v13', system: tutor.LESSON_SYSTEM, answer: lessonReply },
  { step: 'lesson_finish', version: 'lesson-finish-v5', system: tutor.FINISH_SYSTEM, answer: messages => ({
    summary: [{ seg: 's1', text: summary }], performance: messages.at(-1)!.content.includes('- 对：学生答')
      ? '能独立算出检查题的结果。' : '这次检查还没有答对。', facts: [], questions: [], answered: [],
  }) },
  { step: 'tutor_turn', version: 'tutor-turn-v5', system: tutor.TUTOR_SYSTEM, answer: () => tutorText + '\n@@META {}' },
  { step: 'self_test', version: 'self-test-v1', system: SELF_TEST_SYSTEM, answer: () => ({
    groups: [{ p: 'P1', q: sheetQuestion, a: '行列下标之和为偶数时取正。\n为奇数时取负。' }],
  }) },
  { step: 'one_page', version: 'one-page-v2', system: ONE_PAGE_SYSTEM, answer: () => ({
    items: [{ p: 'P1', k: 'method', t: '求代数余子式时，先划去元素所在的行和列，再按行列下标之和确定符号。', imp: 3 }],
  }) },
]

export async function startModel() {
  const calls: string[] = []
  const errors: string[] = []
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/v1/models') {
        assert.ok(req.headers.authorization === 'Bearer inklamp-local-example', '列型号缺少本轮测试凭据')
        calls.push('获取模型列表')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'inklamp-classroom' }, { id: 'inklamp-vision' }] }))
        return
      }
      assert.ok(req.method === 'POST' && req.url === '/v1/chat/completions', '连接地址或请求方法有变')
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { messages, stream, model } = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(model, 'inklamp-classroom', '请求发给了其他型号')
      const sys = messages[0]?.content
      let value
      if (sys === '请简短回答。') {
        calls.push('连接测试')
        value = '可以。'
      } else {
        const fixture = replies.find(r => typeof sys === 'string' && sys.startsWith(r.system))
        if (!fixture) throw new Error('未登记的系统提示词，' + String(sys).slice(0, 36))
        assert.equal(PROMPT_VERSIONS[fixture.step], fixture.version, `请核对 ${fixture.step} 新版本的课堂样例`)
        calls.push(fixture.step)
        value = fixture.answer(messages)
      }
      const content = typeof value === 'string' ? value : JSON.stringify(value)
      const usage = { prompt_tokens: 1, completion_tokens: 1 }
      if (stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const delta of [content.slice(0, 5), content.slice(5)]) {
          res.write('data: ' + JSON.stringify({ model, choices: [{ index: 0, delta: { content: delta }, finish_reason: null }] }) + '\n\n')
        }
        res.end('data: ' + JSON.stringify({ model, usage, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ model, usage, choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }))
      }
    } catch (error) {
      const message = (error as Error).message
      errors.push(message)
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message } }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, errors, close: async () => {
    const stopped = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await stopped
  } }
}
