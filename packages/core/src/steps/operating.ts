import { createRng } from '../math/random.ts'
import { clean, fields, numbers, numeric, ratio, roundedMatch, sameList, scalarFields, singleValue } from './input.ts'
import { stepVariant } from './variant.ts'

const pageNames = { page_fifo: 'FIFO', page_lru: 'LRU', page_opt: 'OPT' } as const
const pageRules = {
  page_fifo: '换出最早装入的页，命中时保持装入顺序。',
  page_lru: '换出上次访问时间最早的页，命中也要更新访问时间。',
  page_opt: '向后看，换出下次使用最晚的页。不会再用的页优先换出，并列时选最前面的页框。',
}

function pageVariant(family: keyof typeof pageNames, seed: number) {
  const rng = createRng(`${family}:${seed}`), capacity = rng.int(3, 4)
  const pool = rng.shuffle([0, 1, 2, 3, 4, 5, 6, 7]).slice(0, capacity + 2)
  const refs = [...pool.slice(0, capacity), pool[0], pool[capacity], ...Array.from({ length: rng.int(6, 9) }, () => rng.pick(pool))]
  const frames: number[] = [], loaded: number[] = [], last: number[] = [], faults: number[] = [], trace: string[] = []
  for (const [i, page] of refs.entries()) {
    let slot = frames.indexOf(page)
    const hit = slot >= 0
    if (!hit) {
      faults.push(i + 1)
      slot = frames.length
      if (slot === capacity) {
        const priorities = frames.map((p, j) => {
          if (family === 'page_fifo') return -loaded[j]
          if (family === 'page_lru') return -last[j]
          const next = refs.indexOf(p, i + 1)
          return next < 0 ? Infinity : next
        })
        slot = priorities.indexOf(Math.max(...priorities))
      }
      frames[slot] = page
      loaded[slot] = i
    }
    last[slot] = i
    trace.push(`第 ${i + 1} 次访问 ${page}，${hit ? '命中' : '缺页'}，页框 [${frames.join(',')}]`)
  }
  const rate = ratio(faults.length, refs.length)
  return stepVariant(family, seed, { capacity, refs }, {
    stem: `用 ${pageNames[family]} 页面置换算法，${capacity} 个页框初始全空，引用串为 ${refs.join('、')}。${pageRules[family]}求缺页次数和缺页率，用分号隔开。缺页率可写分数、小数或百分数，小数可保留两位。也可在第三项写缺页发生在第几次访问，从 1 起数。`,
    rule: '缺页统计', solution: `缺页次数=${faults.length}；缺页率=${rate}`, context: faults.join(','),
    facts: [['发生缺页的访问序号', faults.join('、')], ['访问总次数', String(refs.length)]],
    steps: [pageRules[family], ...trace, `共缺页 ${faults.length} 次，除以访问总数 ${refs.length} 得 ${rate}。`],
  })
}
export const variantPageFifo = (seed: number) => pageVariant('page_fifo', seed)
export const variantPageLru = (seed: number) => pageVariant('page_lru', seed)
export const variantPageOpt = (seed: number) => pageVariant('page_opt', seed)

export function checkPage(standard: string, input: string, context: string): string | undefined {
  const names = ['缺页次数', '缺页率'], expected = fields(standard, names)!
  const got = fields(input, [...names, '缺页位置']) ?? scalarFields(input, names)
  if (!got) return '请用分号分开缺页次数和缺页率。'
  if (numeric(got[0].replace(/\s*次$/, '')) !== Number(expected[0])) return '请逐次检查空页框首次装入和后续换出。'
  const percent = got[1].endsWith('%'), rate = numeric(percent ? got[1].slice(0, -1) : got[1])
  if (!roundedMatch(rate, numeric(expected[1]) * (percent ? 100 : 1))) return '缺页率等于缺页次数除以访问总次数。'
  if (got[2] && !sameList(numbers(got[2])?.sort((a, b) => a - b), numbers(context)!)) return '检查每次缺页对应的访问序号。'
}

