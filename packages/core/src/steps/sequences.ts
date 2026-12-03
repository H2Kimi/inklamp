import { createRng } from '../math/random.ts'
import { clean, fields, numbers, numeric, ratio, roundedMatch, singleValue } from './input.ts'
import { stepVariant } from './variant.ts'

const sorting = {
  sort_bubble: '冒泡排序', sort_selection: '简单选择排序', sort_insertion: '直接插入排序',
  sort_quick_partition: '快速排序的一次划分', sort_shell: '希尔排序',
}
function sortVariant(family: keyof typeof sorting, seed: number) {
  const rng = createRng(`${family}:${seed}`), n = rng.int(6, 8)
  const initial = rng.shuffle(Array.from({ length: 30 }, (_, i) => i + 1)).slice(0, n)
  const a = [...initial], steps: string[] = [], facts: [string, string][] = []
  const pass = family === 'sort_quick_partition' || family === 'sort_shell' ? 1 : rng.int(1, n - 2)
  const gap = family === 'sort_shell' ? rng.int(2, 3) : 1
  const swap = (i: number, j: number) => { [a[i], a[j]] = [a[j], a[i]] }
  const record = (name: string) => { facts.push([name, a.join('、')]); steps.push(`${name}，序列为 ${a.join('、')}。`) }
  let rule: string
  if (family === 'sort_quick_partition') {
    rule = '取末项作枢轴，从左到右扫描前面的元素。遇到比枢轴小的数，就与小于区的下一个位置交换。扫描完，把枢轴交换到小于区的下一个位置。'
    const pivot = a[n - 1]
    let boundary = 0
    for (let j = 0; j < n - 1; j++) {
      if (a[j] < pivot) {
        const value = a[j]
        swap(boundary++, j)
        record(`将 ${value} 归入小于 ${pivot} 的区段`)
      }
    }
    swap(boundary, n - 1)
    record(`枢轴 ${pivot} 归到第 ${boundary + 1} 位`)
  } else if (family === 'sort_shell') {
    rule = `本趟间隔为 ${gap}，分别把每一组的元素按升序排好，填回原来这些位置。`
    for (let start = 0; start < gap; start++) {
      for (let i = start + gap; i < n; i += gap) {
        for (let j = i; j >= gap && a[j] < a[j - gap]; j -= gap) swap(j, j - gap)
      }
      record(`排好从第 ${start + 1} 位开始、相隔 ${gap} 位的一组`)
    }
  } else {
    rule = family === 'sort_bubble' ? '每趟从左向右比较相邻元素，把最大值推到未排区末尾。'
      : family === 'sort_selection' ? '每趟从未排区选最小值，与未排区首项交换。'
      : '首项视为已排好，把第二项插入已有序段算第一趟。'
    for (let k = 1; k <= pass; k++) {
      if (family === 'sort_bubble') {
        for (let j = 0; j < n - k; j++) if (a[j] > a[j + 1]) swap(j, j + 1)
      } else if (family === 'sort_selection') {
        const j = a.indexOf(Math.min(...a.slice(k - 1)), k - 1)
        swap(j, k - 1)
      } else {
        for (let j = k; j > 0 && a[j - 1] > a[j]; j--) swap(j - 1, j)
      }
      record(`第 ${k} 趟结束`)
    }
  }
  return stepVariant(family, seed, { initial, pass, gap }, {
    stem: `对 ${initial.join('、')} 做升序${sorting[family]}。${rule}写出第 ${pass} 趟结束时的整个序列。`,
    rule: '有序数列', solution: a.join(' '), facts: [['初始序列', initial.join('、')], ...facts], steps: [rule, ...steps],
  })
}
export const variantSortBubble = (seed: number) => sortVariant('sort_bubble', seed)
export const variantSortSelection = (seed: number) => sortVariant('sort_selection', seed)
export const variantSortInsertion = (seed: number) => sortVariant('sort_insertion', seed)
export const variantSortQuickPartition = (seed: number) => sortVariant('sort_quick_partition', seed)
export const variantSortShell = (seed: number) => sortVariant('sort_shell', seed)

export function variantBinarySearch(seed: number) {
  const rng = createRng(`binary_search_comparisons:${seed}`), n = rng.int(7, 13)
  let v = rng.int(0, 8)
  const values = Array.from({ length: n }, () => v += rng.int(2, 6))
  const key = rng.pick(values) + rng.pick([0, 1])
  let lo = 0, hi = n - 1
  const visited: number[] = [], steps: string[] = []
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2), value = values[mid]
    visited.push(value)
    const action = key < value ? '保留左半段' : key > value ? '保留右半段' : '命中，结束'
    steps.push(`在第 ${lo + 1} 至 ${hi + 1} 项中取第 ${mid + 1} 项 ${value}，${action}。`)
    if (value === key) break
    if (value < key) lo = mid + 1
    else hi = mid - 1
  }
  return stepVariant('binary_search_comparisons', seed, { values, key }, {
    stem: `对递增序列 ${values.join('、')} 做二分查找，目标为 ${key}。每次取闭区间中点并向下取整，访问一个中间元素算一次比较。找到或区间变空时共比较几次？`,
    rule: '比较次数', solution: String(visited.length),
    facts: [['依次比较的元素', visited.join('、')], ['结束条件', values.includes(key) ? '找到目标' : '区间为空']],
    steps: [...steps, `依次访问了 ${visited.join('、')}，共 ${visited.length} 次。`],
  })
}

