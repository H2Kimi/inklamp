import { createRng, type Rng } from '../math/random.ts'
import { clean, fields, numeric, scalarFields, singleValue } from './input.ts'
import { stepVariant } from './variant.ts'

function ip(value: number): string {
  return [24, 16, 8, 0].map(shift => Math.floor(value / 2 ** shift) % 256).join('.')
}

function address(s: string): number {
  const octets = clean(s).split('.').map(o => o.trim())
  if (octets.length !== 4 || octets.some(o => !/^\d{1,3}$/.test(o) || Number(o) > 255)) return NaN
  return octets.reduce((n, o) => n * 256 + Number(o), 0)
}

function block(s: string) {
  const m = /^([\d.\s]+)\/\s*(\d{1,2})$/.exec(clean(s))
  if (!m || Number(m[2]) > 32) return
  const start = address(m[1]), prefix = Number(m[2]), size = 2 ** (32 - prefix)
  if (start % size !== 0) return
  return { start, prefix, end: start + size - 1 }
}

function randomBlock(rng: Rng, prefix: number): number {
  const base = address(rng.pick(['10.23.0.0', '172.19.0.0', '192.168.0.0']))
  const size = 2 ** (32 - prefix)
  return base + rng.int(0, 65536 / size - 1) * size
}

const addressNames = ['网络地址', '广播地址', '可用主机数']
export function variantSubnetAddress(seed: number) {
  const rng = createRng(`subnet_address:${seed}`)
  const prefix = rng.int(18, 30), size = 2 ** (32 - prefix), start = randomBlock(rng, prefix)
  const host = ip(start + rng.int(1, size - 2)), mask = ip(2 ** 32 - size)
  const solution = `网络地址=${ip(start)}；广播地址=${ip(start + size - 1)}；可用主机数=${size - 2}`
  return stepVariant('subnet_address', seed, { host, mask, prefix }, {
    stem: `一台主机的 IPv4 地址为 ${host}，子网掩码为 ${mask}。求网络地址、广播地址和可用主机数，三项用分号隔开。`,
    rule: '子网地址', solution,
    facts: [['主机位数', String(32 - prefix)], ['地址块大小', String(size)]],
    steps: [`掩码前 ${prefix} 位为 1，后 ${32 - prefix} 位属于主机。`,
      `把主机位全部置零得到 ${ip(start)}，全部置一得到 ${ip(start + size - 1)}。`,
      `共 ${size} 个地址，扣去网络地址和广播地址，还能分给 ${size - 2} 台主机。`],
  })
}

export function checkSubnetAddress(standard: string, input: string): string | undefined {
  const want = fields(standard, addressNames)!, got = scalarFields(input, addressNames)
  if (!got) return '请填网络地址、广播地址和可用主机数。'
  for (const i of [0, 1]) if (address(got[i]) !== address(want[i])) return `请检查${addressNames[i]}的主机位。`
  if (numeric(got[2].replace(/\s*(?:台|个)$/, '')) !== Number(want[2])) return '可用主机数要扣去两个保留地址。'
}

const groups = ['甲', '乙', '丙']
export function variantSubnetAllocation(seed: number) {
  const rng = createRng(`subnet_allocation:${seed}`)
  const prefix = rng.int(21, 26), start = randomBlock(rng, prefix)
  const parent = `${ip(start)}/${prefix}`
  const order = rng.shuffle([0, 1, 2])
  const demands = [0, 0, 0], assigned = ['', '', ''], steps = []
  let cursor = start
  for (const [i, group] of order.entries()) {
    const bits = prefix + i + 1, size = 2 ** (32 - bits)
    demands[group] = rng.int(size / 2 - 1, size - 2)
    assigned[group] = `${ip(cursor)}/${bits}`
    steps.push(`${groups[group]}组需 ${demands[group]} 台，加上两个保留地址，向上取到 ${size} 个地址。可分 ${assigned[group]}。`)
    cursor += size
  }
  return stepVariant('subnet_allocation', seed, { parent, demands }, {
    stem: `按需求划分子网。网段 ${parent} 中，${groups.map((g, i) => g + '组需 ' + demands[i] + ' 台主机').join('，')}。每组用能满足需求的最小地址块，三块互不重叠。按甲、乙、丙写网络地址/前缀，用分号隔开；写组名可换序。`,
    rule: '子网分配', solution: groups.map((g, i) => g + '=' + assigned[i]).join('；'), context: parent,
    facts: [['从大到小的分配顺序', order.map(i => groups[i]).join('、')], ['上级网段最后一个地址', ip(start + 2 ** (32 - prefix) - 1)]],
    steps: [...steps, '逐块检查边界。只要都在上级网段内且互不重叠，其他摆放位置也成立。'],
  })
}

export function checkAllocation(standard: string, input: string, context: string): string | undefined {
  const parent = block(context)!, want = fields(standard, groups)!.map(s => block(s)!)
  const entries = scalarFields(clean(input).replace(/([甲乙丙])组/g, '$1'), groups)
  if (!entries) return '请分别填写甲、乙、丙三个网段。'
  const taken: { start: number; end: number }[] = []
  for (const [i, entry] of entries.entries()) {
    const b = block(entry)
    if (!b || b.prefix !== want[i].prefix) return `请检查${groups[i]}组的前缀和网络边界。`
    if (b.start < parent.start || b.end > parent.end) return `${groups[i]}组超出了上级网段。`
    if (taken.some(t => t.start <= b.end && b.start <= t.end)) return '两个组的地址范围重叠了。'
    taken.push(b)
  }
}

export function variantCidrAggregation(seed: number) {
  const rng = createRng(`cidr_aggregation:${seed}`)
  const prefix = rng.int(19, 27), extra = rng.int(1, 3), start = randomBlock(rng, prefix)
  const size = 2 ** (32 - prefix - extra)
  const networks = rng.shuffle(Array.from({ length: 2 ** extra }, (_, i) => `${ip(start + i * size)}/${prefix + extra}`))
  const solution = `${ip(start)}/${prefix}`
  return stepVariant('cidr_aggregation', seed, { networks }, {
    stem: `做 CIDR 聚合，将 ${networks.join('、')} 恰好合并成一个网段。写网络地址/前缀。`,
    rule: '路由聚合', solution,
    facts: [['最小网络地址', ip(start)], ['最大广播地址', ip(start + size * networks.length - 1)]],
    steps: [`按起始地址排序，每个子网有 ${size} 个地址，前后相接。`,
      `共有 ${networks.length} 块，去掉 ${extra} 位子网编号，公共前缀长 ${prefix} 位。`,
      `首地址在新边界上，得到 ${solution}。`],
  })
}

export function checkCidr(standard: string, input: string): string | undefined {
  const got = block(singleValue(input, '网段')), want = block(standard)!
  if (got?.start !== want.start || got.prefix !== want.prefix) return '请检查共同前缀的长度和网段起点。'
}
