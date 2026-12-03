import { createRng, type Rng } from '../math/random.ts'
import { clean, singleValue } from './input.ts'
import { stepVariant } from './variant.ts'

interface Dependency { left: string; right: string }
const attrs = 'ABCDE', all = 31
const bits = (s: string) => [...s].reduce((mask, a) => mask | (1 << attrs.indexOf(a)), 0)
const letters = (mask: number) => [...attrs].filter((_, i) => mask & (1 << i)).join('')
const subset = (x: number, y: number) => (x & y) === x
const fdText = (fd: Dependency) => fd.left + '→' + fd.right

function dependencies(rng: Rng): Dependency[] {
  const pattern = rng.pick([
    ['AB>C', 'A>D', 'C>E'], ['A>B', 'B>C', 'A>DE'], ['AB>CDE', 'C>B'],
    ['A>BCDE', 'B>A'], ['AB>CDE'], ['A>B', 'B>A', 'C>D', 'D>C', 'AC>E'],
  ])
  const permutation = rng.shuffle([...attrs])
  const rename = (s: string) => [...s].map(a => permutation[attrs.indexOf(a)]).sort().join('')
  return rng.shuffle(pattern).map(d => {
    const [left, right] = d.split('>')
    return { left: rename(left), right: rename(right) }
  })
}

function closure(start: number, deps: Dependency[], trace?: string[]): number {
  let current = start
  for (;;) {
    const before = current
    for (const fd of deps) {
      const add = bits(fd.right) & ~current
      if (add && subset(bits(fd.left), current)) {
        current |= add
        trace?.push(`用 ${fdText(fd)} 加入 ${letters(add)}，现在有 ${letters(current)}。`)
      }
    }
    if (before === current) return current
  }
}

function schema(deps: Dependency[]) {
  const closures = Array.from({ length: all + 1 }, (_, x) => closure(x, deps))
  const keys: number[] = []
  for (let x = 1; x <= all; x++) {
    if (closures[x] === all && !keys.some(k => subset(k, x))) keys.push(x)
  }
  return { closures, keys }
}
const relation = (deps: Dependency[]) => `关系 R(A,B,C,D,E) 的函数依赖为 ${deps.map(fdText).join('，')}。`

export function variantAttributeClosure(seed: number) {
  const rng = createRng(`attribute_closure:${seed}`), deps = dependencies(rng)
  const start = rng.chance(0.75) ? bits(rng.pick(deps).left) : rng.int(1, all - 1)
  const steps = [`从 ${letters(start)} 出发。`], result = closure(start, deps, steps)
  return stepVariant('attribute_closure', seed, { deps, start: letters(start) }, {
    stem: `${relation(deps)}求 ${letters(start)} 的属性闭包，写出全部属性字母。`,
    rule: '属性集', solution: letters(result),
    facts: [['初始属性集', letters(start)], ['新增的属性', letters(result & ~start) || '无']],
    steps: [...steps, `所有左部已具备的依赖都已检查，闭包为 {${letters(result)}}。`],
  })
}

function attributeSet(s: string): string | undefined {
  const m = /^(?:\{([A-Z\s,、]+)\}|([A-Z\s,、]+))$/.exec(clean(s).toUpperCase())
  if (!m) return
  const chars = (m[1] ?? m[2]).replace(/[\s,、]/g, '')
  if (chars) return [...new Set(chars)].sort().join('')
}
export function checkClosure(standard: string, input: string): string | undefined {
  if (attributeSet(singleValue(input, '闭包')) !== standard) return '从给定属性反复应用依赖，检查是否漏写或多写了属性。'
}

