/**
 * 打印版共用：A4 纸（210 × 297 mm）、打印样式、量块高度。
 * 做法：每个块先在看不见的地方按栏宽排一遍量出高度（Measure），再用 layout.ts 分栏、分页，最后按页画出来。
 * 屏幕预览和打印用的是同一套尺寸（mm），所以预览里放得下的，打出来也放得下。
 */
import { type ReactNode, useId } from 'react'
import { Label } from '../ui/label'
import { Switch } from '../ui/switch'
import { PAGE } from './layout'

/** 打印样式：A4、无页边距（页边距画在纸里）、去掉页面最小宽度；纸上的公式紧凑一些 */
const PRINT_CSS = `
.sheet-type .katex { font-size: 1em; }
.sheet-type .katex-display { margin: 0.2em 0; }
.sheet-type .katex-display > .katex { text-align: left; padding-left: 0.6em; }
@media print {
  @page { size: A4; margin: 0; }
  html, body { min-width: 0 !important; background: #fff !important; }
  .sheet-stage { background: none !important; padding: 0 !important; gap: 0 !important; border-radius: 0 !important; }
  .sheet-page { box-shadow: none !important; margin: 0 !important; break-after: page; }
  .sheet-page:last-child { break-after: auto; }
}
`

export function PrintStyles() {
  return <style>{PRINT_CSS}</style>
}

export function PrintOption({ isSelected, onChange, children }: { isSelected: boolean; onChange: (value: boolean) => void; children: string }) {
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <Switch id={id} isSelected={isSelected} onChange={onChange} />
      <Label htmlFor={id} className="font-normal">{children}</Label>
    </div>
  )
}

/** 纸的灰底舞台（屏幕上）；打印时去掉 */
export function Stage({ children }: { children: ReactNode }) {
  return (
    <div className="sheet-stage flex flex-col items-center gap-6 rounded-3xl bg-muted/70 py-8 print:block">
      <PrintStyles />
      {children}
    </div>
  )
}

/** 一张 A4（浅色，不跟深色模式走）；padding 是页边距（mm） */
export function Page({ children, pad, footer }: { children: ReactNode; pad: { t: number; r: number; b: number; l: number }; footer?: ReactNode }) {
  return (
    <section
      data-theme="light"
      className="sheet-page sheet-type light relative flex-none overflow-hidden bg-white font-serif text-[#111] shadow-sm"
      style={{ width: `${PAGE.w}mm`, height: `${PAGE.h}mm`, padding: `${pad.t}mm ${pad.r}mm ${pad.b}mm ${pad.l}mm` }}
    >
      {children}
      {footer && (
        <div className="absolute inset-x-0 font-sans text-[9px] text-muted-foreground tabular-nums" style={{ bottom: `${Math.max(3, pad.b - 7)}mm`, paddingLeft: `${pad.l}mm`, paddingRight: `${pad.r}mm` }}>
          {footer}
        </div>
      )}
    </section>
  )
}

/** 页面里的一栏：固定宽度，块按顺序往下排 */
export function Column({ widthMm, children }: { widthMm: number; children: ReactNode }) {
  return (
    <div className="flex-none" style={{ width: `${widthMm}mm` }}>
      {children}
    </div>
  )
}
