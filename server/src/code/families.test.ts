import assert from 'node:assert/strict'
import test from 'node:test'
import { CODE_FAMILIES, makeCodeVariant, sameOutput } from '@exam/core/code/index.ts'
import { runCases } from './runner.ts'

/** 性质测试用独立算法核对真实标准输出，判分实现不会读取这些答案。 */
function expected(id: string, input: string): string {
  const fields = input.trim().split(/\s+/)
  const [n, a, d] = fields.map(Number)
  const values = fields.slice(1).map(Number)
  switch (id) {
    case 'series_sum': return `${n * (2 * a + (n - 1) * d) / 2}\n${a + n * d}`
    case 'factorial': return String([1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800][n])
    case 'array_stats': return [Math.min(...values), Math.max(...values), values.filter(x => x < 0).length].join(' ')
    case 'char_count': return String(fields[1].split(fields[0]).length - 1)
    case 'prime': return String(Number(n >= 2 && !Array.from({ length: Math.max(0, n - 2) }, (_, i) => i + 2).some(i => n % i === 0)))
    case 'bubble_sort': return values.sort((a, b) => a - b).join(' ')
    case 'digit_sum': return String([...fields[0]].reduce((sum, digit) => sum + Number(digit), 0))
    case 'score_records': {
      const rows = input.trim().split('\n').map(line => line.split(' ').map(Number))
      return rows.reduce((best, row) => row[1] > best[1] ? row : best).join(' ')
    }
    default: throw new Error('缺少母题校验式')
  }
}

for (const { id, label } of CODE_FAMILIES) {
  test(`${label}两种语言各 200 个种子、每一组输入都实际运行并单独核对`, async () => {
    for (const language of ['c', 'python'] as const) {
      // 相同源码只编译一次。用例逐个创建全新实例，未来种子改变程序时按源码自动分组。
      const programs = new Map<string, string[]>()
      for (let seed = 0; seed < 200; seed++) {
        const v = makeCodeVariant(language, id, seed)!
        const inputs = programs.get(v.reference) ?? []
        inputs.push(...v.inputs)
        programs.set(v.reference, inputs)
      }
      for (const [code, inputs] of programs) {
        const runs = await runCases(language, code, inputs)
        assert.equal(runs.length, inputs.length)
        runs.forEach((run, i) => {
          assert.equal(run.status, 'ok', JSON.stringify(run))
          assert.ok(sameOutput(expected(id, inputs[i]), run.stdout), JSON.stringify({ language, id, input: inputs[i], run }))
        })
      }
    }
  })
}
