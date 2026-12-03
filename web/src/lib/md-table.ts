/**
 * Markdown（GFM）表格：识别文字和资料预览里的表格行 → 行列（纯函数，单测在 web/tests）。
 */

const ROW = /^\s*\|.*\|\s*$/
const DELIMITER = /^\s*\|[\s:|-]+\|\s*$/

/** 表格文字 → 行列（跳过 | --- | 分隔行） */
export function parseTable(text: string): string[][] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|') && !DELIMITER.test(l))
    .map((l) =>
      l
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim()),
    )
}

export type TextPart = { t: 'text'; text: string } | { t: 'table'; rows: string[][] }

/**
 * 一段文字里挑出表格：连续的整行 | … | 并且带分隔行的才算表格，其余原样留作文字。
 * 表格前后紧挨着的那个换行归表格（表格自己就是一块），不在文字里留空行。
 * 核对界面按分歧位置把文字切成几段，表格被切开时，切口所在的半行不是整行，自然按文字显示。
 */
export function splitTables(text: string): TextPart[] {
  const lines = text.split('\n')
  const out: TextPart[] = []
  let buf: string[] = []
  const flushText = () => {
    if (buf.length) out.push({ t: 'text', text: buf.join('\n') })
    buf = []
  }
  let i = 0
  while (i < lines.length) {
    let j = i
    while (j < lines.length && ROW.test(lines[j])) j++
    const group = lines.slice(i, j)
    if (group.length >= 2 && group.some((l) => DELIMITER.test(l))) {
      // 表格前面那行文字末尾的换行、后面那行开头的换行都归表格
      flushText()
      const rows = parseTable(group.join('\n'))
      if (rows.length) out.push({ t: 'table', rows })
      i = j
      // 表格后面紧接着的空行（原文里分段用的）也吃掉一个
      if (i < lines.length && !lines[i].trim() && i < lines.length - 1) i++
      continue
    }
    buf.push(...(group.length ? group : [lines[i]]))
    i = group.length ? j : i + 1
  }
  flushText()
  return out
}
