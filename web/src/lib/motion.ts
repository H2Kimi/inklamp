/**
 * 界面连续性动画的共用工具（界面连续性动画改造 · 第 1 条）。时长和曲线在 themes/mono/motion.css。
 *
 * - transition(update)：同文档的 View Transitions；浏览器不支持或系统开了「减弱动态效果」就直接更新。
 * - flip(root, update)：列表重排。先量起点（含进行中动画的当前位置），执行更新，再量终点，只用 transform
 *   从旧位置移到新位置；新出现的元素在位移过半后淡入。动画中途再触发时从当前帧接着动，不锁输入。
 *   React 里 update 要同步提交 DOM：flip(el, () => flushSync(() => setX(...)))。
 * - trackModality()：记下最近一次是键盘还是指针操作（html[data-modality]），键盘触发时动画更短。
 */

export const EASE_EMPHASIZED = 'cubic-bezier(.32, .72, 0, 1)'
export const EASE_STANDARD = 'cubic-bezier(.45, 0, .55, 1)'

export type MotionToken = 'pill' | 'menu' | 'panel' | 'list' | 'stagger' | 'fade'

const FALLBACK_MS: Record<MotionToken, number> = { pill: 280, menu: 280, panel: 360, list: 300, stagger: 30, fade: 150 }

export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 把 CSS 时长（"280ms"、"0.28s"）换成毫秒；读不出来时返回 null */
export function parseMs(value: string): number | null {
  const m = /^\s*(-?[\d.]+)\s*(ms|s)\s*$/.exec(value)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) ? (m[2] === 's' ? n * 1000 : n) : null
}

/** 当前生效的时长（已按触屏 / 键盘 / 减弱动态效果换算好，来自 motion.css） */
export function motionMs(token: MotionToken): number {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return FALLBACK_MS[token]
  return parseMs(getComputedStyle(document.documentElement).getPropertyValue(`--motion-${token}`)) ?? FALLBACK_MS[token]
}

let tracking = false
/** 在 html 上记下最近一次的输入方式。只需要在入口调用一次 */
export function trackModality(): void {
  if (tracking || typeof document === 'undefined') return
  tracking = true
  const root = document.documentElement
  const set = (mode: 'keyboard' | 'pointer') => { if (root.dataset.modality !== mode) root.dataset.modality = mode }
  document.addEventListener('keydown', (e) => { if (!e.metaKey && !e.altKey && !e.ctrlKey) set('keyboard') }, true)
  document.addEventListener('pointerdown', () => set('pointer'), true)
}

type ViewTransitionLike = { finished: Promise<void>; skipTransition: () => void }
type DocumentWithTransitions = { startViewTransition?: (update: () => void | Promise<void>) => ViewTransitionLike }

let running: ViewTransitionLike | null = null

/**
 * 用 View Transitions 包住一次界面更新。共享元素在两种状态里设同一个 view-transition-name。
 * 不支持或减弱动态效果时直接更新；上一个过渡没完又来新的，先跳过旧的（旧画面立即到位）再开始新的。
 */
export async function transition(update: () => void | Promise<void>, doc: DocumentWithTransitions | undefined =
  typeof document === 'undefined' ? undefined : (document as unknown as DocumentWithTransitions)): Promise<void> {
  if (!doc?.startViewTransition || reducedMotion()) {
    await update()
    return
  }
  running?.skipTransition()
  const vt = doc.startViewTransition.call(doc, update)
  running = vt
  try {
    await vt.finished
  } catch {
    // 被新的过渡跳过时会拒绝，这里不当成错误
  } finally {
    if (running === vt) running = null
  }
}

export interface Box { left: number; top: number; width: number; height: number }

/** 从终点反推到起点的变换：把元素先摆回起点，再动画到 none */
export function invert(first: Box, last: Box): { dx: number; dy: number; sx: number; sy: number } {
  return {
    dx: first.left - last.left,
    dy: first.top - last.top,
    sx: last.width > 0 ? first.width / last.width : 1,
    sy: last.height > 0 ? first.height / last.height : 1,
  }
}

