import 'katex/contrib/copy-tex'
import { lazy, Suspense, useMemo } from 'react'
import { renderRich } from './rich-html.ts'
import '../components/plot/fence.css'

const Plot = lazy(() => import('../components/plot/Plot.tsx'))
const plotBlock = /^```plot[ \t]*\r?\n(\{"plotVersion":1,[^\n]+\})\r?\n```[ \t]*$/gm

/** 文本里 $…$ / $$…$$ 渲染为公式，==…== 渲染为高亮，**…** 渲染为加粗。 */
export function Rich({ children, className, as: Tag = 'span' }: { children: string; className?: string; as?: 'span' | 'div' | 'p' }) {
  const parts = useMemo(() => {
    // 课堂先按行拆段。其他富文本入口直接传完整围栏。
    if (children.startsWith('{"plotVersion":1,')) return ['', children, '']
    const pieces = children.includes('```plot') ? children.split(plotBlock) : [children]
    return pieces.map((s, i) => i % 2 ? s : renderRich(s))
  }, [children])
  if (children === '```plot') return <span className="rich-plot-open">{children}</span>
  if (children === '```') return <span className="rich-code-fence">{children}</span>
  if (parts.length === 1) return <Tag className={className} dangerouslySetInnerHTML={{ __html: parts[0] }} />
  return <Tag className={className} data-plot-slot="">{parts.map((s, i) => i % 2 ?
    <Suspense key={i} fallback={null}><Plot payload={s}/></Suspense> :
    s && <span key={i} dangerouslySetInnerHTML={{ __html: s }}/>)}</Tag>
}
