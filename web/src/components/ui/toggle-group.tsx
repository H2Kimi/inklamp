import * as React from "react"
import { type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { useObjectRef } from "react-aria/useObjectRef"
import { SelectionLabel, SlidingSelection } from "./tabs"
import {
  composeRenderProps,
  ToggleButtonGroup as ToggleGroupPrimitive,
  ToggleButton as TogglePrimitive,
  type ToggleButtonGroupProps,
  type ToggleButtonProps,
} from "react-aria-components"

import { toggleVariants } from "@/components/ui/toggle"

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    orientation?: "horizontal" | "vertical"
  }
>({
  size: "default",
  variant: "default",
  spacing: 2,
  orientation: "horizontal",
})

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 2,
  orientation = "horizontal",
  children,
  ref, render,
  ...props
}: Omit<ToggleButtonGroupProps, "children"> &
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    orientation?: "horizontal" | "vertical"
    children?: React.ReactNode
    ref?: React.Ref<HTMLDivElement>
  }) {
  const group = useObjectRef(ref)
  return (
    <ToggleGroupPrimitive
      ref={group}
      render={(attrs, state) => {
        const list = render ? render(attrs, state) : <div {...attrs} />
        return props.selectionMode === "multiple" ? list : (
          <SlidingSelection group={group} selection={state.state.selectedKeys.values().next().value ?? null}>
            {list}
          </SlidingSelection>
        )
      }}
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      orientation={orientation}
      style={
        { "--gap": `calc(var(--spacing) * ${spacing})` } as React.CSSProperties
      }
      className={cn(
        "group/toggle-group group/pill flex w-fit data-sliding:relative data-sliding:isolate data-sliding:z-10 flex-row items-center gap-(--gap) rounded-md data-[spacing=0]:data-[variant=outline]:shadow-xs data-vertical:flex-col data-vertical:items-stretch",
        className
      )}
      {...props}
    >
      <ToggleGroupContext.Provider
        value={{ variant, size, spacing, orientation }}
      >
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive>
  )
}

function ToggleGroupItem({
  className,
  children,
  variant = "default",
  size = "default",
  ...props
}: ToggleButtonProps & VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext)

  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      data-variant={context.variant || variant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      className={cn(
        "shrink-0 group-data-[spacing=0]/toggle-group:rounded-none group-data-[spacing=0]/toggle-group:px-2 group-data-[spacing=0]/toggle-group:shadow-none focus:z-10 focus-visible:z-10 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-end]:pr-1.5 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-start]:pl-1.5 group-data-horizontal/toggle-group:data-[spacing=0]:first:rounded-l-md group-data-vertical/toggle-group:data-[spacing=0]:first:rounded-t-md group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-md group-data-vertical/toggle-group:data-[spacing=0]:last:rounded-b-md data-[state=on]:bg-muted group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:border-l-0 group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:border-t-0 group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-l group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-t",
        toggleVariants({
          variant: context.variant || variant,
          size: context.size || size,
        }),
        "group-data-sliding/toggle-group:relative group-data-sliding/toggle-group:z-auto! group-data-sliding/toggle-group:transition-none data-[pill-paint=surface]:bg-transparent! data-[pill-paint=surface]:[--tw-shadow:0_0_#0000]! data-[pill-paint=surface]:not-data-[variant=outline]:not-focus-visible:border-transparent!",
        className
      )}
      {...props}
    >
      {composeRenderProps(children, value => <SelectionLabel>{value}</SelectionLabel>)}
    </TogglePrimitive>
  )
}

export { ToggleGroup, ToggleGroupItem }
