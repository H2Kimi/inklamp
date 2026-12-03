import assert from 'node:assert/strict'
import { math } from '@exam/core'
import { pastStem } from './materials.ts'
import type { Student } from './host.ts'
import type { Tab } from './browser.ts'
import { summary } from './fake-model.ts'

export type Step = <T>(name: string, run: () => Promise<T>) => Promise<T>

export async function attend(step: Step, student: Student, tab: Tab | undefined, course: string, lesson: string) {
  const page = `#/c/${course}/lesson?l=${lesson}`
  const opened = await step('开课、听讲解、看到第一道检查题', async () => {
    const startPath = `/api/courses/${course}/lessons/${lesson}/sessions`
    await tab?.visible('先不用会，学完这节课就做它')
    const view = tab ? await tab.submit(startPath, () => tab.button('开始上课').click())
      : await student.json(startPath, 'POST', {})
    assert.equal(view.session.status, 'open')
    assert.equal(view.anchor?.stem, pastStem)
    assert.equal(view.plan.segments.length, 3)
    const path = '/api/lessons/sessions/' + view.session.id
    let first
    if (tab) {
      await tab.visible(/先看下标确定位置/)
      await tab.page.locator('[data-current-check]').getByRole('button', { name: '提交' }).waitFor()
      const saved = await student.json(path)
      first = { session: saved.session, turn: saved.turns.at(-1) }
    } else first = await student.stream(path + '/turns', { action: 'start' })
    assert.equal(first.session.gate.phase, 'waiting', '讲完应有题目可答')
    assert.match(first.turn.text, /划去对应的行和列/)
    assert.match(first.session.gate.stem, /代数余子式/)
    await tab?.visit(page, /先看下标确定位置/)
    return { path, first }
  })
  const turns = opened.path + '/turns'
  let gate = opened.first.session.gate
  let last = opened.first.turn.seq
  const turn = async (body: object, click: (ui: Tab) => Promise<void>) => {
    if (!tab) return student.stream(turns, body)
    await tab.stream(turns, () => click(tab))
    const saved = await student.json(opened.path)
    const teacher = saved.turns.at(-1)
    const reply = saved.turns.at(-2)
    assert.ok(teacher?.role === 'tutor' && reply?.role === 'student' && reply.seq > last, '提交后没有新的学生作答和老师回复')
    last = teacher.seq
    return { session: saved.session, turn: teacher, student: reply }
  }
  const answer = async (text: string) => {
    return turn({ action: 'answer', text, checkId: gate.checkId }, async ui => {
      const question = ui.page.locator('[data-current-check]')
      await question.getByRole('textbox').fill(text)
      await question.getByRole('button', { name: '提交', exact: true }).click()
    })
  }
  await step('检查题答错，留在原题，拆成两个小步', async () => {
    const wrong = await answer('999')
    assert.equal(wrong.student.check.correct, false, '学生填错的数被判对了')
    assert.equal(wrong.session.gate.phase, 'remedy')
    assert.equal(wrong.session.gate.checkId, gate.checkId)
    await tab?.visit(page, '不对')
    const split = await turn({ action: 'rephrase', checkId: gate.checkId }, ui => ui.button('没听懂，换个讲法').click())
    gate = split.session.gate
    assert.deepEqual(gate.step, { index: 1, total: 2 }, '点换个讲法应只显示第一个小步')
    assert.match(gate.stem, /划去第几行/)
    await tab?.visit(page, /划去第几行、第几列/)
  })
  await step('答对两个小步，再独立答对新题，进入下一段', async () => {
    // 公开题面指定第一行第二列，二阶时对应的代数余子式是左下角元素的相反数。
    const solve = (stem: string) => {
      const m = /41\\\\(\d+)&37/.exec(stem)
      assert.ok(m, '学生看不到二阶行列式的完整条件')
      return '-' + m[1]
    }
    const first = await answer('1,2')
    assert.equal(first.student.check.correct, true, '小步答案「1,2」被判错，学生卡在第一步')
    gate = first.session.gate
    assert.equal(gate.step.index, 2)
    await tab?.visible('单步题 2 / 2')
    const second = await answer(solve(opened.first.session.gate.stem))
    assert.equal(second.student.check.correct, true, '余子式答对后仍停在小步')
    gate = second.session.gate
    const seen = new Set([opened.first.session.gate.stem])
    for (let i = 0; i < 2; i++) {
      assert.ok(!seen.has(gate.stem), '补练应当给一道不同的新题')
      seen.add(gate.stem)
      const reply = await answer(solve(gate.stem))
      assert.equal(reply.student.check.correct, true, '独立答对的检查题被判错')
      gate = reply.session.gate
    }
    assert.equal(gate.phase, 'passed', '独立连对两道后仍不能进入下一段')
    await tab?.visit(page, /这段已过关/)
    const next = await turn({ action: 'next' }, ui => ui.button('下一段').click())
    assert.equal(next.session.segment, 1, '点下一段后还在第一段')
    assert.equal(next.session.progress.answered, 1)
    assert.match(next.turn.checkCard.stem, /代数余子式/)
    await tab?.visit(page, /自己试试下面这道题|检查题/)
  })
  await step('学完回到开场的原卷题，提交后由程序判分', async () => {
    const next = await turn({ action: 'skip' }, ui => ui.button('先往下（记成没掌握）').click())
    assert.equal(next.session.segment, 2)
    const final = next.session.gate.phase === 'teaching'
      ? await turn({ action: 'next' }, ui => ui.button('我会了').click()) : next
    const card = final.turn.checkCard
    assert.equal(card.anchor, 'original')
    assert.equal(card.stem, pastStem)
    if (tab) assert.ok(await tab.page.locator('[data-current-check] .katex').count(), '原卷公式没有排版')
    const spec = math.stemSteps(pastStem)?.answer
    assert.ok(spec?.type === 'scalar')
    gate = final.session.gate
    const graded = await answer(spec.value)
    assert.equal(graded.student.check.correct, true)
    assert.equal(graded.student.check.source, 'program')
    assert.equal(graded.session.end, true)
    await tab?.visible(/程序判/)
  })
  await step('下课后看到小结，课堂记忆写回', async () => {
    let end
    if (tab) {
      end = await tab.submit(opened.path + '/finish', () => tab.button('下课').click())
      await tab.visible(summary)
    } else end = await student.json(opened.path + '/finish', 'POST', {})
    assert.equal(end.session.status, 'finished')
    assert.equal(end.written.anchorSolved, true)
    await tab?.visible('开场那道题，你做出来了')
    assert.deepEqual(end.written.log?.summary, [summary], '下课小结没有写入已过关的段')
    const memory = await student.json(`/api/courses/${course}/memory`)
    assert.deepEqual(memory.lessonLogs.find((l: any) => l.sessionId === end.session.id)?.summary, [summary], '下课后找不到这节课的记忆')
  })
  return { path: opened.path, sessionId: opened.first.session.id }
}