export function variantCandidateKeys(seed: number) {
  const rng = createRng(`candidate_keys:${seed}`), deps = dependencies(rng), { keys } = schema(deps)
  const mandatory = all & ~deps.reduce((mask, d) => mask | bits(d.right), 0)
  return stepVariant('candidate_keys', seed, { deps }, {
    stem: `${relation(deps)}求所有候选码。每个码的属性连写，各码之间用分号分开。`,
    rule: '候选码集', solution: keys.map(letters).join('；'),
    facts: [['未在右部出现的属性', letters(mandatory) || '无'], ['最小超码数', String(keys.length)]],
    steps: [mandatory ? `每个候选码必须含 ${letters(mandatory)}。从这些属性开始补入其他属性，逐组求闭包。`
      : '从单属性开始，按属性个数递增求闭包。一个集合已经是超码时，它的真超集可以略去。',
      ...keys.map(k => {
        const smaller = [...letters(k)].map(a => `去 ${a} 得闭包 ${letters(closure(k & ~bits(a), deps)) || '空集'}`)
        return `${letters(k)} 的闭包为 ${attrs}；${smaller.join('，')}，故该码最小。`
      }), `其余集合的闭包不全或含有上述某个码。共有 ${keys.length} 个候选码。`],
  })
}

function keySets(input: string): string[] | undefined {
  const s = clean(input).toUpperCase().replace(/^候选码\s*[=:]\s*/, '')
  const items = s.match(/\{[^{}]*\}|\([^()]*\)|[A-Z]+|[\s;,、]+|./g) ?? []
  const keys = new Set<string>()
  for (const item of items) {
    if (/^[\s;,、]+$/.test(item)) continue
    const key = attributeSet(item.replace(/^\((.*)\)$/, '{$1}'))
    if (!key) return
    keys.add(key)
  }
  return [...keys].sort()
}
export function checkKeys(standard: string, input: string): string | undefined {
  if (keySets(input)?.join(';') !== keySets(standard)!.join(';')) return '每个码都须最小，多个候选码要写全。'
}

export function variantNormalForm(seed: number) {
  const rng = createRng(`normal_form:${seed}`), deps = dependencies(rng), { closures, keys } = schema(deps)
  const prime = keys.reduce((m, k) => m | k, 0)
  let partial = '', transitive = '', nonSuper = ''
  for (let x = 1; x < all; x++) {
    const implied = closures[x] & ~x
    if (!implied || closures[x] === all) continue
    nonSuper ||= `${letters(x)}→${letters(implied)}`
    const nonPrime = implied & ~prime
    if (!nonPrime) continue
    const witness = `${letters(x)}→${letters(nonPrime)}`
    transitive ||= witness
    if (keys.some(k => subset(x, k))) partial ||= witness
  }
  const solution = partial ? '1NF' : transitive ? '2NF' : nonSuper ? '3NF' : 'BCNF'
  const evidence = partial ? `${partial} 的左部是某个候选码的真子集，非主属性部分依赖于码。`
    : transitive ? `没有非主属性部分依赖于码。${transitive} 的左部不是超码，右部含非主属性。`
    : nonSuper ? `每条非平凡依赖都满足左部是超码或右部属性为主属性，但 ${nonSuper} 的左部不是超码。`
    : '逐个求属性集的闭包，能推出集合外属性的决定因素都是超码。'
  return stepVariant('normal_form', seed, { deps }, {
    stem: `数据库范式判断。${relation(deps)}各列的值均不可再分，给定依赖及其推论构成全部函数依赖。求在 1NF、2NF、3NF、BCNF 中满足的最高范式。`,
    rule: '最高范式', solution,
    facts: [['全部候选码', keys.map(letters).join('、')], ['主属性', letters(prime)]],
    steps: [`求闭包得到候选码 ${keys.map(letters).join('、')}。它们包含的属性 ${letters(prime)} 都是主属性。`,
      evidence, `关系满足的最高范式为 ${solution}。`],
  })
}

export function checkNormal(standard: string, input: string): string | undefined {
  const s = singleValue(input, '最高范式').toUpperCase().replace(/\s/g, '')
  const alias: Record<string, string> = {
    '第一范式': '1NF', '第二范式': '2NF', '第三范式': '3NF', '第1范式': '1NF', '第2范式': '2NF', '第3范式': '3NF',
    'BC范式': 'BCNF', '巴斯科德范式': 'BCNF', '巴斯-科德范式': 'BCNF',
  }
  if ((alias[s] ?? s) !== standard) return '请检查部分依赖、非主属性和非超码决定因素，填写最高一级。'
}
