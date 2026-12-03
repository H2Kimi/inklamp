export * from './types.ts'
export * from './families.ts'

/** 忽略首尾空行和行内空白的数量，保留内部空行及每一行的词边界。 */
export function sameOutput(expected: string, actual: string): boolean {
  const lines = (s: string) => s.replace(/\r\n?/g, '\n').split('\n')
    .map(line => line.trim().replace(/\s+/gu, ' ')).join('\n').trim()
  return lines(expected) === lines(actual)
}
