import { createRng, type Rng } from '../math/random.ts'
import { clean, fields, numeric, sameList, singleValue } from './input.ts'
import { stepVariant } from './variant.ts'

interface Edge { u: string; v: string; w: number }
const vertices = [...'ABCDE']
const edgeName = (e: Edge) => e.u + e.v
const edgeText = (e: Edge) => `${edgeName(e)}=${e.w}`

function makeGraph(rng: Rng): Edge[] {
  if (rng.chance(0.35)) {
    const x = rng.int(1, 5), y = rng.int(1, 5), z = x + y + rng.int(1, 4)
    return rng.shuffle(['AB', 'AC', 'BE', 'CE', 'BD', 'CD'].map((key, i) => ({ u: key[0], v: key[1], w: [x, x, y, y, z, z][i] })))
  }
  const names = new Set<string>()
  for (let i = 1; i < vertices.length; i++) names.add(rng.pick(vertices.slice(0, i)) + vertices[i])
  const extra = vertices.flatMap((u, i) => vertices.slice(i + 1).map(v => u + v)).filter(k => !names.has(k))
  for (const k of rng.shuffle(extra).slice(0, rng.int(2, 4))) names.add(k)
  return rng.shuffle([...names].map(k => ({ u: k[0], v: k[1], w: rng.int(1, 9) })))
}

function readEdges(context: string): Edge[] {
  return context.split(',').map(s => ({ u: s[0], v: s[1], w: Number(s.slice(3)) }))
}

function weight(edges: Edge[], a: string, b: string): number {
  return edges.find(e => (e.u === a && e.v === b) || (e.u === b && e.v === a))?.w ?? Infinity
}

const rowText = (d: number[]) => d.map(n => Number.isFinite(n) ? String(n) : '∞').join(',')

export function variantDijkstraTrace(seed: number) {
  const rng = createRng(`dijkstra_trace:${seed}`), edges = makeGraph(rng)
  const source = 'A', target = 'E', dist = [0, Infinity, Infinity, Infinity, Infinity]
  const done = new Set<string>(), previous = new Map<string, string>()
  const rows: string[] = [], facts: [string, string][] = [], steps: string[] = []
  while (done.size < vertices.length) {
    const u = vertices.filter(v => !done.has(v)).sort((a, b) => dist[vertices.indexOf(a)] - dist[vertices.indexOf(b)])[0]
    const du = dist[vertices.indexOf(u)]
    done.add(u)
    const updates = []
    for (const [j, v] of vertices.entries()) {
      const w = weight(edges, u, v)
      if (!done.has(v) && du + w < dist[j]) {
        dist[j] = du + w
        previous.set(v, u)
        updates.push(`到 ${v} 改为 ${du}+${w}=${dist[j]}`)
      }
    }
    const row = rowText(dist)
    rows.push(u + '=' + row)
    facts.push([`确定 ${u} 后的距离`, row])
    steps.push(`选择 ${u}（当前距离 ${du}），${updates.join('，') || '各点距离保持原值'}。本行 ${row}。`)
  }
  const path = [target]
  while (path[0] !== source) path.unshift(previous.get(path[0])!)
  return stepVariant('dijkstra_trace', seed, { edges, source, target }, {
    stem: `用 Dijkstra 算法手推无向图，边权为 ${edges.map(edgeText).join('，')}。从 A 出发，未确定的点距离并列时按字母序选点。先写到 E 的一条最短路径，再写每次选点并更新邻点后的距离表（包括选 A 的第一行）。每行按 A、B、C、D、E 写五个距离，未知写 ∞，行间用分号或换行。`,
    rule: '最短路径表', solution: ['路径=' + path.join('→'), ...rows].join('；'), context: edges.map(edgeText).join(','),
    facts, steps: [...steps, `从 E 沿前驱逆推，再倒过来读，得到 ${path.join('→')}，总长 ${dist.at(-1)}。`],
  })
}

function distances(s: string): number[] {
  return s.replace(/^\[([^\]]+)\]$|^\(([^)]+)\)$/, (_, a, b) => a ?? b).trim().split(/[\s,、]+/)
    .map(v => /^(?:∞|inf(?:inity)?|无穷(?:大)?)$/i.test(v) ? Infinity : numeric(v))
}