export function variantHashLinearProbe(seed: number) {
  const rng = createRng(`hash_linear_probe:${seed}`), size = rng.pick([7, 11]), count = rng.int(4, 6)
  const collision = rng.pick([size - 1, rng.int(0, size - 1)])
  const keys = Array.from({ length: count }, (_, i) =>
    size * (i * 2 + rng.int(1, 2)) + (i < 2 ? collision : rng.int(0, size - 1)))
  const used = new Set<number>(), positions: number[] = [], lengths: number[] = [], steps = []
  for (const k of keys) {
    let slot = k % size
    const path = [slot]
    while (used.has(slot)) { slot = (slot + 1) % size; path.push(slot) }
    used.add(slot)
    positions.push(slot)
    lengths.push(path.length)
    steps.push(`${k} 从 ${k} 除以 ${size} 的余数 ${path[0]} 出发，探测 ${path.join('→')}，在 ${slot} 放入。`)
  }
  const successful = rng.chance(0.5)
  const probes = successful ? lengths : Array.from({ length: size }, (_, start) => {
    let n = 1
    while (used.has((start + n - 1) % size)) n++
    return n
  })
  const sum = probes.reduce((s, x) => s + x), average = ratio(sum, probes.length)
  const condition = successful ? '成功查找，每个已插入的键等概率' : '失败查找，每个起始槽等概率，探测到首个空槽也计一次'
  const probeLabel = successful ? '按各键统计的探测次数' : '从零号槽起各起点的失败探测次数'
  return stepVariant('hash_linear_probe', seed, { size, keys, successful }, {
    stem: `哈希表有 ${size} 个空槽，编号从 0 起。散列地址为关键字除以 ${size} 的余数，冲突时线性探测，表尾之后回到 0。依次插入 ${keys.join('、')}。本题统计${condition}。先按插入顺序填各键的最终位置，再填平均查找长度，用分号隔开，可写分数或保留两位小数。`,
    rule: '散列探测', solution: `位置=${positions.join(',')}；平均查找长度=${average}`, context: keys.join(','),
    facts: [['各键的初始地址', keys.map(k => k % size).join('、')], [probeLabel, probes.join('、')]],
    steps: [...steps, `${probeLabel}为 ${probes.join('、')}。总和 ${sum} 除以 ${probes.length} 得 ${average}。`],
  })
}

export function checkHash(standard: string, input: string, context: string): string | undefined {
  const names = ['位置', '平均查找长度'], want = fields(standard, names)!, slots = numbers(want[0])!
  const got = fields(input, names)
  const keyed = got ? undefined : fields(input, [...context.split(','), names[1]])
  const positions = got ? numbers(got[0]) : keyed?.slice(0, -1).map(numeric)
  if (!positions || positions.length !== slots.length) return '请写全各键的最终位置，再写平均查找长度。'
  if (positions.some((x, i) => x !== slots[i])) return '请检查冲突之后的探测位置，表尾之后回到 0。'
  if (!roundedMatch(numeric((got ?? keyed)!.at(-1)!), numeric(want[1]))) return '成功时按各键取平均，失败时按各起始槽取平均，并计入首个空槽。'
}

interface Tree { root: string; left?: Tree; right?: Tree }
function visit(t: Tree | undefined, order: '前序' | '中序' | '后序'): string {
  if (!t) return ''
  const l = visit(t.left, order), r = visit(t.right, order)
  return order === '前序' ? t.root + l + r : order === '中序' ? l + t.root + r : l + r + t.root
}

export function variantTreeTraversal(seed: number) {
  const rng = createRng(`tree_traversal:${seed}`)
  const labels = rng.shuffle([...'ABCDEFGH']).slice(0, rng.int(5, 8))
  function build(values: string[]): Tree | undefined {
    if (!values.length) return
    const i = rng.int(0, values.length - 1)
    return { root: values[i], left: build(values.slice(0, i)), right: build(values.slice(i + 1)) }
  }
  const tree = build(labels)!, given = rng.pick(['前序', '后序'] as const), target = given === '前序' ? '后序' : '前序'
  const inorder = visit(tree, '中序'), other = visit(tree, given), solution = visit(tree, target)
  const steps = [`${given}的${given === '前序' ? '首' : '末'}字母是根 ${tree.root}，在中序中以根为界拆成左右两段。`]
  function explain(t?: Tree) {
    if (!t) return
    steps.push(`以 ${t.root} 为根，左子树的中序是 ${visit(t.left, '中序') || '空'}，右子树是 ${visit(t.right, '中序') || '空'}。`)
    explain(t.left)
    explain(t.right)
  }
  explain(tree)
  return stepVariant('tree_traversal', seed, { inorder, given, other }, {
    stem: `二叉树遍历。结点名各不相同，中序为 ${inorder}，${given}为 ${other}。写出${target}遍历。`,
    rule: '遍历次序', solution, context: target,
    facts: [['根结点', tree.root], ['左右子树的结点数', `${visit(tree.left, '中序').length}、${visit(tree.right, '中序').length}`]],
    steps: [...steps, `按${target === '前序' ? '根、左、右' : '左、右、根'}读，得到 ${solution}。`],
  })
}

export function checkTree(standard: string, input: string, context: string): string | undefined {
  const got = clean(singleValue(input, context)).toUpperCase().replace(/->|[\s,、→-]/g, '')
  if (got !== standard) return `请按${context}顺序检查根和左右子树的位置。`
}
