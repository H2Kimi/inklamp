"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { useObjectRef } from "react-aria/useObjectRef"
import { animatePill, currentBox, EASE_STANDARD, motionMs, reducedMotion, type Box } from "../../lib/motion.ts"
import { parseHash } from "../../lib/router"
import {
  composeRenderProps,
  TabList as TabListPrimitive,
  TabPanel as TabPanelPrimitive,
  Tab as TabPrimitive,
  Tabs as TabsPrimitive,
} from "react-aria-components"

type Axis = "x" | "y"

function selectedItem(group: HTMLElement) {
  return group.querySelector<HTMLElement>(":scope > [data-selected]")
}

// 下划线的定位基准是标签的内边距盒，和原来的伪元素一致。
function surfaceBox(item: HTMLElement, line: boolean): Box {
  const box = currentBox(item)!
  if (!line) return box
  const lineStyle = getComputedStyle(item, "::after")
  return {
    left: box.left + item.clientLeft + parseFloat(lineStyle.left),
    top: box.top + item.clientTop + parseFloat(lineStyle.top),
    width: parseFloat(lineStyle.width),
    height: parseFloat(lineStyle.height),
  }
}

function surfacePaint(item: HTMLElement, line: boolean) {
  const style = getComputedStyle(item, line ? "::after" : undefined)
  return {
    backgroundColor: style.backgroundColor,
    borderColor: !line && item.matches(":focus-visible") ? "transparent" : style.borderColor,
    borderRadius: style.borderRadius,
    // 焦点环由真实按钮绘制。胶囊只取普通阴影，避免方向键切换时把环也带走。
    boxShadow: line ? "none" : item.hasAttribute("data-selection-pill") ? style.boxShadow :
      style.getPropertyValue("--tw-shadow") || style.boxShadow,
  }
}

function buttons(group: HTMLElement) {
  return Array.from(group.querySelectorAll<HTMLElement>(":scope > [role=tab], :scope > button"))
}

