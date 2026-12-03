import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { work } from '../../eval/audit/live.ts'
import type { ScriptReview } from './scripts.ts'

const courses = ['calculus-1', 'calculus-2', 'linear-algebra', 'probability', 'modern-history', 'physics-1']
const report = new URL('../../eval/reports/m3t-scripts.md', import.meta.url)

function details(row: ScriptReview, title: string) {
  const lines = ['<details>', `<summary>${row.course} · ${title}（逐项改动）</summary>`, '']
  for (const c of row.changes) lines.push(`**${c.field}**`, '', '原稿　' + c.before, '', '审后　' + c.after, '')
  for (const u of row.uncertain) lines.push('待确认　' + u.quote + '　' + u.reason, '')
  lines.push('</details>')
  return lines.join('\n')
}

/** 六门课都审完再汇总。只有改前改后全文仍一致时，才沿用人工写过的一句话摘要。 */
export async function writeScriptReport() {
  const previous = await readFile(report, 'utf8').catch(() => '')
  const headings = previous.split('\n').filter(l => l.startsWith('| '))
  const lines = ['# 公共课讲解稿审改', '', '| 课程 | 节和段 | 改了什么 |', '|---|---|---|']
  const bodies: string[] = []
  for (const id of courses) {
    const rows: ScriptReview[] = JSON.parse(await readFile(join(work, 'scripts', id, 'review.json'), 'utf8'))
    for (const row of rows) {
      if (!row.changes.length && !row.uncertain.length) continue
      const title = row.lesson + ' · ' + row.title
      const detail = details(row, title)
      const prefix = `| ${row.course} | ${title} | `
      const existing = previous.includes(detail) && headings.find(line => line.startsWith(prefix))
      const fields = [...new Set(row.changes.map(c => c.field))].join('、')
      const summary = [fields && '修订' + fields, ...row.uncertain.map(e => '待确认　' + e.reason)].filter(Boolean).join('。')
      lines.push(existing || prefix + summary.replaceAll('|', '｜') + ' |')
      bodies.push(detail)
    }
  }
  await writeFile(report, lines.join('\n') + '\n\n' + bodies.join('\n\n') + '\n')
}

if (import.meta.main) await writeScriptReport()
