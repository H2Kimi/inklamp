import { ArrowRotateLeft } from '@gravity-ui/icons'
import { Component, createRef, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { setLessonWanted, type LessonSyllabusPayload, type LessonView, type MemPayload } from '../../api/lesson'
import type { CourseRoute, RouteItem, RouteLesson } from '../../api/plan'
import { currentBox, EASE_STANDARD, flip, motionMs, reducedMotion, type Box } from '../../lib/motion'
import { notifyError } from '../../lib/notify'
import { link, navigate } from '../../lib/router'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { Meter } from '../ui/meter'
import { Spinner } from '../ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { problemOf } from './labels'
import { RouteLessonRow } from './RouteLessonRow'

const VIEW_KEY = 'ecw.syllabus.view'
type View = 'route' | 'chapter'
const initialView = (): View => {
  try { return localStorage.getItem(VIEW_KEY) === 'chapter' ? 'chapter' : 'route' } catch { return 'route' }
}
const duration = (min: number) => min < 60 ? `${min} 分钟` : [`${Math.floor(min / 60)} 小时`, min % 60 ? `${min % 60} 分钟` : ''].filter(Boolean).join(' ')
const dayName = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`

function dateLabel(route: CourseRoute, date: string, short = false) {
  const name = dayName(date)
  if (date === route.examDate) return short ? '考前' : `${name} 考前`
  if (date === route.today) return (route.days[0]?.items[0]?.start ?? '') >= '18:00' ? '今晚' : '今天'
  if (route.today && Date.parse(date) - Date.parse(route.today) === 86400000) return short ? '明天' : `明天 ${name}`
  return name
}

type RouteVisual = { key: string; row: boolean; node: HTMLElement }
type Point = Pick<Box, 'left' | 'top'>
type PositionedVisual = RouteVisual & { box: Box; alpha: number; base?: Point }
const routeItems = '[data-flip], [data-route-label]'

// 只在重排时取一份画面。交互仍由正常布局里的按钮负责，副本不占热区、焦点或读屏位置。
function copyVisual(el: HTMLElement) {
  const copy = el.cloneNode(true) as HTMLElement
  for (const node of [copy, ...copy.querySelectorAll('[id], [aria-labelledby], [aria-describedby]')]) {
    node.removeAttribute('id')
    node.removeAttribute('aria-labelledby')
    node.removeAttribute('aria-describedby')
  }
  copy.removeAttribute('data-flip')
  copy.removeAttribute('data-route-label')
  copy.removeAttribute('data-lesson')
  copy.style.margin = '0'
  // 副本不接收指针。在起点保留当时的悬停底色和菜单显隐；焦点框跟随真实控件。
  if (el.matches(':hover, :focus-within')) {
    const children = [copy, ...copy.querySelectorAll<HTMLElement>('*')]
    for (const [i, source] of [el, ...el.querySelectorAll('*')].entries()) {
      if (!source.matches(':hover, :focus, [class*="group-hover/row"], [class*="group-focus-within/row"]')) continue
      const style = getComputedStyle(source)
      for (const prop of ['background-color', 'color', 'visibility', 'opacity', 'border-color']) {
        children[i].style.setProperty(prop, style.getPropertyValue(prop))
      }
    }
  }
  return copy
}

function readList(scroll: HTMLElement): PositionedVisual[] {
  const seen = new Map<string, number>()
  return [...scroll.querySelectorAll<HTMLElement>(routeItems)].map(el => {
    const row = el.hasAttribute('data-flip')
    const id = row ? el.dataset.flip! : el.dataset.routeLabel!
    // 学过一点的课可能分两天学不同考点。章节里的同一课接第一行，其余按出现次序匹配。
    const count = seen.get(id) ?? 0
    seen.set(id, count + 1)
    return { key: JSON.stringify([row, id, count]), row, box: currentBox(el)!, node: copyVisual(el), alpha: 1 }
  })
}

function samePlace(a: Box, b: Box) {
  return Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5
}

function fade(el: HTMLElement, from: number, to: number, ms: number, delay = 0) {
  el.style.opacity = String(to)
  if (from !== to) el.animate([{ opacity: from }, { opacity: to }], { duration: ms, delay, easing: EASE_STANDARD, fill: 'backwards' })
}

type ListProps = {
  route: CourseRoute
  syllabus: LessonSyllabusPayload['syllabus']
  view: View
  busy: boolean
  children: ReactNode
}
type RowFocus = { lesson: string; control: string }
type ListSnapshot = {
  items: PositionedVisual[]
  focus: RowFocus | null
  hits: Map<string, Box[]>
  width: number
  height: number
}

function controls(scroll: HTMLElement) {
  return [...scroll.querySelectorAll<HTMLElement>('[data-flip] [data-route-control], a[data-flip]')].map(el => ({
    el, key: JSON.stringify([el.closest<HTMLElement>('[data-flip]')!.dataset.flip, el.dataset.routeControl]),
    box: currentBox(el)!,
  }))
}

function keepInView(scroll: HTMLElement, row: Element | null) {
  const active = currentBox(row)
  if (!active) return
  const box = currentBox(scroll)!
  const offset = active.top - box.top
  scroll.scrollTop += offset < 0 || active.height > box.height ? offset : Math.max(0, offset + active.height - box.height)
}

// 父页面刷新进度也会直接换 props。提交前读当前帧，提交后、浏览器绘制前量新布局。
class RouteList extends Component<ListProps, object, ListSnapshot | null> {
  private scroll = createRef<HTMLDivElement>()
  private layer = createRef<HTMLDivElement>()
  private painted: RouteVisual[] = []
  private resize?: ResizeObserver
  private preference?: MediaQueryList
  private size?: { w: number; h: number }
  private actionLesson?: string
  private pendingFocus: RowFocus | null = null
  private ring?: HTMLElement
  private pins: HTMLElement[] = []

  rememberAction(lesson: string) {
    this.actionLesson = lesson
    const active = document.activeElement?.closest<HTMLElement>('[data-route-control]')
    this.pendingFocus = document.documentElement.dataset.modality === 'keyboard' ?
      { lesson, control: active?.dataset.routeControl ?? 'menu' } : null
  }

  componentDidMount() {
    const scroll = this.scroll.current!
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => {
        if (this.size && (this.size.w !== scroll.clientWidth || this.size.h !== scroll.clientHeight)) this.clear()
      })
      this.resize.observe(scroll)
    }
    window.addEventListener('resize', this.endMotion)
    this.preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    this.preference.addEventListener('change', this.endMotion)
  }

  componentWillUnmount() {
    this.resize?.disconnect()
    window.removeEventListener('resize', this.endMotion)
    this.preference?.removeEventListener('change', this.endMotion)
    this.clear()
  }

  private endMotion = () => { if (this.painted.length) this.clear() }

  private showFocus = () => {
    this.ring?.remove()
    const target = document.activeElement
    if (!this.painted.length || !target?.matches(':focus-visible') || !this.scroll.current!.contains(target)) return
    const layer = this.layer.current!
    const origin = currentBox(layer)!, box = currentBox(target)!
    const style = getComputedStyle(target)
    this.ring = layer.appendChild(document.createElement('div'))
    Object.assign(this.ring.style, {
      position: 'absolute', zIndex: '2', left: `${box.left - origin.left}px`, top: `${box.top - origin.top}px`,
      width: `${box.width}px`, height: `${box.height}px`, borderRadius: style.borderRadius,
      boxShadow: style.boxShadow, outline: style.outline, outlineOffset: style.outlineOffset,
    })
  }

  private clear() {
    const layer = this.layer.current!
    this.painted = []
    this.size = undefined
    this.ring = undefined
    for (const pin of this.pins) pin.style.removeProperty('--route-hit-offset')
    // 先在没有按钮过渡的情况下复位，再恢复按钮原有的悬停、按下样式。
    if (this.pins.length) currentBox(this.pins[0])
    this.pins = []
    for (const el of this.scroll.current!.querySelectorAll('[data-route-hit]')) el.removeAttribute('data-route-hit')
    for (const el of this.scroll.current!.querySelectorAll('[data-route-new-control]')) el.removeAttribute('data-route-new-control')
    for (const a of layer.getAnimations?.({ subtree: true }) ?? []) a.cancel()
    layer.replaceChildren()
    layer.style.height = ''
    this.scroll.current!.removeAttribute('data-route-playing')
  }

  getSnapshotBeforeUpdate(prev: ListProps): ListSnapshot | null {
    if (prev.view === this.props.view && prev.route === this.props.route && prev.syllabus === this.props.syllabus) return null
    const scroll = this.scroll.current!
    const active = document.activeElement?.closest<HTMLElement>('[data-route-control]')
    const lesson = active?.closest<HTMLElement>('[data-lesson]')?.dataset.lesson
    const focus = lesson && active && scroll.contains(active) ? { lesson, control: active.dataset.routeControl! } : null
    const origin = currentBox(this.layer.current)!
    const items = this.painted.length ? this.painted.map(item => {
      const paint = item.node.parentElement!
      const track = paint.parentElement!
      const base = { left: origin.left + parseFloat(track.style.left), top: origin.top + parseFloat(track.style.top) }
      return { ...item, box: currentBox(item.node)!, base, alpha: Number(getComputedStyle(paint).opacity) * Number(getComputedStyle(track).opacity) }
    }) : readList(scroll)
    const hits = new Map<string, Box[]>()
    for (const { key, box } of controls(scroll)) {
      const boxes = hits.get(key) ?? []
      boxes.push(box)
      hits.set(key, boxes)
    }
    return { items, hits, focus, width: scroll.clientWidth, height: scroll.clientHeight }
  }

  componentDidUpdate(prev: ListProps, _state: object, snapshot: ListSnapshot | null) {
    const scroll = this.scroll.current!
    if (snapshot) this.clear()
    const selected = scroll.querySelector('[aria-current="true"]')?.closest<HTMLElement>('[data-lesson]')
    if (prev.view !== this.props.view) keepInView(scroll, selected ?? null)
    // 保存期间原按钮可能暂时禁用，跨组时还会重建。仅在焦点丢失时送回同一课。
    const completed = !this.props.busy && (prev.busy || snapshot !== null)
    const actionFocus = completed && document.documentElement.dataset.modality === 'keyboard' ? this.pendingFocus : null
    const lead = (prev.view === this.props.view ? this.actionLesson : undefined) ?? selected?.dataset.lesson
    if (completed) { this.pendingFocus = null; this.actionLesson = undefined }
    const focus = snapshot?.focus ?? actionFocus
    if (focus && document.activeElement === document.body) {
      const { lesson, control } = focus
      const row = scroll.querySelector(`[data-lesson="${CSS.escape(lesson)}"]`)
      const target = row?.querySelector<HTMLElement>(`[data-route-control="${CSS.escape(control)}"]`) ??
        row?.querySelector<HTMLElement>('[data-route-control="menu"]')
      target?.focus({ preventScroll: true })
      if (actionFocus && row) keepInView(scroll, row)
    }
    if (snapshot && snapshot.width === scroll.clientWidth && snapshot.height === scroll.clientHeight) {
      this.play(snapshot, readList(scroll), lead)
    }
  }

  private play(snapshot: ListSnapshot, after: PositionedVisual[], lead?: string) {
    const scroll = this.scroll.current!
    const layer = this.layer.current!
    if (!layer.animate) return
    const reduced = reducedMotion()
    const ms = motionMs(reduced ? 'fade' : 'list')
    scroll.setAttribute('data-route-playing', '')
    // 两次提交之间滚动可能被夹到新边界。两端都按此刻的层原点放置，随后随容器一起滚。
    const origin = currentBox(layer)!
    layer.style.height = `${scroll.scrollHeight}px`
    // 从原排版坐标取字形，接管时沿用这份坐标。分数像素的位移交给变换，避免文字重绘时抖动。
    const offset = (track: HTMLElement, base: Point, to: Point) => {
      const x = to.left - base.left, y = to.top - base.top
      track.style.translate = x || y ? `${x}px ${y}px` : 'none'
    }
    const trackAt = (box: Box, base: Point = box) => {
      const track = layer.appendChild(document.createElement('div'))
      Object.assign(track.style, {
        isolation: 'isolate', position: 'absolute', top: `${base.top - origin.top}px`, left: `${base.left - origin.left}px`,
        width: `${box.width}px`, height: `${box.height}px`,
      })
      offset(track, base, box)
      return track
    }
    const paint = (track: HTMLElement, item: PositionedVisual, from: number, to: number, duration: number, delay = 0) => {
      const wrapper = track.appendChild(document.createElement('div'))
      // 同轨两份内容相加，同位置的笔画在交接时保持原来的浓度。
      wrapper.style.cssText = 'position:absolute;inset:0 0 auto;mix-blend-mode:plus-lighter'
      if (item.row) wrapper.style.backgroundColor = 'var(--card)'
      wrapper.appendChild(item.node)
      this.painted.push({ key: item.key, row: item.row, node: item.node })
      fade(wrapper, from, to, duration, delay)
    }
    const remaining = new Set(snapshot.items)
    const starts = new Map<string, PositionedVisual[]>()
    for (const item of snapshot.items) {
      const list = starts.get(item.key) ?? []
      list.push(item)
      starts.set(item.key, list)
    }
    // 相向的课会短暂重叠。被操作的课画在最前，其余保留当前的前后顺序。
    const order = new Map([...starts.keys()].map((key, i) => [key, i]))
    const leadKey = JSON.stringify([true, lead, 0])
    const rank = (key: string) => key === leadKey ? order.size + 1 : order.get(key) ?? order.size
    const tracks = after.toSorted((a, b) => rank(a.key) - rank(b.key)).map(end => {
      const startsHere = (starts.get(end.key) ?? []).filter(s =>
        (end.row && !reduced) || (samePlace(s.box, end.box) && s.node.isEqualNode(end.node)))
      for (const s of startsHere) remaining.delete(s)
      const start = end.row && !reduced && startsHere.length ? startsHere[0].box : end.box
      const base = startsHere[0]?.base ?? start
      const track = trackAt({ ...end.box, left: start.left, top: start.top }, base)
      if (end.row && startsHere.length) track.dataset.routeTrack = end.key
      return { track, base, end, startsHere }
    })
    flip(layer, () => {
      for (const { track, base, end, startsHere } of tracks) {
        offset(track, base, end.box)
        if (end.row) track.dataset.routeTrack = end.key
        const same = startsHere.find(s => s.node.isEqualNode(end.node))
        // 同一课只走一条平移轨迹；两种视图不同的课号旁标记在这条轨迹内交接。
        for (const s of startsHere) if (s !== same && s.alpha > 0) paint(track, s, s.alpha, 0, ms)
        const newLabel = !end.row && !startsHere.length && !reduced
        const entersWithFlip = end.row && !startsHere.length && !reduced
        paint(track, end, entersWithFlip ? 1 : same?.alpha ?? 0, 1, newLabel ? ms * 0.5 : ms, newLabel ? ms * 0.5 : 0)
      }
      for (const s of remaining) if (s.alpha > 0) paint(trackAt(s.box, s.base), s, s.alpha, 0, reduced ? ms : ms * 0.3)
    }, { attribute: 'data-route-track', translateOnly: true, duration: ms, easing: EASE_STANDARD })
    const animations = layer.getAnimations({ subtree: true })
    if (!animations.length) { this.clear(); return }
    // 热区停在操作前的位置。常量变换不插值，取消时直接交还给正常布局。
    const bottom = origin.top + layer.offsetHeight
    const rowOffsets = new Map<Element, { x: number; y: number }>()
    for (const { el, key, box } of controls(scroll)) {
      const row = el.closest('[data-flip]')!
      const old = snapshot.hits.get(key)?.shift()
      let offset = rowOffsets.get(row)
      if (old) {
        row.setAttribute('data-route-hit', '')
        offset = { x: old.left - box.left, y: old.top - box.top }
        if (el.dataset.routeControl === 'open') rowOffsets.set(row, offset)
      } else if (offset) {
        // 同一课新出现的「要学」跟自己的课留在一起，优先让原有控件接收点击。
        el.setAttribute('data-route-new-control', '')
      }
      if (!offset || (Math.abs(offset.x) < 0.5 && Math.abs(offset.y) < 0.5) || box.top + offset.y + box.height > bottom) continue
      el.style.setProperty('--route-hit-offset', `${offset.x}px ${offset.y}px`)
      this.pins.push(el)
    }
    this.size = { w: scroll.clientWidth, h: scroll.clientHeight }
    this.showFocus()
    const painted = this.painted
    void Promise.allSettled(animations.map(a => a.finished)).then(() => { if (this.painted === painted) this.clear() })
  }

  render() {
    return <div ref={this.scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3" data-route-scroll
      onFocusCapture={this.showFocus} onBlurCapture={() => this.ring?.remove()}>
      {this.props.children}
      <div ref={this.layer} aria-hidden="true" inert className="pointer-events-none absolute inset-x-0 top-0 z-10 overflow-clip" />
    </div>
  }
}

function Account({ route }: { route: CourseRoute }) {
  const a = route.account
  if (!a) return null
  const selected = route.lessons.filter(l => l.placement === 'scheduled' || l.placement === 'partial').length
  const done = route.lessons.filter(l => l.placement === 'done').length
  const held = route.lessons.filter(l => l.placement === 'held').length
  const score = a.selectedScore + a.heldScore
  return <div data-route-label="account" className="mx-1 rounded-lg bg-muted/75 px-3 py-2.5 text-xs leading-[1.6] tabular-nums">
    <p>{a.days ? `距考试 ${a.days} 天` : route.examDate === route.today ? '考试当天' : '考试已结束'}，可学 {duration(a.availableMin)}<br />学完剩余课程需 {duration(a.neededMin)}</p>
    {score > 0 && <Meter size="sm" aria-label="先学覆盖的卷面分" value={a.selectedScore} maxValue={score}
      className="my-1.5 [&_[data-slot=meter-track]]:bg-foreground/15 [&_[data-slot=meter-indicator]]:rounded-none [&_[data-slot=meter-track]]:overflow-hidden [&_[data-slot=meter-indicator]]:bg-brand" />}
    <p className="mt-1 text-[11px] text-muted-foreground">先学 {selected} 节{done > 0 && ` · 已学 ${done} 节`}{route.hasPaperScores && `，覆盖 ${a.selectedScore} 分`}{held > 0 && ` · 先放 ${held} 节`}{route.hasPaperScores && a.heldScore > 0 && `${held ? '，' : ' · 先放 '}${a.heldScore} 分`}</p>
  </div>
}

function Group({ id, title, detail, children }: { id: string; title: string; detail?: string; children: ReactNode }) {
  return <section className="pt-3 first:pt-0">
    <div data-route-label={id} className="mb-1 flex items-baseline justify-between gap-2 px-2">
      <h3 className="text-xs font-semibold">{title}</h3>
      {detail && <span className="text-[11px] text-muted-foreground tabular-nums">{detail}</span>}
    </div>
    {children}
  </section>
}

function Retests({ items, route, lessons, date }: { items: RouteItem[]; route: CourseRoute; lessons: Map<string, LessonView>; date: string }) {
  if (!items.length) return null
  const exam = date === route.examDate
  const nos = [...new Set(items.flatMap(i => lessons.get(i.lessonId ?? '')?.no ?? []))]
  const min = items.reduce((n, i) => n + i.minutes, 0)
  return <a data-flip={`review:${date}`} href={link.learn(route.courseId, { point: items[0].pointId, mode: items[0].action === 'review' ? 'review' : 'practice' })}
    className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-muted">
    <ArrowRotateLeft aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
    <span className="min-w-0"><span className="text-[13px]">{exam ? '快速复测' : '复测'}{nos.length > 0 && ` · 第 ${nos.join('、')} 课`}</span>
      <span className="block text-[11px] leading-4 text-muted-foreground">{items.length} 次 · {min} 分钟{exam && ' · 只做题'}</span>
    </span>
  </a>
}

export function SyllabusPanel({ data, memory, selectedId, onOpen, onSkip, busyId, onRegenerate, regenerating }: {
  data: LessonSyllabusPayload
  memory: MemPayload | undefined
  selectedId: string | undefined
  onOpen: (lessonId: string) => void
  onSkip: (lesson: LessonView, skip: boolean) => void
  busyId: string | null
  onRegenerate: () => void
  regenerating: boolean
}) {
  const [view, setView] = useState(initialView)
  const list = useRef<RouteList>(null)
  const [updated, setUpdated] = useState<{ source: LessonSyllabusPayload; route: CourseRoute }>()
  const [saving, setSaving] = useState(false)
  const route = updated?.source === data ? updated.route : data.route
  const syl = data.syllabus
  if (!syl || !route) return null
  const lessons = new Map(syl.chapters.flatMap(ch => ch.lessons).map(l => [l.id, l]))
  const rows = new Map(route.lessons.map(l => [l.id, l]))
  const chapter = view === 'chapter'
  const want = async (id: string, wanted: boolean) => {
    list.current?.rememberAction(id)
    setSaving(true)
    try {
      const next = await setLessonWanted(route.courseId, id, wanted)
      flushSync(() => {
        if (next.route) setUpdated({ source: data, route: next.route })
        setSaving(false)
      })
    } catch (e) {
      setSaving(false)
      notifyError(e)
    }
  }
  const row = (r: RouteLesson, item?: RouteItem, minutes?: number) => {
    const l = lessons.get(r.id)
    if (!l) return null
    const badge = r.date ? dateLabel(route, r.date, true) :
      ({ done: '已学完', skip: '跳过', held: '先放', later: '待排' } as Record<string, string>)[r.placement] ?? ''
    const next = item ?? r.firstAction
    return <RouteLessonRow key={r.id} lesson={l} route={r} all={lessons} active={l.id === selectedId}
      chapter={chapter} hasScores={route.hasPaperScores} dateLabel={badge} action={next?.action} minutes={minutes} problem={problemOf(l, memory)} busy={saving || busyId === l.id}
      onOpen={() => {
        if (next?.action === 'pretest' || next?.action === 'practice' || next?.action === 'review') {
          navigate(link.learn(route.courseId, { point: next.pointId, mode: next.action }))
        } else onOpen(l.id)
      }}
      onSkip={skip => { list.current?.rememberAction(l.id); onSkip(l, skip) }} onWant={wanted => void want(l.id, wanted)} />
  }
  const section = (title: string, subset: RouteLesson[], detail?: string) => subset.length > 0 &&
    <Group id={title} title={title} detail={detail}>{subset.map(r => row(r))}</Group>
  const held = route.lessons.filter(l => l.placement === 'held')
  const listed = new Set<string>()
  return <Card aria-label="复习路线" data-syllabus-panel className="min-h-0 min-w-0 gap-0 p-0">
    <style>{`
      [data-route-playing] { position: relative; overflow-anchor: none; }
      [data-route-scroll]:not([data-route-playing]) > [inert] { display: none; }
      [data-route-playing] :is([data-flip], [data-route-label]) { opacity: 0; }
      [data-route-playing] [data-lesson] { pointer-events: none; }
      [data-route-playing] [data-route-hit] { position: relative; z-index: 1; }
      [data-route-playing] [data-route-new-control] { z-index: -1; }
      [data-route-playing] [data-lesson] [data-route-control]:not(:disabled) { pointer-events: auto; }
      [data-route-playing] :is([data-lesson] [data-route-control], a[data-flip]) { translate: var(--route-hit-offset, none); transition: none; }
      @media (min-width: 1050px) {
        .grid:has(> [data-syllabus-panel]) { grid-template-columns: clamp(295px, 24vw, 350px) minmax(0, 1fr); }
        .grid:has(> [data-syllabus-panel] ~ [data-slot="card"]:nth-child(3)) { grid-template-columns: clamp(270px, 22vw, 320px) minmax(0, 1fr) clamp(250px, 20vw, 320px); }
      }
    `}</style>
    <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 pb-2">
      <h2 className="text-sm font-semibold">复习路线</h2>
      <ToggleGroup aria-label="课程表视图" selectionMode="single" disallowEmptySelection selectedKeys={[view]} spacing={1}
        className="rounded-md bg-muted p-0.5" onSelectionChange={keys => {
          const v = keys.has('chapter') ? 'chapter' : 'route'
          flushSync(() => setView(v))
          try { localStorage.setItem(VIEW_KEY, v) } catch { /* 当前页面照常切换。 */ }
        }}>
        {([['route', '按路线'], ['chapter', '按章节']] as const).map(([id, label]) => <ToggleGroupItem id={id} key={id}
          className="h-6 min-w-0 rounded px-2 text-[11px] font-normal text-muted-foreground data-selected:bg-card data-selected:text-foreground data-selected:shadow-xs">{label}</ToggleGroupItem>)}
      </ToggleGroup>
    </div>
    <RouteList ref={list} route={route} syllabus={syl} view={view} busy={saving || busyId !== null}>
      {data.stale && <div className="mx-1 mb-2 flex items-center justify-between rounded-md bg-muted px-2 py-1 text-xs">
        考点有变化<Button size="xs" variant="secondary" isPending={regenerating} onPress={onRegenerate}>{regenerating && <Spinner />}重新排课</Button>
      </div>}
      {chapter ? syl.chapters.map((ch, i) => <Group key={i} id={`chapter:${i}`} title={ch.title}>
        {ch.lessons.map(l => rows.has(l.id) ? row(rows.get(l.id)!) : null)}
      </Group>) : <>
        <Account route={route} />
        {route.days.map(day => {
          const teaching = day.items.filter(it => it.action === 'teach' || it.action === 'pretest')
          const ids = [...new Set(teaching.flatMap(it => it.lessonId ?? []))]
          const reviews = day.items.filter(it => it.action === 'review' || it.action === 'practice')
          const pending = route.lessons.filter(l => l.date === day.date && !ids.includes(l.id))
          for (const id of ids) listed.add(id)
          for (const l of pending) listed.add(l.id)
          return <Group key={day.date} id={day.date} title={dateLabel(route, day.date)} detail={`约 ${duration(day.minutes)}`}>
            {ids.map(id => {
              const tasks = teaching.filter(it => it.lessonId === id)
              return rows.has(id) && row(rows.get(id)!, tasks[0], tasks.reduce((n, i) => n + i.minutes, 0))
            })}
            {pending.map(l => row(l))}
            {teaching.filter(it => !it.lessonId).map(it => <a key={it.start} data-flip={`point:${day.date}:${it.pointId}`} className="block rounded-md px-2 py-1.5 text-[13px] hover:bg-muted"
              href={link.learn(route.courseId, { point: it.pointId, mode: it.action === 'pretest' ? 'pretest' : 'teach' })}>
              {data.points?.[it.pointId] ?? '考点'}
              <span className="block text-[11px] text-muted-foreground">{it.action === 'pretest' ? '先试一题' : '学考点'} · {it.minutes} 分钟</span>
            </a>)}
            <Retests items={reviews} route={route} lessons={lessons} date={day.date} />
          </Group>
        })}
        {section(route.examDate ? '待安排' : '先学这些课', route.lessons.filter(l => !listed.has(l.id) && ['ordered', 'later', 'scheduled', 'partial'].includes(l.placement)))}
        {section('已学完', route.lessons.filter(l => l.placement === 'done'))}
        {section('已跳过', route.lessons.filter(l => l.placement === 'skip'))}
        {section('时间不够，先放', held, route.account && route.hasPaperScores && !route.lessons.some(l => l.placement === 'partial') ? `卷面 ${route.account.heldScore} 分` : undefined)}
      </>}
    </RouteList>
  </Card>
}