const scheduleNames = { schedule_fcfs: '先来先服务（FCFS）', schedule_sjf: '短作业优先（SJF）', schedule_priority: '优先级', schedule_rr: '时间片轮转（RR）' }
interface Job { id: string; arrival: number; service: number; priority: number }

function scheduleVariant(family: keyof typeof scheduleNames, seed: number) {
  const rng = createRng(`${family}:${seed}`), count = rng.int(4, 5), quantum = rng.int(1, 3)
  const jobs: Job[] = Array.from({ length: count }, (_, i) => ({
    id: `P${i + 1}`, arrival: i === 0 ? 0 : rng.int(0, 9), service: rng.int(1, 7), priority: rng.int(1, 4),
  }))
  const pending = jobs.map((_, i) => i).sort((a, b) => jobs[a].arrival - jobs[b].arrival || a - b)
  const left = jobs.map(j => j.service), ready: number[] = [], finish: number[] = [], runs: string[] = []
  let time = 0
  const enqueue = () => {
    while (pending.length && jobs[pending[0]].arrival <= time) ready.push(pending.shift()!)
  }
  while (pending.length || ready.length) {
    if (!ready.length) time = Math.max(time, jobs[pending[0]].arrival)
    enqueue()
    if (family === 'schedule_sjf' || family === 'schedule_priority') {
      const key = family === 'schedule_sjf' ? 'service' : 'priority'
      ready.sort((a, b) => jobs[a][key] - jobs[b][key] || jobs[a].arrival - jobs[b].arrival || a - b)
    }
    const i = ready.shift()!, start = time
    const slice = family === 'schedule_rr' ? Math.min(quantum, left[i]) : left[i]
    time += slice
    left[i] -= slice
    runs.push(`${start}–${time} ${jobs[i].id}`)
    enqueue()
    if (left[i]) ready.push(i)
    else finish[i] = time
  }
  const turns = jobs.map((j, i) => finish[i] - j.arrival)
  const total = turns.reduce((a, b) => a + b), denominator = jobs.reduce((d, j) => d * j.service, 1)
  const weighted = turns.reduce((sum, t, i) => sum + t * (denominator / jobs[i].service), 0)
  const avg = ratio(total, count), avgWeighted = ratio(weighted, denominator * count)
  const rr = family === 'schedule_rr', priority = family === 'schedule_priority'
  const policy = rr ? `时间片为 ${quantum}。片内及片尾的新到进程先入队，未完成的原进程再排队尾。`
    : '采用非抢占方式。' + (priority ? '优先数越小越先执行。' : '')
  return stepVariant(family, seed, { jobs, quantum: rr ? quantum : null }, {
    stem: `单核运行${scheduleNames[family]}进程调度。${policy}同等条件按到达时间、再按进程号。各进程的（到达时间，服务时间${priority ? '，优先数' : ''}）为 ${jobs.map(j => `${j.id}（${j.arrival}，${j.service}${priority ? '，' + j.priority : ''}）`).join('、')}。求平均周转时间和平均带权周转时间，用分号隔开，可写分数或保留两位小数。`,
    rule: '调度均值', solution: `平均周转时间=${avg}；平均带权周转时间=${avgWeighted}`,
    facts: [['执行时段', runs.join('；')], ['各进程完成时刻', jobs.map((j, i) => j.id + '=' + finish[i]).join('；')]],
    steps: [`按规则排出时间线，${runs.join('；')}。`,
      ...jobs.map((j, i) => `${j.id} 周转时间为 ${finish[i]}−${j.arrival}=${turns[i]}，除以服务时间 ${j.service} 得 ${ratio(turns[i], j.service)}。`),
      `把两列分别求和再除以 ${count}，得到 ${avg} 和 ${avgWeighted}。`],
  })
}
export const variantScheduleFcfs = (seed: number) => scheduleVariant('schedule_fcfs', seed)
export const variantScheduleSjf = (seed: number) => scheduleVariant('schedule_sjf', seed)
export const variantSchedulePriority = (seed: number) => scheduleVariant('schedule_priority', seed)
export const variantScheduleRr = (seed: number) => scheduleVariant('schedule_rr', seed)

