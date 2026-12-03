import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyAnswer } from '../math/verify.ts'
import * as m from './index.ts'
import { property } from './test-support.ts'

for (const make of [m.variantSortBubble, m.variantSortSelection, m.variantSortInsertion, m.variantSortQuickPartition, m.variantSortShell]) {
  property(make, ({ family, initial, gap, pass }) => {
    const asc = (a: number, b: number) => a - b
    let a = [...initial]
    if (family === 'sort_bubble') {
      for (let i = 0; i < pass; i++) {
        let carry = a[0]
        a = [...a.slice(1).map(x => { const y = Math.min(carry, x); carry = Math.max(carry, x); return y }), carry]
      }
    } else if (family === 'sort_selection') {
      for (let i = 0; i < pass; i++) {
        const min = a.slice(i).sort(asc)[0], j = a.indexOf(min)
        a[j] = a[i]
        a[i] = min
      }
    } else if (family === 'sort_insertion') {
      a = [...a.slice(0, pass + 1).sort(asc), ...a.slice(pass + 1)]
    } else if (family === 'sort_shell') {
      for (let i = 0; i < gap; i++) {
        const group = initial.filter((_, j) => j % gap === i).sort(asc)
        group.forEach((v, j) => { a[i + gap * j] = v })
      }
    } else {
      const pivot = initial.at(-1)!, small = initial.filter(x => x < pivot)
      // 按原串中小数的扫描顺序恢复交换位置，最后枢轴与分界处交换。
      for (const [i, x] of [...small, pivot].entries()) {
        const j = a.indexOf(x)
        a[j] = a[i]
        a[i] = x
      }
      assert.deepEqual(a.slice(0, small.length), small)
    }
    const wrong = [a[1], a[0], ...a.slice(2)].join(',')
    const sorted = [...a].sort(asc).join(',')
    return { right: '[' + a.join('， ') + ']', wrong: sorted === a.join(',') ? wrong : [sorted, wrong] }
  })
}
property(m.variantBinarySearch, ({ values, key }) => {
  function count(values: number[]): number {
    if (!values.length) return 0
    const i = (values.length - 1) >> 1
    return values[i] === key ? 1 : 1 + count(key < values[i] ? values.slice(0, i) : values.slice(i + 1))
  }
  const n = count(values)
  return { right: '比较次数 = ' + n + ' 次', wrong: String(n + 1) }
})
property(m.variantHashLinearProbe, ({ size, keys, successful }) => {
  const table: (number | null)[] = Array(size).fill(null)
  const scan = (k: number) => Array.from({ length: size }, (_, i) => (k + i) % size)
  for (const k of keys) table[scan(k).find(i => table[i] === null)!] = k
  const pairs = keys.map(k => k + ' = ' + table.indexOf(k)).reverse()
  const lengths = successful ? keys.map(k => 1 + scan(k).findIndex(i => table[i] === k))
    : table.map((_, start) => 1 + scan(start).findIndex(i => table[i] === null))
  const average = lengths.reduce((a, b) => a + b) + '/' + lengths.length
  return { right: ['平均查找长度=' + average, ...pairs].join('；'),
    wrong: [`${keys.map(k => k % size)};${average}`, `${keys.map(k => table.indexOf(k))};1`] }
})

property(m.variantTreeTraversal, ({ inorder, other, given }) => {
  function recover(infix: string, seq: string): string {
    if (!seq.length) return ''
    const pre = given === '前序', root = pre ? seq[0] : seq.at(-1)!, i = infix.indexOf(root)
    const children = pre ? seq.slice(1) : seq.slice(0, -1)
    const l = recover(infix.slice(0, i), children.slice(0, i)), r = recover(infix.slice(i + 1), children.slice(i))
    return pre ? l + r + root : root + l + r
  }
  return { right: [...recover(inorder, other)].join(' → '), wrong: other }
})

type Edge = ReturnType<typeof m.variantDijkstraTrace>['params']['edges'][number]
const vertices = [...'ABCDE']
function paths(edges: Edge[], target: string, allowed: Set<string>) {
  const results: { route: string; total: number }[] = []
  function visit(route: string, total: number) {
    const u = route.at(-1)!
    if (u === target) { results.push({ route, total }); return }
    if (!allowed.has(u)) return
    for (const e of edges) {
      const next = e.u === u ? e.v : e.v === u ? e.u : ''
      if (next && !route.includes(next)) visit(route + next, total + e.w)
    }
  }
  visit('A', 0)
  return results.sort((a, b) => a.total - b.total || b.route.localeCompare(a.route))
}
property(m.variantDijkstraTrace, ({ edges }) => {
  const done = new Set<string>(), rows: string[] = []
  for (let step = 0; step < vertices.length; step++) {
    const best = (v: string) => paths(edges, v, done)[0]?.total ?? Infinity
    const u = vertices.filter(v => !done.has(v)).sort((a, b) => best(a) - best(b))[0]
    done.add(u)
    rows.push(u + ' = ' + vertices.map(v => best(v) === Infinity ? 'inf' : best(v)).join(' '))
  }
  const route = paths(edges, 'E', done)[0].route
  const path = '路径=' + [...route].join(' -> '), right = [...rows, path].join('\n')
  return { right, wrong: [right.replace(/A = 0/, 'A = 1'), ['路径=AEA', ...rows].join(';'), [path, ...rows.toReversed()].join(';'), rows.at(-1)!] }
})

function allTrees(edges: Edge[]) {
  const answers: { names: string[]; sum: number; connected: boolean }[] = []
  for (let mask = 0; mask < 2 ** edges.length; mask++) {
    const set = edges.filter((_, i) => (mask & (1 << i)) !== 0)
    if (set.length !== 4) continue
    const seen = new Set('A')
    for (let i = 0; i < 4; i++) for (const e of set) if (seen.has(e.u) || seen.has(e.v)) seen.add(e.u).add(e.v)
    answers.push({ names: set.map(e => e.v + '-' + e.u), sum: set.reduce((s, e) => s + e.w, 0), connected: seen.size === 5 })
  }
  return answers
}
for (const make of [m.variantMstPrim, m.variantMstKruskal]) {
  property(make, ({ edges }) => {
    const trees = allTrees(edges), best = Math.min(...trees.filter(t => t.connected).map(t => t.sum))
    const choices = trees.filter(t => t.connected && t.sum === best)
    return { right: [String(best), ...choices.map(t => `边={${t.names.toReversed().map(e => '(' + e.replace('-', ',') + ')').join('，')}}；权值=${best}`)],
      wrong: [String(best + 1), `权值=${best}；边=AB,BA,CD,DE`] }
  })
}
test('最小生成树同时检查连通、总权重和重复边', () => {
  const v = m.variantMstKruskal(0), trees = allTrees(v.params.edges)
  const best = Math.min(...trees.filter(t => t.connected).map(t => t.sum))
  for (const t of trees) assert.equal(verifyAnswer(v.answer, `${best}；${t.names}`).ok, t.connected && t.sum === best)
})
