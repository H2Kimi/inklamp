import type { LessonVerifiedSpan } from '../../api/lesson.ts'

// 临时记号只在本次排版中使用。原文含同样记号时保留原文，不解释其中的任何记号。
export const beginMark = '\uE120'
export const endMark = '\uE121'

/** 在原始 UTF-16 坐标上放入成对的边界，再沿用已有 Markdown 分块。独立公式的边界跟随公式块。 */
export function markSource(text: string, spans?: readonly LessonVerifiedSpan[]) {
  if (!spans?.length || text.includes(beginMark) || text.includes(endMark)) return text
  let out = '', pos = 0
  for (const { start, end } of spans) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < pos || end <= start || end > text.length) continue
    const part = text.slice(start, end)
    out += text.slice(pos, start)
    const display = /^(\$\$)([\s\S]+)(\$\$)$|^(\\\[)([\s\S]+)(\\\])$/.exec(part)
    if (display) out += (display[1] ?? display[4]) + beginMark + (display[2] ?? display[5]) + endMark + (display[3] ?? display[6])
    else out += beginMark + part + endMark
    pos = end
  }
  return out + text.slice(pos)
}

export const markProps = { className: 'verified-claim', tabIndex: 0, 'aria-description': '程序算过' }