export function checkSchedule(standard: string, input: string): string | undefined {
  const names = ['平均周转时间', '平均带权周转时间']
  const got = scalarFields(input, names), expected = fields(standard, names)!
  if (!got) return '请依次填两种平均时间。'
  const i = got.findIndex((s, i) => !roundedMatch(numeric(s), numeric(expected[i])))
  if (i >= 0) return `请检查${names[i]}。每个进程从自己的到达时刻起算。`
}

export function variantBankerSequence(seed: number) {
  const rng = createRng(`banker_sequence:${seed}`), n = rng.int(4, 5), dim = rng.int(2, 3)
  const vector = (fn: (k: number) => number) => Array.from({ length: dim }, (_, k) => fn(k))
  const available = vector(() => rng.int(1, 3)), work = [...available]
  const allocation = Array.from({ length: n }, () => vector(() => rng.int(1, 3)))
  const need: number[][] = [], maximum: number[][] = [], order = rng.shuffle(allocation.map((_, i) => i)), steps = []
  for (const [pos, i] of order.entries()) {
    need[i] = vector(k => rng.int(0, pos < 2 ? available[k] : work[k]))
    if (pos >= 2) {
      const k = rng.int(0, dim - 1)
      need[i][k] = rng.int(available[k] + 1, work[k])
    }
    maximum[i] = vector(k => allocation[i][k] + need[i][k])
    const before = [...work]
    for (let k = 0; k < dim; k++) work[k] += allocation[i][k]
    steps.push(`可用 (${before}) 足够满足 P${i + 1} 的剩余需求 (${need[i]})，完成后归还 (${allocation[i]})，可用变为 (${work})。`)
  }
  const text = allocation.map((a, i) => `P${i + 1} (${maximum[i]}) / (${a})`)
  const context = [available.join(','), ...allocation.map((a, i) => `P${i + 1}=${need[i]}/${a}`)].join('；')
  return stepVariant('banker_sequence', seed, { available, allocation, maximum }, {
    stem: `用银行家算法写一个安全序列。现有可用资源 (${available})，各进程的最大需求 / 已分配资源为 ${text.join('；')}。按能完成的顺序写全进程号。`,
    rule: '安全序列', solution: order.map(i => 'P' + (i + 1)).join('→'), context,
    facts: [['各进程剩余需求', need.map((v, i) => `P${i + 1} (${v})`).join('；')], ['初始可用资源', available.join('、')]],
    steps: ['每项最大需求减去已分配量，得到仍需申请的资源。', ...steps],
  })
}

export function checkBanker(_standard: string, input: string, context: string): string | undefined {
  const [initial, ...rows] = clean(context).split(';'), work = numbers(initial)!
  const s = singleValue(input, '安全序列').toUpperCase().replace(/P\s+(?=\d)/g, 'P')
    .replace(/^\((.*)\)$|^\[(.*)\]$/s, (_, a, b) => a ?? b).replace(/->|→|[>,;、\s]+/g, ' ')
  const tokens = s.match(/P?\d+/g) ?? []
  if (s.replace(/P?\d+|\s/g, '') || tokens.length !== rows.length) return '请按完成顺序写全进程号。'
  const used = new Set<number>()
  for (const token of tokens) {
    const i = Number(token.replace('P', '')) - 1
    if (!rows[i] || used.has(i)) return '每个进程要出现一次。'
    const [need, held] = rows[i].split('=')[1].split('/').map(v => numbers(v)!)
    if (need.some((n, k) => n > work[k])) return `轮到 P${i + 1} 时，可用资源还不够。`
    used.add(i)
    held.forEach((n, k) => { work[k] += n })
  }
}
