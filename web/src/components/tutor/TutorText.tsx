/**
 * 模型写的正文（Markdown + $LaTeX$）→ 段落、列表、独立公式。课堂和错题本助教共用这一份。
 * 分块在 blocks.ts（纯函数）；每一小块都交给 lib/rich 的 Rich 渲染（它负责转义、公式和加粗），这里不直接拼 HTML。
 * - 独立公式按块渲染（不在运算符处断行），太宽时横向滚动。
 * - 流式（streaming）时，还没闭合的 `$$` / `$` 和半截加粗先不显示，等闭合了再一起出来。
 */
import { memo, useMemo, useState } from 'react'
import type { LessonVerifiedSpan } from '../../api/lesson'
import { beginMark, endMark, markSource, markProps } from './verifiedText'
import { VerifiedHints, VerifiedInline } from './VerifiedText'
import { Rich } from '../../lib/rich'
import { displayMath, inlineText, parseBlocks } from './blocks'
import '../plot/plot.css'

function Inline({ text, streaming, marked }: { text: string; streaming?: boolean; marked?: boolean }) {
  return marked && text.includes(beginMark) ? <VerifiedInline text={text} /> : <Rich>{inlineText(text, streaming)}</Rich>
}

const MathBlock = memo(function MathBlock({ tex, marked }: { tex: string; marked: boolean }) {
  const checked = marked && tex.startsWith(beginMark) && tex.endsWith(endMark)
  const math = displayMath(checked ? tex.slice(1, -1).trim() : tex)
  return (
    <div className="-mx-1 overflow-x-auto overflow-y-hidden px-1 py-1 [&_.katex-display]:m-0">
      {checked ? <div {...markProps} className="verified-claim verified-formula"><Rich as="div">{math}</Rich></div> : <Rich as="div">{math}</Rich>}
    </div>
  )
})

const Para = memo(function Para({ lines, streaming, marked }: { lines: string[]; streaming?: boolean; marked: boolean }) {
  return (
    <p className="break-words">
      {lines.map((l, i) => (
        <span key={i}>
          {i > 0 && <br />}
          <Inline text={l} streaming={streaming} marked={marked} />
        </span>
      ))}
    </p>
  )
})

export function TutorText({ text, streaming = false, verified, className = '' }: { text: string; streaming?: boolean; verified?: LessonVerifiedSpan[]; className?: string }) {
  const source = useMemo(() => streaming ? text : markSource(text, verified), [text, streaming, verified])
  const marked = source !== text
  const blocks = useMemo(() => parseBlocks(source, streaming), [source, streaming])
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return (
    <div ref={marked ? setContainer : undefined} data-classroom-results={!streaming && verified ? true : undefined} className={`flex min-w-0 flex-col gap-2 [&_.katex]:text-[1.02em] [&_b]:font-semibold ${className}`}>
      {blocks.map((b, i) =>
        b.t === 'math' ? (
          <MathBlock key={i} tex={b.tex} marked={marked} />
        ) : b.t === 'p' ? (
          <Para key={i} marked={marked} lines={b.lines} streaming={streaming && i === blocks.length - 1} />
        ) : b.t === 'ol' ? (
          <ol key={i} start={b.start} className="flex list-decimal flex-col gap-1 pl-5 marker:text-muted-foreground">
            {b.items.map((x, j) => (
              <li key={j} className="break-words pl-0.5">
                <Inline text={x} marked={marked} streaming={streaming && i === blocks.length - 1} />
              </li>
            ))}
          </ol>
        ) : (
          <ul key={i} className="flex list-disc flex-col gap-1 pl-5 marker:text-muted-foreground">
            {b.items.map((x, j) => (
              <li key={j} className="break-words pl-0.5">
                <Inline text={x} marked={marked} streaming={streaming && i === blocks.length - 1} />
              </li>
            ))}
          </ul>
        ),
      )}
      {marked && container && <VerifiedHints container={container} />}
    </div>
  )
}
