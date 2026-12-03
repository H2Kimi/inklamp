/**
 * shadcn 没有 Meter（只有 Progress，语义是「进度」）。「预计卷面分」「已花的占上限多少」是度量值，
 * 使用 React Aria 的 Meter 保留 role="meter" 及当前值、范围的读屏语义。
 */
import type * as React from "react"
import { cn } from "cn"
import { Meter as MeterPrimitive, type MeterProps } from "react-aria-components"

function Meter({
  className,
  children,
  size = "md",
  ...props
}: Omit<MeterProps, "children" | "className"> & {
  size?: "sm" | "md"
  className?: string
  /** 叠在轨道上的东西（目标刻度等） */
  children?: React.ReactNode
}) {
  return (
    <MeterPrimitive data-slot="meter" className={cn("w-full", className)} {...props}>
      {({ percentage }) => (
        <span
          data-slot="meter-track"
          className={cn("relative flex w-full items-center rounded-full bg-muted", size === "sm" ? "h-1" : "h-2")}
        >
          <span
            data-slot="meter-indicator"
            className="h-full rounded-full bg-primary transition-[width]"
            style={{ width: `${percentage}%` }}
          />
          {children}
        </span>
      )}
    </MeterPrimitive>
  )
}

export { Meter }