export function checkDijkstra(standard: string, input: string, context: string): string | undefined {
  const parts = clean(standard).split(';'), names = parts.map(s => s.split('=')[0])
  const want = fields(standard, names)!, rows = clean(input).split(/[;\n]+/).map(s => s.trim()).filter(Boolean)
  if (rows.length !== names.length) return '写一条到 E 的路径，再为每次选点填一行距离。'
  const pathIndex = rows.findIndex(row => /^路径\s*[=:]/.test(row))
  const route = singleValue(rows.splice(Math.max(0, pathIndex), 1)[0], '路径')
  for (let i = 1; i < names.length; i++) {
    const row = singleValue(rows[i - 1], names[i])
    if (!row) return `第 ${i} 轮应选 ${names[i]}，请检查选点顺序。`
    if (!sameList(distances(row), distances(want[i]))) return `确定 ${names[i]} 后的距离表有误，请检查经过该点的路线。`
  }
  const path = [...route.toUpperCase().replace(/^\((.*)\)$|^\[(.*)\]$/, (_, a, b) => a ?? b).replace(/->|[\s,、→>-]/g, '')]
  const edges = readEdges(context)
  if (path[0] !== 'A' || path.at(-1) !== 'E' || new Set(path).size !== path.length) return '路径应从 A 到 E，每个点至多经过一次。'
  let length = 0
  for (let i = 1; i < path.length; i++) length += weight(edges, path[i - 1], path[i])
  if (length !== distances(want.at(-1)!).at(-1)) return '沿所写路径累加边权，应等于到 E 的最短距离。'
}

function components() {
  const parent = new Map(vertices.map(v => [v, v]))
  function root(v: string): string {
    while (parent.get(v) !== v) v = parent.get(v)!
    return v
  }
  return (e: Edge) => {
    const a = root(e.u), b = root(e.v)
    if (a === b) return false
    parent.set(a, b)
    return true
  }
}

function mstVariant(family: 'mst_prim' | 'mst_kruskal', seed: number) {
  const rng = createRng(`${family}:${seed}`), edges = makeGraph(rng)
  const ordered = [...edges].sort((a, b) => a.w - b.w || edgeName(a).localeCompare(edgeName(b), 'en'))
  const tree: Edge[] = [], steps: string[] = [], isPrim = family === 'mst_prim'
  if (isPrim) {
    const seen = new Set('A')
    while (seen.size < vertices.length) {
      const e = ordered.find(e => seen.has(e.u) !== seen.has(e.v))!
      steps.push(`从已入树的 ${[...seen].join('、')} 向外选最轻边 ${edgeText(e)}。`)
      seen.add(e.u).add(e.v)
      tree.push(e)
    }
  } else {
    const join = components()
    for (const e of ordered) {
      if (join(e)) { tree.push(e); steps.push(`${edgeText(e)} 连接两个分量，选入。`) }
      else steps.push(`${edgeText(e)} 会形成环，跳过。`)
      if (tree.length === vertices.length - 1) break
    }
  }
  const sum = tree.reduce((s, e) => s + e.w, 0), algorithm = isPrim ? 'Prim' : 'Kruskal'
  const solution = `权值=${sum}；边=${tree.map(edgeName).join(',')}`
  return stepVariant(family, seed, { edges }, {
    stem: `用 ${algorithm} 算法求最小生成树的权值。无向图的边权为 ${edges.map(edgeText).join('，')}。${isPrim ? '从 A 开始。' : ''}只填总权值即可；也可在分号后列出所选的边，并列时任取一棵最小生成树。`,
    rule: '生成树', solution, context: edges.map(edgeText).join(','),
    facts: [['一次可行的选边顺序', tree.map(edgeName).join('、')], ['依次选入的权重', tree.map(e => e.w).join('、')]],
    steps: [...steps, `五个点用四条边连通，权值为 ${tree.map(e => e.w).join('+')}=${sum}。`],
  })
}
export const variantMstPrim = (seed: number) => mstVariant('mst_prim', seed)
export const variantMstKruskal = (seed: number) => mstVariant('mst_kruskal', seed)

export function checkMst(standard: string, input: string, context: string): string | undefined {
  const names = ['权值', '边'], sum = numeric(fields(standard, names)![0])
  const got = fields(input, names), value = got?.[0] ?? singleValue(input, names[0])
  if (numeric(value) !== sum) return '请把选入生成树的四条边的权重相加。'
  if (!got) return
  const edges = readEdges(context), join = components()
  const tokens = got[1].toUpperCase().replace(/^\{(.*)\}$/, '$1')
    .replace(/\(\s*([A-E])\s*[,、]\s*([A-E])\s*\)/g, '$1$2')
    .replace(/([A-E])\s*[-—]\s*([A-E])/g, '$1$2').trim().split(/[\s,、]+/)
  if (tokens.length !== vertices.length - 1) return '五个点的生成树需要四条边。'
  let actual = 0
  for (const key of tokens) {
    const edge = edges.find(e => edgeName(e) === key || e.v + e.u === key)
    if (!edge || !join(edge)) return '请检查所选边是否存在、是否构成环。'
    actual += edge.w
  }
  if (actual !== sum) return '所选边的权重之和与最小权值不符。'
}