/** 位移小于半个像素、缩放几乎没变时不做动画，避免无意义的抖动 */
export function moved(t: { dx: number; dy: number; sx: number; sy: number }): boolean {
  return Math.abs(t.dx) >= 0.5 || Math.abs(t.dy) >= 0.5 || Math.abs(t.sx - 1) >= 0.01 || Math.abs(t.sy - 1) >= 0.01
}

export interface FlipOptions {
  /** 参与动画的元素：带这个属性的子元素，属性值是稳定的键（同一节课、同一行） */
  attribute?: string
  /** 只移动、不缩放（文字行用这个，避免字被拉伸） */
  translateOnly?: boolean
  duration?: number
  easing?: string
  /** 新出现的元素依次淡入的间隔 */
  stagger?: number
}

const FLIP_ID = 'flip'

function boxOf(el: Element): Box {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/**
 * FLIP 列表重排。root 下带 attribute（默认 data-flip）的元素按键对应：
 * 两边都有的从旧位置移到新位置；只在终点有的在位移过半后淡入；只在起点有的由调用方自己处理（通常已被移除）。
 */
export function flip(root: Element | null, update: () => void, opts: FlipOptions = {}): void {
  if (!root || typeof root.querySelectorAll !== 'function') {
    update()
    return
  }
  const attr = opts.attribute ?? 'data-flip'
  const pick = () => new Map([...root.querySelectorAll<HTMLElement>(`[${attr}]`)].map((el) => [el.getAttribute(attr)!, el]))
  const before = pick()
  // 起点含进行中动画的当前位置：这样中途再触发时从当前帧接着动
  const first = new Map([...before].map(([key, el]) => [key, boxOf(el)]))
  for (const el of before.values()) for (const a of el.getAnimations?.() ?? []) if (a.id === FLIP_ID) a.cancel()
  update()
  if (reducedMotion()) return
  const duration = opts.duration ?? motionMs('list')
  const easing = opts.easing ?? EASE_STANDARD
  const stagger = opts.stagger ?? motionMs('stagger')
  let entering = 0
  for (const [key, el] of pick()) {
    if (typeof el.animate !== 'function') continue
    const from = first.get(key)
    if (!from) {
      const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration * 0.5, delay: duration * 0.5 + stagger * entering++, easing: 'ease-out', fill: 'backwards' })
      a.id = FLIP_ID
      continue
    }
    const t = invert(from, boxOf(el))
    if (!moved(t)) continue
    const start = opts.translateOnly ? `translate(${t.dx}px, ${t.dy}px)` : `translate(${t.dx}px, ${t.dy}px) scale(${t.sx}, ${t.sy})`
    // 移动中压在相邻元素上面，落位后恢复
    const z = el.style.zIndex
    const pos = el.style.position
    if (!pos && getComputedStyle(el).position === 'static') el.style.position = 'relative'
    el.style.zIndex = '1'
    const a = el.animate([{ transform: start, transformOrigin: 'top left' }, { transform: 'none', transformOrigin: 'top left' }], { duration, easing })
    a.id = FLIP_ID
    const restore = () => { el.style.zIndex = z; el.style.position = pos }
    a.onfinish = restore
    a.oncancel = restore
  }
}

export interface PillOptions {
  /** 沿哪个方向走：横排标签 'x'，竖排侧栏 'y' */
  axis: 'x' | 'y'
  duration?: number
  /** 拉到最长时，另一个方向压缩到多少（规范：约 85%） */
  squash?: number
}

/**
 * 选中胶囊的关键帧（纯计算，方便测试）：前缘先到、后缘跟上。
 * 返回相对于终点位置的 transform（胶囊元素已经摆在终点，transform-origin 取左上角）。
 * 0%：起点；45%：从起点后缘拉到终点前缘的一整条，另一方向压到 squash；100%：终点。
 */
