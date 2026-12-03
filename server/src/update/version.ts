const component = '(0|[1-9]\\d*)'
const identifiers = '[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*'
const format = new RegExp(`^v?${component}\\.${component}\\.${component}(?:-(${identifiers}))?(?:\\+${identifiers})?$`)

function parse(value: string) {
  const match = value.length <= 150 && format.exec(value)
  if (!match) return null
  const pre = match[4]?.split('.') ?? []
  if (pre.some((id) => /^0\d+$/.test(id))) return null
  return { core: match.slice(1, 4).map(BigInt), pre }
}

/** 忽略构建号。先比三个版本数字，再按预发布编号比较，正式版高于同号预发布版。 */
export function compareVersions(a: string, b: string): number | null {
  const left = parse(a)
  const right = parse(b)
  if (!left || !right) return null
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] > right.core[i] ? 1 : -1
  }
  if (!left.pre.length || !right.pre.length) return Math.sign(right.pre.length - left.pre.length)
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i], y = right.pre[i]
    if (x === y) continue
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) return BigInt(x) > BigInt(y) ? 1 : -1
    if (nx !== ny) return nx ? -1 : 1
    return x > y ? 1 : -1
  }
  return Math.sign(left.pre.length - right.pre.length)
}
