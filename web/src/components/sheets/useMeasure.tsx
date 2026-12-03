/**
 * 量块高度：在看不见的地方按栏宽排一遍（和纸上同一套样式），读出每块的高度（px）。
 */
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'

export interface MeasureItem {
  key: string
  node: ReactNode
}

interface Measured {
  heights: Map<string, number>
  /** 量的是哪一组块、什么字号：和现在要的不一样就是旧结果 */
  items: MeasureItem[]
  fontPx: number | undefined
}

/**
 * 在看不见的地方按 widthMm 的栏宽、fontPx 的基准字号（块里用 em 的尺寸跟着它）排一遍，量出每块的高度（px）。
 * 字体、公式字体晚到时自动重量。还没量好、或者量的是旧字号时 heights 为 null。
 */
export function useMeasure(items: MeasureItem[], widthMm: number, fontPx?: number): { heights: Map<string, number> | null; node: ReactNode } {
  const ref = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState<Measured | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let raf = 0
    let alive = true
    const read = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (!alive) return
        const m = new Map<string, number>()
        for (const c of Array.from(el.children) as HTMLElement[]) {
          const k = c.dataset.mkey
          if (k) m.set(k, c.getBoundingClientRect().height)
        }
        setMeasured((prev) => (prev && prev.items === items && prev.fontPx === fontPx && sameHeights(prev.heights, m) ? prev : { heights: m, items, fontPx }))
      })
    }
    read()
    const ro = new ResizeObserver(read)
    for (const c of Array.from(el.children)) ro.observe(c)
    void document.fonts?.ready.then(read)
    return () => {
      alive = false
      ro.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [items, widthMm, fontPx])
  // 打印预览也会触发 ResizeObserver。测量层一直隐身在纸外，才能按真实高度分页。
  const node = (
    <div
      ref={ref}
      aria-hidden
      data-theme="light"
      className="sheet-type light pointer-events-none fixed top-0 left-[-10000px] font-serif text-[#111]"
      style={{ width: `${widthMm}mm`, visibility: 'hidden', ...(fontPx ? { fontSize: `${fontPx}px` } : {}) }}
    >
      {items.map((i) => (
        <div key={i.key} data-mkey={i.key} className="flow-root">
          {i.node}
        </div>
      ))}
    </div>
  )
  const current = measured && measured.items === items && measured.fontPx === fontPx ? measured.heights : null
  return { heights: current, node }
}

function sameHeights(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false
  for (const [k, v] of a) if (Math.abs((b.get(k) ?? -1) - v) > 0.5) return false
  return true
}