export function pillFrames(from: Box, to: Box, axis: 'x' | 'y', squash = 0.85): { transform: string; offset: number; sx: number; sy: number }[] {
  const r = (n: number) => Number(n.toFixed(3))
  const at = (b: Box) => {
    const s = invert(b, to)
    return { transform: `translate(${r(s.dx)}px, ${r(s.dy)}px) scale(${r(s.sx)}, ${r(s.sy)})`, sx: s.sx, sy: s.sy }
  }
  const start = axis === 'x' ? Math.min(from.left, to.left) : Math.min(from.top, to.top)
  const end = axis === 'x' ? Math.max(from.left + from.width, to.left + to.width) : Math.max(from.top + from.height, to.top + to.height)
  const crossFrom = axis === 'x' ? to.height : to.width
  const cross = crossFrom * squash
  const mid: Box = axis === 'x'
    ? { left: start, width: end - start, top: to.top + (to.height - cross) / 2, height: cross }
    : { top: start, height: end - start, left: to.left + (to.width - cross) / 2, width: cross }
  return [{ ...at(from), offset: 0 }, { ...at(mid), offset: 0.45 }, { transform: 'none', offset: 1, sx: 1, sy: 1 }]
}

const PILL_ID = 'pill'

/**
 * 让已经摆到新位置的选中胶囊从旧位置「走」过去。from 传旧位置（可以是进行中动画的当前位置：
 * 先 getBoundingClientRect 再调用，即可从当前帧接管）。减弱动态效果时不动，直接在新位置。
 */
export function animatePill(el: HTMLElement | null, from: Box | null, opts: PillOptions): void {
  if (!el || !from || typeof el.animate !== 'function' || reducedMotion()) return
  for (const a of el.getAnimations()) if (a.id === PILL_ID) a.cancel()
  const to = boxOf(el)
  if (!moved(invert(from, to))) return
  // 用 scale 拉长时圆角和描边会跟着变形：圆角按每帧的缩放反向补偿；拉得长的移动里，描边和阴影在 10% 前淡掉、85% 后回来，
  // 拉长的那一段只是一块浅色底，首末帧和静止时一样
  const style = getComputedStyle(el)
  const radius = parseFloat(style.borderTopLeftRadius) || 0
  const border = parseFloat(style.borderTopWidth) > 0 ? style.borderTopColor : null
  const shadow = style.boxShadow && style.boxShadow !== 'none' ? style.boxShadow : null
  const base = pillFrames(from, to, opts.axis, opts.squash)
  const stretch = Math.max(...base.map(({ sx, sy }) => Math.max(sx, sy, 1 / Math.max(sx, 0.01), 1 / Math.max(sy, 0.01))))
  const fade = stretch > 1.25 && (border || shadow)
  const shape: Keyframe[] = base.map(({ sx, sy, ...f }) => ({
    ...f, transformOrigin: 'top left',
    ...(radius > 0 ? { borderRadius: `${radius / Math.max(sx, 0.01)}px / ${radius / Math.max(sy, 0.01)}px` } : {}),
  }))
  const edge = (on: boolean) => ({ ...(border ? { borderColor: on ? border : 'transparent' } : {}), ...(shadow ? { boxShadow: on ? shadow : 'none' } : {}) })
  const frames: Keyframe[] = fade
    ? [{ ...shape[0], ...edge(true) }, { offset: 0.1, ...edge(false) }, shape[1], { offset: 0.85, ...edge(false) }, { ...shape[2], ...edge(true) }]
    : shape
  const a = el.animate(frames, { duration: opts.duration ?? motionMs('pill'), easing: EASE_EMPHASIZED })
  a.id = PILL_ID
}

/** 取元素当前的视觉位置（含进行中的动画） */
export function currentBox(el: Element | null): Box | null {
  return el ? boxOf(el) : null
}
