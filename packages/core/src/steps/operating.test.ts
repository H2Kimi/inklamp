import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyAnswer } from '../math/verify.ts'
import * as m from './index.ts'
import { property } from './test-support.ts'

for (const make of [m.variantPageFifo, m.variantPageLru, m.variantPageOpt]) {
  property(make, ({ family, capacity, refs }) => {
    const queue: number[] = [], faults: number[] = []
    for (const [i, page] of refs.entries()) {
      const old = queue.indexOf(page)
      if (old >= 0) {
        if (family === 'page_lru') queue.push(...queue.splice(old, 1))
        continue
      }
      faults.push(i + 1)
      if (queue.length === capacity) {
        if (family === 'page_opt') {
          const future = [...new Set(refs.slice(i + 1))]
          const keep = queue.filter(p => future.includes(p)).sort((a, b) => future.indexOf(a) - future.indexOf(b))
          const victim = queue.find(p => !keep.includes(p)) ?? keep.at(-1)!
          queue.splice(queue.indexOf(victim), 1)
        } else queue.shift()
      }
      queue.push(page)
    }
    const q = `缺页率=${(100 * faults.length / refs.length).toFixed(2)}%`
    const count = `缺页次数=${faults.length}`
    return { right: `${q}；缺页位置=${[...faults].reverse().join(',')}；${count}`,
      wrong: [`${count}；缺页率=100%`, `${q}；缺页次数=${faults.length - capacity}`, `${q}；${count}；缺页位置=2`] }
  })
}

for (const make of [m.variantScheduleFcfs, m.variantScheduleSjf, m.variantSchedulePriority, m.variantScheduleRr]) {
  property(make, ({ family, jobs, quantum }) => {
    const remaining = jobs.map(j => j.service), ready: number[] = [], done: number[] = []
    let active: number | undefined, slice = 0
    // 按单个时钟周期推进，同时到达的进程按原编号入队。
    for (let t = 0; remaining.some(Boolean); t++) {
      jobs.forEach((j, i) => { if (j.arrival === t) ready.push(i) })
      if (active !== undefined && quantum && slice === quantum) { ready.push(active); active = undefined }
      if (active === undefined) {
        const score = (i: number) => family === 'schedule_priority' ? jobs[i].priority : family === 'schedule_sjf' ? jobs[i].service : 0
        ready.sort((a, b) => score(a) - score(b))
        active = ready.shift()
        slice = 0
      }
      if (active === undefined) continue
      slice++
      if (--remaining[active] === 0) { done[active] = t + 1; active = undefined }
    }
    const mean = (col: number[]) => col.reduce((s, n) => s + n) / jobs.length
    const t = done.map((d, i) => d - jobs[i].arrival), avg = mean(t), weighted = mean(t.map((v, i) => v / jobs[i].service))
    // 对较短小数也保留两位，避免中间的浮点近似改变题面指定的四舍五入。
    const decimal = (n: number) => (Math.round((n + 1e-12) * 100) / 100).toFixed(2)
    return { right: `平均带权周转时间 = ${decimal(weighted)}；平均周转时间 = ${decimal(avg)}`,
      wrong: [`${avg - mean(jobs.map(j => j.service))};${weighted}`, `${avg};${weighted + 1}`] }
  })
}

property(m.variantBankerSequence, ({ available, maximum, allocation, answerContent }) => {
  const work = [...available], order: number[] = []
  const eligible = (i: number) => maximum[i].every((m, k) => m <= work[k] + allocation[i][k])
  const ids = maximum.map((_, i) => i)
  const blocked = ids.find(i => !eligible(i))!
  const first = Number(answerContent.match(/P(\d+)/)![1]) - 1
  while (order.length < ids.length) {
    const choices = ids.filter(i => eligible(i) && !order.includes(i))
    const i = order.length ? choices.at(-1)! : choices.find(i => i !== first)!
    assert.ok(i !== undefined)
    allocation[i].forEach((v, k) => { work[k] += v })
    order.push(i)
  }
  const list = (indexes: number[]) => indexes.map(i => 'p' + (i + 1)).join(' -> ')
  return { right: list(order), wrong: [list([blocked, ...ids.filter(i => i !== blocked)]), list(order.map(() => first))] }
})

test('银行家算法逐个检查全部排列，合法序列可以有多个', () => {
  const v = m.variantBankerSequence(42), { available, maximum, allocation } = v.params
  let safe = 0, unsafe = 0
  function permute(order: number[], rest: number[], work: number[], possible: boolean) {
    if (!rest.length) {
      assert.equal(verifyAnswer(v.answer, order.map(i => 'P' + (i + 1)).join('、')).ok, possible)
      if (possible) safe++
      else unsafe++
    }
    for (const i of rest) permute([...order, i], rest.filter(j => j !== i), work.map((w, k) => w + allocation[i][k]),
      possible && maximum[i].every((m, k) => m - allocation[i][k] <= work[k]))
  }
  permute([], maximum.map((_, i) => i), available, true)
  assert.ok(safe > 1 && unsafe > 0)
})

test('缺页率可写正确舍入的分数、小数或百分数，额外写错的小数位要指出', () => {
  const v = m.variantPageFifo(7)
  for (const s of ['7 7/15', '7，0.47', '7；46.67%', '7；46.667%', '7；0.466667']) {
    assert.ok(verifyAnswer(v.answer, s).ok, s)
  }
  for (const s of ['7；46.669%', '7；0.468', '7；0.46', '7；47', '7；0.47%']) {
    assert.equal(verifyAnswer(v.answer, s).ok, false, s)
  }
})