function place(el: HTMLElement, box: Box, parent: HTMLElement) {
  const origin = parent.getBoundingClientRect()
  Object.assign(el.style, {
    left: `${box.left - origin.left - parent.clientLeft + parent.scrollLeft}px`,
    top: `${box.top - origin.top - parent.clientTop + parent.scrollTop}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  })
}

// 优先采用标签直接拥有的面板。页头、表格筛选、复盘和资料页码把内容放在工具栏的同级。
function panelRegion(list: HTMLElement): { host: HTMLElement; panels: HTMLElement[] } | null {
  const tabs = list.closest<HTMLElement>('[data-slot="tabs"]')
  if (!tabs) return null
  const panel = tabs.querySelector<HTMLElement>(':scope > [role="tabpanel"]:not([inert])')
  if (panel) return { host: tabs, panels: [panel] }

  const bar = tabs.parentElement
  const host = bar?.parentElement
  if (!bar || !host) return null
  const siblings = Array.from(host.children).filter((el): el is HTMLElement =>
    el instanceof HTMLElement && !el.hasAttribute("data-panel-image"))
  if (host.tagName === "MAIN" && siblings[0] === bar) {
    const content = siblings.at(-1)
    return { host, panels: content && content !== bar ? [content] : [] }
  }
  const after = siblings.slice(siblings.indexOf(bar) + 1)
  const first = after[0]
  if (first?.matches('[data-slot="card-content"], [data-slot="table-container"]') ||
      first?.querySelector(':scope > [data-slot="table-container"]')) return { host, panels: [first] }
  if (bar.querySelector("h2") && first?.matches('[data-slot="card"], [data-slot="empty"]')) {
    return { host, panels: after.filter(el => el.matches('[data-slot="card"], [data-slot="empty"]')) }
  }
  return null
}

// 过渡层只画可见内容。真实控件一直保留原来的位置、焦点和事件处理。
function panelPicture(panel: HTMLElement, key: string) {
  const box = currentBox(panel)!
  const opacity = Number(getComputedStyle(panel).opacity)
  if (!box.width || !box.height || !opacity || box.top >= innerHeight || box.top + box.height <= 0) return null
  const copy = panel.cloneNode(true) as HTMLElement
  copy.inert = true
  copy.setAttribute("aria-hidden", "true")
  copy.dataset.panelImage = key
  const scrolls: [Element, number, number][] = []
  const remember = (source: Element, target: Element) => {
    target.removeAttribute("id")
    target.removeAttribute("name")
    target.removeAttribute("form")
    target.removeAttribute("autofocus")
    if (source.scrollTop || source.scrollLeft) scrolls.push([target, source.scrollLeft, source.scrollTop])
  }
  remember(panel, copy)
  const originals = panel.querySelectorAll("*")
  copy.querySelectorAll("*").forEach((el, i) => remember(originals[i], el))
  copy.querySelectorAll("iframe, object, embed, audio, video, script, style, link").forEach(el => el.remove())
  return { copy, box, opacity, scrolls }
}

function capturePanels(list: HTMLElement, key: React.Key | null) {
  const region = panelRegion(list)
  if (!region) return []
  const layers = region.host.querySelectorAll<HTMLElement>(":scope > [data-panel-image]")
  return [...region.panels, ...layers].map(el => panelPicture(el, el.dataset.panelImage ?? String(key))).filter(p => p !== null)
}

function mountPicture(picture: NonNullable<ReturnType<typeof panelPicture>>, host: HTMLElement) {
  const { copy, box, scrolls } = picture
  Object.assign(copy.style, { position: "absolute", zIndex: "1", pointerEvents: "none", margin: "0", transform: "none" })
  place(copy, box, host)
  host.append(copy)
  for (const [el, x, y] of scrolls) el.scrollTo(x, y)
  return copy
}

interface SelectionFrame {
  box: Box
  item: Box
  opacity: number
  paint: ReturnType<typeof surfacePaint>
  colors: Map<string, { color: string; opacity: number }>
  panels: ReturnType<typeof capturePanels>
  focus: boolean
}

interface SelectionProps {
  group: React.RefObject<HTMLDivElement | null>
  selection: React.Key | null
  line?: boolean
  tabs?: boolean
  children: React.ReactNode
}

type RouteFrame = { course: string; target: string; frame: SelectionFrame; pill: HTMLElement }
const routeFrames = new WeakMap<Element, RouteFrame>()

// React 的提交前快照也覆盖受控属性更新、非受控选择和键盘切换。
class SlidingSelection extends React.Component<SelectionProps> {
  pill: HTMLElement | null = null
  effects = new Set<Animation>()
  fadingLabels = new Set<HTMLElement>()
  disposePanels: (() => void) | null = null
  course: string | null = null
  observer: MutationObserver | null = null
  preference: MediaQueryList | null = null

  capture(key = this.props.selection): SelectionFrame | null {
    const group = this.props.group.current
    const item = group && selectedItem(group)
    if (!group || !item) return null
    const moving = this.pill?.isConnected ? this.pill : null
    return {
      box: currentBox(moving) ?? surfaceBox(item, !!this.props.line),
      item: currentBox(item)!,
      opacity: moving ? Number(getComputedStyle(moving).opacity) : 1,
      paint: surfacePaint(moving ?? item, !moving && !!this.props.line),
      colors: new Map(buttons(group).map((el, index) => {
        const style = getComputedStyle(el.querySelector(":scope > [data-selection-label]") ?? el)
        return [el.dataset.key ?? String(index), { color: style.color, opacity: Number(style.opacity) }]
      })),
      panels: this.props.tabs ? capturePanels(group, key) : [],
      focus: group.contains(document.activeElement),
    }
  }

  getSnapshotBeforeUpdate(previous: SelectionProps) {
    return previous.selection !== this.props.selection && previous.selection != null ? this.capture(previous.selection) : null
  }

  componentDidUpdate(previous: SelectionProps, _: unknown, frame: SelectionFrame | null) {
    if (!this.resumeRoute() && previous.selection !== this.props.selection) this.move(frame)
  }

  componentDidMount() {
    const group = this.props.group.current
    if (!group || !this.props.tabs) return
    const main = group.closest("main")
    const route = parseHash(location.hash)
    if (route.page !== "course" || !main?.firstElementChild?.contains(group) || !main.parentElement) return
    this.course = route.courseId
    this.resumeRoute()
  }

  resumeRoute() {
    if (!this.course) return false
    const group = this.props.group.current
    const host = group?.closest("main")?.parentElement
    if (!group || !host || !selectedItem(group)) return false
    const pending = routeFrames.get(host)
    if (pending?.course === this.course && pending.target === this.props.selection) {
      routeFrames.delete(host)
      this.pill = pending.pill
      this.move(pending.frame)
      if (pending.frame.focus && document.documentElement.dataset.modality === "keyboard") {
        selectedItem(group)?.focus({ preventScroll: true })
      }
      return true
    }
    return false
  }

  componentWillUnmount() {
    const group = this.props.group.current
    const parent = group?.closest("main")?.parentElement
    if (this.course && parent) {
      const route = parseHash(location.hash)
      if (route.page === "course" && route.courseId === this.course && route.tab !== this.props.selection &&
          group?.querySelector(`[data-key="${route.tab}"]`)) {
        const frame = this.capture()
        if (frame) {
          const handoff = { course: this.course, target: route.tab, frame, pill: this.pill ?? document.createElement("span") }
          routeFrames.set(parent, handoff)
          // 只交给本次重挂的课程页头。连续离开课程时不保留旧画面。
          requestAnimationFrame(() => { if (routeFrames.get(parent) === handoff) routeFrames.delete(parent) })
        }
      }
    }
    this.stop()
  }

  stop = () => {
    window.removeEventListener("resize", this.stop)
    window.removeEventListener("beforeprint", this.stop)
    this.preference?.removeEventListener("change", this.stop)
    this.preference = null
    this.observer?.disconnect()
    this.observer = null
    for (const effect of this.effects) {
      effect.onfinish = null
      effect.cancel()
    }
    this.effects.clear()
    for (const label of this.fadingLabels) label.style.removeProperty("color")
    this.fadingLabels.clear()
    this.disposePanels?.()
    this.disposePanels = null
    this.clearPill()
  }

  clearPill() {
    const group = this.pill?.parentElement
    this.pill?.remove()
    if (group) {
      const target = group.querySelector<HTMLElement>("[data-pill-paint]")
      target?.removeAttribute("data-pill-paint")
      // 先恢复按钮的原生底色，再恢复悬停过渡，避免交接时又从透明开始。
      target?.getBoundingClientRect()
      delete group.dataset.sliding
    }
  }

  play(el: HTMLElement, frames: Keyframe[], duration: number, done?: () => void) {
    const a = el.animate(frames, { duration })
    this.track(a, done)
    return a
  }

  track(a: Animation, done?: () => void) {
    this.effects.add(a)
    a.onfinish = () => {
      this.effects.delete(a)
      done?.()
      if (!this.effects.size) this.stop()
    }
  }

  move(frame: SelectionFrame | null) {
    this.stop()
    const group = this.props.group.current
    const target = group && selectedItem(group)
    if (!frame || !group || !target || !target.animate) return
    const axis: Axis = group.dataset.orientation === "vertical" ? "y" : "x"
    const line = !!this.props.line
    const dest = surfaceBox(target, line)
    if (!dest.width || !dest.height || !frame.box.width || !frame.box.height) return
    const reduced = reducedMotion()
    const ms = motionMs("pill")
    const pill = this.pill ??= document.createElement("span")
    group.dataset.sliding = ""
    const skin = getComputedStyle(target, line ? "::after" : undefined)
    const paint = surfacePaint(target, line)
    pill.dataset.selectionPill = ""
    pill.setAttribute("aria-hidden", "true")
    pill.className = "pointer-events-none absolute z-[1] box-border"
    Object.assign(pill.style, {
      border: !line && target.dataset.variant !== "outline" && !target.matches(":focus-visible") ? skin.border : "none",
      ...paint,
    })
    // 插在按钮之间，首尾的边框和圆角仍由原来的首项、末项决定。
    group.lastElementChild?.before(pill)
    target.dataset.pillPaint = line ? "line" : "surface"
    for (const [index, el] of buttons(group).entries()) {
      const color = getComputedStyle(el).color
      const from = frame.colors.get(el.dataset.key ?? String(index))
      if (!from) continue
      const label = el.querySelector<HTMLElement>(":scope > [data-selection-label]")
      if (reduced && label) {
        if (from.color !== color) {
          label.style.color = from.color
          this.fadingLabels.add(label)
          this.play(label, [{ opacity: from.opacity, easing: EASE_STANDARD }, { opacity: 0 }], ms / 2, () => {
            label.style.removeProperty("color")
            this.fadingLabels.delete(label)
            this.play(label, [{ opacity: 0, easing: EASE_STANDARD }, { opacity: 1 }], ms / 2)
          })
        } else if (from.opacity < 1) this.play(label, [{ opacity: from.opacity, easing: EASE_STANDARD }, { opacity: 1 }], ms)
      } else if (!reduced && from.color !== color) this.play(el, [{ color: from.color, easing: EASE_STANDARD }, { color }], ms)
    }
    const finish = () => this.clearPill()
    if (reduced) {
      place(pill, frame.box, group)
      Object.assign(pill.style, frame.paint)
      this.play(pill, [{ opacity: frame.opacity, easing: EASE_STANDARD }, { opacity: 0 }], ms / 2, () => {
        Object.assign(pill.style, paint)
        place(pill, dest, group)
        this.play(pill, [{ opacity: 0, easing: EASE_STANDARD }, { opacity: 1 }], ms / 2, finish)
      })
    } else {
      if ((Object.keys(paint) as (keyof typeof paint)[]).some(key => frame.paint[key] !== paint[key])) {
        this.play(pill, [{ ...frame.paint, easing: EASE_STANDARD }, paint], ms)
      }
      const fly = (from: Box, to: Box, along: Axis, duration: number, done: () => void) => {
        place(pill, to, group)
        animatePill(pill, from, { axis: along, duration })
        const flight = pill.getAnimations().find(a => a.id === "pill" && a.playState !== "finished")
        if (flight) this.track(flight, done)
        else done()
      }
      const row = frame.box.top + (frame.box.height - dest.height) / 2
      const dy = Math.abs(dest.top - row)
      if (axis === "x" && dy > 1 && getComputedStyle(group).flexWrap !== "nowrap") {
        // 换行的母题按钮先沿原行移动，再沿目标列落位，始终只移动这一个胶囊。
        const corner = { ...dest, top: row }
        const dx = Math.abs(frame.box.left - dest.left)
        const first = ms * dx / (dx + dy)
        fly(frame.box, corner, "x", first, () => fly(corner, dest, "y", ms - first, finish))
      } else fly(frame.box, dest, axis, ms, finish)
    }
    if (this.props.tabs) this.movePanels(group, target, frame, axis, reduced, ms)
    if (this.effects.size) {
      window.addEventListener("resize", this.stop)
      window.addEventListener("beforeprint", this.stop)
      this.preference = window.matchMedia("(prefers-reduced-motion: reduce)")
      this.preference.addEventListener("change", this.stop)
    } else this.stop()
  }

  movePanels(group: HTMLElement, target: HTMLElement, frame: SelectionFrame, axis: Axis, reduced: boolean, ms: number) {
    const region = panelRegion(group)
    if (!region) return
    const { host } = region
    const position = host.style.position
    if (getComputedStyle(host).position === "static") host.style.position = "relative"
    const restore = new Map<HTMLElement, () => void>()
    const interact = (event: Event) => {
      for (const [panel, reveal] of restore) if (event.target instanceof Node && panel.contains(event.target)) reveal()
    }
    const events = ["pointerdown", "keydown", "click", "focusin", "input", "scroll"]
    events.forEach(type => host.addEventListener(type, interact, true))
    this.disposePanels = () => {
      events.forEach(type => host.removeEventListener(type, interact, true))
      restore.forEach(reveal => reveal())
      frame.panels.forEach(({ copy }) => copy.remove())
      host.style.position = position
    }
    const returning = frame.panels.filter(({ copy }) => copy.dataset.panelImage === String(this.props.selection))
    for (const snapshot of frame.panels) {
      if (returning.includes(snapshot)) continue
      const copy = mountPicture(snapshot, host)
      copy.dataset.panelExit = ""
      this.play(copy, [{ opacity: snapshot.opacity, easing: EASE_STANDARD }, { opacity: 0 }], reduced ? ms : ms * .3, () => copy.remove())
    }
    const end = currentBox(target)!
    const offset = 8 * Math.sign(axis === "x" ? end.left - frame.item.left : end.top - frame.item.top)
    const start = reduced ? { opacity: 0 } : { opacity: 0, transform: `translate${axis.toUpperCase()}(${offset}px)` }
    const finish = reduced ? { opacity: 1 } : { opacity: 1, transform: "none" }
    const seen = new Set<HTMLElement>()
    const started = performance.now()
    const enter = () => {
      for (const [el, reveal] of restore) if (!el.isConnected) reveal()
      for (const [index, el] of (panelRegion(group)?.panels ?? []).entries()) {
        if (seen.has(el)) continue
        seen.add(el)
        const previous = returning[index]
        const rect = currentBox(el)!
        const resume = previous && { opacity: previous.opacity, ...(reduced ? {} : {
          transform: `translate(${previous.box.left - rect.left}px, ${previous.box.top - rect.top}px)`,
        }) }
        const frames = resume ? [{ ...resume, easing: EASE_STANDARD }, finish] :
          [start, { ...start, offset: reduced ? 0 : .5, easing: EASE_STANDARD }, finish]
        const picture = !reduced && panelPicture(el, String(this.props.selection))
        // 屏幕外的面板直接落位，滚动进来时热区也始终贴着真实内容。
        if (!reduced && !picture) continue
        let visual = el
        if (picture) {
          visual = mountPicture(picture, host)
          const opacity = el.style.opacity
          el.style.opacity = "0"
          restore.set(el, () => {
            picture.copy.remove()
            el.style.opacity = opacity
            restore.delete(el)
          })
        }
        const a = this.play(visual, frames, ms, restore.get(el))
        a.currentTime = performance.now() - started
      }
    }
    enter()
    // 路由按需载入，真正的页面可能在加载提示之后才挂载。
    if (this.course) {
      this.observer = new MutationObserver(enter)
      this.observer.observe(host, { childList: true })
    }
  }

  render() { return this.props.children }
}

function SelectionLabel({ children }: { children: React.ReactNode }) {
  // 移动层盖过按钮底色，文字仍画在胶囊上面。静止时这个元素不生成布局盒。
  return <span data-selection-label="" className="contents group-data-sliding/pill:relative group-data-sliding/pill:z-[2] group-data-sliding/pill:inline-flex group-data-sliding/pill:items-center group-data-sliding/pill:gap-[inherit]">{children}</span>
}

function Tabs({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive>) {
  return (
    <TabsPrimitive
      data-slot="tabs"
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className
      )}
      {...props}
    />
  )
}

const tabsListVariants = cva(
  "group/tabs-list group/pill inline-flex data-sliding:relative data-sliding:isolate data-sliding:z-10 w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-9 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function TabsList({
  className,
  variant = "default",
  ref, render,
  ...props
}: React.ComponentProps<typeof TabListPrimitive> &
  VariantProps<typeof tabsListVariants>) {
  const group = useObjectRef(ref)
  return (
    <TabListPrimitive
      ref={group}
      render={(attrs, state) => (
        <SlidingSelection group={group} selection={state.state.selectedKey} line={variant === "line"} tabs>
          {render ? render(attrs, state) : <div {...attrs} />}
        </SlidingSelection>
      )}
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

function TabsTrigger({
  className, children,
  ...props
}: React.ComponentProps<typeof TabPrimitive>) {
  return (
    <TabPrimitive
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 cursor-default items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-selected:shadow-sm group-data-[variant=line]/tabs-list:data-selected:shadow-none group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-selected:bg-transparent dark:group-data-[variant=line]/tabs-list:data-selected:border-transparent dark:group-data-[variant=line]/tabs-list:data-selected:bg-transparent",
        "data-selected:bg-background data-selected:text-foreground dark:data-selected:border-input dark:data-selected:bg-input/30 dark:data-selected:text-foreground",
        "group-data-sliding/tabs-list:transition-none group-data-sliding/tabs-list:after:transition-none data-[pill-paint=surface]:bg-transparent! data-[pill-paint=surface]:[--tw-shadow:0_0_#0000]! data-[pill-paint=surface]:not-focus-visible:border-transparent! data-[pill-paint=line]:after:invisible",
        "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-selected:after:opacity-100",
        className
      )}
      {...props}
    >
      {composeRenderProps(children, value => <SelectionLabel>{value}</SelectionLabel>)}
    </TabPrimitive>
  )
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabPanelPrimitive>) {
  return (
    <TabPanelPrimitive
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants, SlidingSelection, SelectionLabel }
