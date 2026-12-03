import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyAnswer } from '../math/verify.ts'
import * as m from './index.ts'
import { property } from './test-support.ts'

const pack = (ip: string) => ip.split('.').reduce((n, b) => (n << 8 | Number(b)) >>> 0, 0)
const unpack = (n: number) => [24, 16, 8, 0].map(i => (n >>> i) & 255).join('.')

property(m.variantSubnetAddress, ({ host, mask }) => {
  const network = (pack(host) & pack(mask)) >>> 0, hosts = (~pack(mask)) >>> 0
  const end = network + hosts
  const addresses = `广播地址 = ${unpack(end)}；网络地址 = ${unpack(network)}`
  return { right: `${addresses}；可用主机数 = ${hosts - 1} 台`, wrong: `${addresses}；可用主机数=${hosts + 1}` }
})
property(m.variantSubnetAllocation, ({ parent, demands }) => {
  const [ip, p] = parent.split('/'), end = pack(ip) + 2 ** (32 - Number(p))
  const sizes = demands.map(n => 2 ** Math.ceil(Math.log2(n + 2)))
  const descending = [0, 1, 2].sort((a, b) => sizes[b] - sizes[a])
  let cursor = end
  const groups = ['甲', '乙', '丙']
  const alloc = descending.map(i => {
    cursor -= sizes[i]
    return `${groups[i]}组 = ${unpack(cursor)} / ${32 - Math.log2(sizes[i])}`
  })
  const overlap = sizes.map((s, i) => `${groups[i]}=${ip}/${32 - Math.log2(s)}`)
  return { right: alloc.reverse().join('；'), wrong: [overlap.join('；'), alloc.slice(1).join('；')] }
})
property(m.variantCidrAggregation, ({ networks }) => {
  const starts = networks.map(s => pack(s.split('/')[0])), prefix = Number(networks[0].split('/')[1])
  const first = Math.min(...starts), last = Math.max(...starts) + 2 ** (32 - prefix) - 1
  const p = Math.clz32(first ^ last)
  return { right: `网段 = ${unpack(first)} / ${p}`, wrong: [networks[0], `${unpack(first + 1)}/${p}`] }
})
property(m.variantRadixConversion, ({ from, to, given }) => {
  const value = [...given].reduce((n, c) => n * from + '0123456789ABCDEF'.indexOf(c), 0)
  const digits: string[] = []
  for (let n = value; n; n = Math.trunc(n / to)) digits.unshift('0123456789ABCDEF'[n % to])
  return { right: `(00${digits.join('')})_${to}`, wrong: (value + 1).toString(to) }
})
property(m.variantSignedEncoding, ({ width, value }) => {
  const abs = Math.abs(value).toString(2).padStart(width - 1, '0')
  const original = (value < 0 ? '1' : '0') + abs
  const ones = value < 0 ? '1' + [...abs].map(c => c === '1' ? '0' : '1').join('') : original
  const twos = value < 0 ? (parseInt(ones, 2) + 1).toString(2) : original
  return { right: `补码 = ${[...twos].join(' ')}；反码 = ${ones}；原码 = ${original}`, wrong: `${original};${ones};${twos.slice(1)}` }
})

// 独立的逐行求值，用后缀取反、相邻相与和加号相或三步归约。
function rowOutput(formula: string, row: number) {
  let s = formula.replace(/[ABC]/g, c => String((row >> (2 - 'ABC'.indexOf(c))) & 1))
  const group = (part: string) => {
    while (part.includes("'")) part = part.replace(/([01])'/g, (_, b) => b === '1' ? '0' : '1')
    return part.split('+').some(product => !product.includes('0')) ? '1' : '0'
  }
  while (s.includes('(')) s = s.replace(/\(([^()]*)\)/g, (_, part) => group(part))
  return group(s)
}
property(m.variantTruthTable, ({ formula }) => {
  const rows = Array.from({ length: 8 }, (_, n) => rowOutput(formula, n))
  return { right: 'F = ' + rows.join('， '), wrong: rows.map(x => x === '1' ? '0' : '1').join('') }
})
property(m.variantLogicSimplification, ({ ones, answerContent }) => {
  const truth = Array.from({ length: 8 }, (_, i) => rowOutput(answerContent, i))
  assert.deepEqual(truth, Array.from({ length: 8 }, (_, i) => ones.includes(i) ? '1' : '0'))
  const product = (i: number) => [...'ABC'].map((c, k) => (i >> (2 - k)) & 1 ? c : '!' + c).reverse().join(' ∧ ')
  return { right: 'F = ' + ones.map(product).reverse().join(' ∨ '), wrong: [ones.slice(1).map(product).join('+'), `!(${answerContent})`] }
})

test('三变量化简的组数和文字数与独立圈组穷举的最优值一致', () => {
  const valid = new Map<number, number>()
  for (let seed = 0; seed < 200; seed++) {
    const { ones, answerContent } = m.variantLogicSimplification(seed).params
    const mask = ones.reduce((m, i) => m | (1 << i), 0)
    if (!valid.has(mask)) {
      const cubes: { mask: number; cost: number }[] = []
      for (let fixed = 1; fixed < 8; fixed++) for (let value = 0; value < 8; value++) {
        if ((fixed & value) !== value) continue
        const rows = Array.from({ length: 8 }, (_, i) => i).filter(i => (i & fixed) === value)
        if (rows.every(i => ones.includes(i))) cubes.push({ mask: rows.reduce((m, i) => m | (1 << i), 0), cost: 32 + fixed.toString(2).replaceAll('0', '').length })
      }
      const memo = new Map<number, number>([[0, 0]])
      function cover(left: number): number {
        if (!memo.has(left)) memo.set(left, Math.min(...cubes.filter(c => c.mask & (left & -left)).map(c => c.cost + cover(left & ~c.mask))))
        return memo.get(left)!
      }
      valid.set(mask, cover(mask))
    }
    assert.equal(answerContent.split('+').length * 32 + answerContent.match(/[ABC]/g)!.length, valid.get(mask))
    const spec = m.variantLogicSimplification(seed).answer
    for (const input of ['F=A+B)', 'A+', 'F=(!)', 'F=未知', 'A+1abc9']) assert.equal(verifyAnswer(spec, input).ok, false)
  }
})
